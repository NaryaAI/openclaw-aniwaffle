import { randomUUID } from "node:crypto";

const ENDPOINT = "https://aniwaffle.com/v1/tts";
const MODELS = ["waffle:0.1-flash-preview", "waffle:0.1-preview", "waffle:0.1-stereo-preview"];
const MAX_BODY = 16 * 1024 * 1024;
const key = () => process.env.ANIWAFFLE_API_KEY?.trim();

function wav(pcm, channels) {
  const frame = channels * 2;
  const header = Buffer.alloc(44);
  header.write("RIFF");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(24000, 24);
  header.writeUInt32LE(24000 * frame, 28);
  header.writeUInt16LE(frame, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

async function parseAudio(response, channels) {
  const { headers, body } = response;
  const type = headers.get("content-type") || "";
  const format = headers.get("x-audio-format");
  const count = headers.get("x-audio-channels");
  const valid = /^audio\/pcm\s*(?:;|$)/i.test(type)
    && (!format || format === "pcm_24000")
    && (!count || count === String(channels))
    && (type.match(/;\s*rate=(\d+)/i)?.[1] ?? "24000") === "24000"
    && (type.match(/;\s*channels=(\d+)/i)?.[1] ?? String(channels)) === String(channels);
  if (!response.ok || !body || !valid || Number(headers.get("content-length")) > MAX_BODY) {
    await body?.cancel();
    if (!response.ok) throw new Error("Aniwaffle returned HTTP " + response.status);
    throw new Error("Aniwaffle returned unexpected audio data");
  }
  const chunks = [];
  let size = 0;
  for await (const buf of body) {
    size += buf.length;
    if (size > MAX_BODY) throw new Error("Aniwaffle audio exceeds the reply size limit");
    chunks.push(buf);
  }
  if (!size || size % (2 * channels)) throw new Error("Missing or truncated PCM samples");
  return wav(Buffer.concat(chunks), channels);
}

export function makeProvider(request = globalThis.fetch) {
  return {
    id: "aniwaffle",
    label: "Aniwaffle",
    models: MODELS,
    defaultModel: MODELS[0],
    defaultTimeoutMs: 45000,
    isConfigured: () => Boolean(key()),
    resolveConfig({rawConfig}) {
      const config = rawConfig?.providers?.aniwaffle ?? rawConfig?.aniwaffle ?? {};
      return {
        speakerVoiceId: config.speakerVoiceId ?? config.voiceId,
        model: config.model,
      };
    },
    async synthesize({text, providerConfig, providerOverrides, signal, timeoutMs}) {
      const apiKey = key();
      if (!apiKey) throw new Error("Set ANIWAFFLE_API_KEY in the OpenClaw Gateway environment");
      if (!text?.trim()) throw new Error("Aniwaffle needs nonempty speech text");
      const model = providerOverrides?.model ?? providerConfig?.model ?? MODELS[0];
      const voice = providerOverrides?.speakerVoiceId ?? providerOverrides?.voiceId
        ?? providerConfig?.speakerVoiceId ?? providerConfig?.voiceId
        ?? process.env.ANIWAFFLE_VOICE_ID ?? "builtin_voice_062";
      if (!MODELS.includes(model)) throw new Error("Unsupported Aniwaffle model");
      if (typeof voice !== "string" || !voice.trim()) throw new Error("Missing Aniwaffle voice ID");
      const deadline = AbortSignal.timeout(timeoutMs ?? 45000);
      const combined = signal ? AbortSignal.any([deadline, signal]) : deadline;
      combined.throwIfAborted();
      const response = await request(ENDPOINT, {
        method: "POST",
        headers: {
          "Authorization": "Bearer " + apiKey,
          "Content-Type": "application/json",
          "Idempotency-Key": randomUUID(),
          "User-Agent": "openclaw-aniwaffle/0.1.0",
        },
        body: JSON.stringify({ text: text.trim(), voice_id: voice.trim(), model, output_format: "pcm_24000" }),
        redirect: "error",
        signal: combined,
      });
      return {
        audioBuffer: await parseAudio(response, model === MODELS[2] ? 2 : 1),
        outputFormat: "wav",
        fileExtension: ".wav",
        voiceCompatible: false,
      };
    },
  };
}

export default {
  id: "aniwaffle",
  name: "Aniwaffle",
  description: "Character voices with expressive Japanese and English speech",
  register(api) {
    api.registerSpeechProvider(makeProvider());
  },
};
