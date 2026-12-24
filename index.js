import { randomUUID } from "node:crypto";

const ENDPOINT = "https://aniwaffle.com/v1/tts";
const MODELS = ["waffle:0.1-flash-preview", "waffle:0.1-preview", "waffle:0.1-stereo-preview"];
const MAX_BODY = 16 * 1024 * 1024;
const VOICES_ENDPOINT = "https://aniwaffle.com/v1/voices";
// Names this plugin and its version to Aniwaffle. Nothing about the user.
const CLIENT = { "User-Agent": "openclaw-aniwaffle/0.1.0", "X-Aniwaffle-Client": "openclaw/0.1.0" };
const DEFAULT_VOICE = "builtin_voice_068"; // Kohana, cleared for commercial use
const NO_KEY = "Set ANIWAFFLE_API_KEY for the OpenClaw Gateway, or tts.providers.aniwaffle.apiKey";
const HINTS = {
  unauthorized: "check your Aniwaffle API key",
  invalid_voice: "check speakerVoiceId, or list IDs with: openclaw infer tts voices --provider aniwaffle",
  insufficient_credit: "out of credits, or the reply is longer than your plan allows (on Free, send /tts limit 450)",
};
const clean = (value) => typeof value === "string" && value.trim() ? value.trim() : undefined;
const pick = (values) => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
const key = (config) => clean(config?.apiKey) ?? clean(process.env.ANIWAFFLE_API_KEY);

async function failure(response) {
  let code;
  try {
    code = (await response.json())?.code;
  } catch {}
  if (typeof code !== "string" || !/^[a-z_]{1,64}$/.test(code)) code = undefined;
  return new Error("Aniwaffle returned HTTP " + response.status + (code ? " " + code : "")
    + (HINTS[code] ? ": " + HINTS[code] : ""));
}

// OpenClaw's own ffmpeg helper. Without ffmpeg the reply is still sent, as a WAV file.
async function toOpus(audioBuffer, timeoutMs) {
  const { transcodeAudioBufferToOpus } = await import("openclaw/plugin-sdk/media-runtime");
  return transcodeAudioBufferToOpus({ audioBuffer, inputExtension: "wav", tempPrefix: "tts-aniwaffle-", timeoutMs });
}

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
  if (!response.ok) throw await failure(response);
  if (!body || !valid || Number(headers.get("content-length")) > MAX_BODY) {
    await body?.cancel();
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

export function makeProvider(request = globalThis.fetch, encodeOpus = toOpus) {
  return {
    id: "aniwaffle",
    label: "Aniwaffle",
    models: MODELS,
    defaultModel: MODELS[0],
    defaultTimeoutMs: 45000,
    isConfigured: ({providerConfig} = {}) => Boolean(key(providerConfig)),
    isConfiguredAsync: async ({providerConfig} = {}) => Boolean(key(providerConfig)),
    resolveConfig({rawConfig}) {
      const config = rawConfig?.providers?.aniwaffle ?? rawConfig?.aniwaffle ?? {};
      return {
        apiKey: config.apiKey,
        speakerVoiceId: config.speakerVoiceId ?? config.voiceId,
        model: config.model,
      };
    },
    // `--voice` and `--model` on the command line, and per-call Talk settings.
    resolveTalkOverrides: ({params}) => pick({ speakerVoiceId: clean(params.voiceId), model: clean(params.modelId) }),
    resolveTalkConfig: ({baseTtsConfig, talkProviderConfig}) => ({
      ...(baseTtsConfig?.providers?.aniwaffle ?? baseTtsConfig?.aniwaffle),
      ...pick({
        apiKey: clean(talkProviderConfig.apiKey),
        speakerVoiceId: clean(talkProviderConfig.speakerVoiceId) ?? clean(talkProviderConfig.voiceId),
        model: clean(talkProviderConfig.model) ?? clean(talkProviderConfig.modelId),
      }),
    }),
    // [[tts:speakerVoiceId=... model=...]] written by the assistant for one reply.
    parseDirectiveToken({key: name, value, policy}) {
      if (name === "speakervoiceid" || name === "voiceid") {
        return policy.allowVoice ? { handled: true, overrides: { speakerVoiceId: value } } : { handled: true };
      }
      if (name === "model" || name === "modelid") {
        if (!policy.allowModelId) return { handled: true };
        return MODELS.includes(value)
          ? { handled: true, overrides: { model: value } }
          : { handled: true, warnings: ["Unknown Aniwaffle model, using the configured one"] };
      }
      return { handled: false };
    },
    async listVoices({providerConfig, apiKey, timeoutMs} = {}) {
      const token = clean(apiKey) ?? key(providerConfig);
      if (!token) throw new Error(NO_KEY);
      const response = await request(VOICES_ENDPOINT, {
        headers: { "Authorization": "Bearer " + token, ...CLIENT },
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs ?? 15000),
      });
      if (!response.ok) throw await failure(response);
      const { voices } = await response.json();
      return voices.map(({id, name}) => ({ id, name }));
    },
    async synthesize({text, target, providerConfig, providerOverrides, signal, timeoutMs}) {
      const apiKey = key(providerConfig);
      if (!apiKey) throw new Error(NO_KEY);
      if (!text?.trim()) throw new Error("Aniwaffle needs nonempty speech text");
      const model = providerOverrides?.model ?? providerConfig?.model ?? MODELS[0];
      const voice = providerOverrides?.speakerVoiceId ?? providerOverrides?.voiceId
        ?? providerConfig?.speakerVoiceId ?? providerConfig?.voiceId
        ?? process.env.ANIWAFFLE_VOICE_ID ?? DEFAULT_VOICE;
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
          ...CLIENT,
        },
        body: JSON.stringify({ text: text.trim(), voice_id: voice.trim(), model, output_format: "pcm_24000" }),
        redirect: "error",
        signal: combined,
      });
      const audioBuffer = await parseAudio(response, model === MODELS[2] ? 2 : 1);
      if (target === "voice-note") {
        try {
          return {
            audioBuffer: await encodeOpus(audioBuffer, timeoutMs ?? 45000),
            outputFormat: "opus",
            fileExtension: ".opus",
            voiceCompatible: true,
          };
        } catch {
          combined.throwIfAborted();
        }
      }
      return {
        audioBuffer,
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
