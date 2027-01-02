import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";

const { version } = createRequire(import.meta.url)("./package.json");

const ENDPOINT = "https://aniwaffle.com/v1/tts";
const MODELS = ["waffle:0.1-flash-preview", "waffle:0.1-preview", "waffle:1.0-asmr"];
// The earlier ID of Waffle ASMR, which a saved configuration can still hold.
const EARLIER = "waffle:0.1-stereo-preview";
const known = (model) => MODELS.includes(model) || model === EARLIER;
const MAX_BODY = 16 * 1024 * 1024;
const MAX_VOICES_BODY = 4 * 1024 * 1024;
const MAX_ERROR_BODY = 64 * 1024;
const TIMEOUT = 45000;
const VOICES_ENDPOINT = "https://aniwaffle.com/v1/voices";
// Names this plugin and its version to Aniwaffle. Nothing about the user.
const CLIENT = { "User-Agent": "openclaw-aniwaffle/" + version, "X-Aniwaffle-Client": "openclaw/" + version };
const DEFAULT_VOICE = "builtin_voice_068"; // Kohana, cleared for commercial use
const NO_KEY = "Set ANIWAFFLE_API_KEY for the OpenClaw Gateway, or tts.providers.aniwaffle.apiKey";
const BAD_KEY = "The Aniwaffle API key has a space, a line break or another invalid character in it. Copy it again";
const HINTS = {
  unauthorized: "check your Aniwaffle API key",
  invalid_voice: "check speakerVoiceId, or list IDs with: openclaw infer tts voices --provider aniwaffle",
  insufficient_credit: "out of credits, or the reply is longer than your plan allows (on Free, send /tts limit 450)",
};
const RIGHTS = { __proto__: null, allowed: "Commercial use allowed", prohibited: "Not for commercial use" };
const clean = (value) => typeof value === "string" && value.trim() ? value.trim() : undefined;
const pick = (values) => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
const key = (config) => clean(config?.apiKey) ?? clean(process.env.ANIWAFFLE_API_KEY);

// fetch() quotes an invalid header value in its error, so a broken key must stop here.
function authorization(token) {
  if (!token) throw new Error(NO_KEY);
  if (!/^[\x21-\x7e]+$/.test(token)) throw new Error(BAD_KEY);
  return "Bearer " + token;
}

async function readBody(body, limit, message) {
  const chunks = [];
  let size = 0;
  for await (const chunk of body ?? []) {
    size += chunk.length;
    if (size > limit) throw new Error(message);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// Status, error code, our hint and the API's own explanation. Never the raw response, and nothing that quotes the key,
// also not its beginning or a copy broken over two lines.
async function failure(response, bearer) {
  let code, detail;
  try {
    ({ code, detail } = JSON.parse(await readBody(response.body, MAX_ERROR_BODY, "Too large")));
  } catch {}
  const keyStart = bearer.slice("Bearer ".length).slice(0, 8);
  const safe = (text) => typeof text === "string" && !text.replace(/[\s\p{C}]+/gu, "").includes(keyStart);
  let message = "Aniwaffle returned HTTP " + response.status;
  if (!safe(code) || !/^[a-z_]{1,64}$/.test(code)) return new Error(message);
  message += " " + code + (Object.hasOwn(HINTS, code) ? ": " + HINTS[code] : "");
  if (response.status !== 401 && safe(detail)) {
    const text = detail.replace(/[\s\p{C}]+/gu, " ").trim();
    if (text) message += ". Aniwaffle says: " + (text.length > 300 ? text.slice(0, 300) + "…" : text);
  }
  return new Error(message);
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

async function parseAudio(response, channels, bearer) {
  const { headers, body } = response;
  const type = headers.get("content-type") || "";
  const format = headers.get("x-audio-format");
  const count = headers.get("x-audio-channels");
  const valid = /^audio\/pcm\s*(?:;|$)/i.test(type)
    && (!format || format === "pcm_24000")
    && (!count || count === String(channels))
    && (type.match(/;\s*rate=(\d+)/i)?.[1] ?? "24000") === "24000"
    && (type.match(/;\s*channels=(\d+)/i)?.[1] ?? String(channels)) === String(channels);
  if (!response.ok) throw await failure(response, bearer);
  if (!body || !valid || Number(headers.get("content-length")) > MAX_BODY) {
    await body?.cancel();
    throw new Error("Aniwaffle returned unexpected audio data");
  }
  const pcm = await readBody(body, MAX_BODY, "Aniwaffle audio exceeds the reply size limit");
  if (!pcm.length || pcm.length % (2 * channels)) throw new Error("Missing or truncated PCM samples");
  return wav(pcm, channels);
}

// Studio also lists voices of other suppliers. They refuse a Waffle model and lack at least one of these formats.
const isWaffleVoice = (voice) => typeof voice?.id === "string" && typeof voice.name === "string"
  && (!Array.isArray(voice.output_formats)
    || ["pcm_24000", "pcm_48000"].every((format) => voice.output_formats.includes(format)));

export function makeProvider(request = globalThis.fetch, encodeOpus = toOpus) {
  return {
    id: "aniwaffle",
    label: "Aniwaffle",
    models: MODELS,
    defaultModel: MODELS[0],
    defaultTimeoutMs: TIMEOUT,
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
        return known(value)
          ? { handled: true, overrides: { model: value } }
          : { handled: true, warnings: ["Unknown Aniwaffle model, using the configured one"] };
      }
      return { handled: false };
    },
    async listVoices({providerConfig, apiKey, timeoutMs} = {}) {
      const bearer = authorization(clean(apiKey) ?? key(providerConfig));
      const response = await request(VOICES_ENDPOINT, {
        headers: { "Authorization": bearer, ...CLIENT },
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs ?? 15000),
      });
      if (!response.ok) throw await failure(response, bearer);
      const list = await readBody(response.body, MAX_VOICES_BODY, "The Aniwaffle voice list is too large");
      let voices;
      try {
        voices = JSON.parse(list).voices;
      } catch {}
      if (!Array.isArray(voices)) throw new Error("Aniwaffle returned an unexpected voice list");
      return voices.filter(isWaffleVoice).map(({id, name, commercial_use}) => pick({
        id, name, description: RIGHTS[commercial_use],
      }));
    },
    async synthesize({text, target, providerConfig, providerOverrides, signal, timeoutMs}) {
      const bearer = authorization(key(providerConfig));
      if (!text?.trim()) throw new Error("Aniwaffle needs nonempty speech text");
      const model = providerOverrides?.model ?? providerConfig?.model ?? MODELS[0];
      const voice = providerOverrides?.speakerVoiceId ?? providerOverrides?.voiceId
        ?? providerConfig?.speakerVoiceId ?? providerConfig?.voiceId ?? DEFAULT_VOICE;
      if (!known(model)) throw new Error("Unsupported Aniwaffle model");
      if (typeof voice !== "string" || !voice.trim()) throw new Error("Missing Aniwaffle voice ID");
      const budget = timeoutMs ?? TIMEOUT;
      const started = Date.now();
      const deadline = AbortSignal.timeout(budget);
      const combined = signal ? AbortSignal.any([deadline, signal]) : deadline;
      combined.throwIfAborted();
      const response = await request(ENDPOINT, {
        method: "POST",
        headers: {
          "Authorization": bearer,
          "Content-Type": "application/json",
          "Idempotency-Key": randomUUID(),
          ...CLIENT,
        },
        body: JSON.stringify({ text: text.trim(), voice_id: voice.trim(), model, output_format: "pcm_24000" }),
        redirect: "error",
        signal: combined,
      });
      const audioBuffer = await parseAudio(response, model === MODELS[2] || model === EARLIER ? 2 : 1, bearer);
      if (target === "voice-note") {
        combined.throwIfAborted();
        const opus = await encodeOpus(audioBuffer, Math.max(1, budget - (Date.now() - started))).catch(() => undefined);
        combined.throwIfAborted();
        if (opus) return { audioBuffer: opus, outputFormat: "opus", fileExtension: ".opus", voiceCompatible: true };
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
