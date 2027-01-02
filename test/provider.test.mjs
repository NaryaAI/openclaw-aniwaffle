import {test} from "node:test";
import assert from "node:assert/strict";
import plugin, {makeProvider} from "../index.js";
import {readFileSync} from "node:fs";

const {version} = JSON.parse(readFileSync(new URL("../package.json", import.meta.url)));

process.env.ANIWAFFLE_API_KEY = "test-placeholder";
const audio = (size=1200, channels=1) => new Response(new Uint8Array(size), {headers:{
  "Content-Type": "audio/pcm;rate=24000;channels=" + channels,
  "X-Audio-Format": "pcm_24000",
  "X-Audio-Channels": String(channels),
}});
test("registers only a speech provider", () => {
  let calls = 0;
  plugin.register({registerSpeechProvider(provider) {
    assert.equal(provider.id, "aniwaffle");
    assert.equal(provider.isConfigured(), true);
    calls++;
  }});
  assert.equal(calls, 1);
});
test("keeps Japanese delivery cues, uses 24 kHz mono and an idempotency key", async () => {
  const line = "<happy>こんにちは！</happy> [laughing]";
  const provider = makeProvider(async (url, request) => {
    assert.equal(url, "https://aniwaffle.com/v1/tts");
    assert.equal(request.redirect, "error");
    assert.equal(request.headers.Authorization, "Bearer test-placeholder");
    assert.match(request.headers["Idempotency-Key"], /^[a-f0-9-]{36}$/);
    assert.equal(request.headers["X-Aniwaffle-Client"], "openclaw/" + version);
    assert.equal(request.headers["User-Agent"], "openclaw-aniwaffle/" + version);
    assert.deepEqual(JSON.parse(request.body), {
      model: "waffle:0.1-flash-preview", text: line, voice_id: "builtin_voice_068", output_format: "pcm_24000",
    });
    return audio();
  });
  const result = await provider.synthesize({text: line});
  assert.equal(result.outputFormat,"wav");
  assert.equal(result.fileExtension,".wav");
  const wav = result.audioBuffer;
  assert.equal(wav.toString("ascii",0,4),"RIFF");
  assert.equal(wav.readUInt32LE(24),24000);
  assert.equal(wav.readUInt16LE(22),1);
  assert.equal(wav.readUInt32LE(40),1200);
  assert.equal(wav.length,1244);
});
for (const two of ["waffle:1.0-asmr", "waffle:0.1-stereo-preview"])
test(`uses OpenClaw's nested config, respects ${two} and per-call voice overrides`, async () => {
  const provider = makeProvider(async (_,request) => {
    const {model,voice_id} = JSON.parse(request.body);
    assert.equal(voice_id,"override");
    assert.equal(model,two);
    return audio(80,2);
  });
  const providerConfig = provider.resolveConfig({rawConfig:{providers:{aniwaffle:{
    speakerVoiceId:"voice",model:two
  }}}});
  assert.equal(providerConfig.speakerVoiceId,"voice");
  const result = await provider.synthesize({text:"<left:near>Here</left:near>",providerConfig,providerOverrides:{voiceId:"override"}});
  assert.equal(result.audioBuffer.readUInt16LE(22),2);
});
test("reads the key from the config before the environment", async () => {
  const provider = makeProvider(async (_, request) => {
    assert.equal(request.headers.Authorization, "Bearer from-config");
    return audio();
  });
  const providerConfig = provider.resolveConfig({rawConfig:{providers:{aniwaffle:{apiKey:" from-config "}}}});
  assert.equal(provider.isConfigured({providerConfig}), true);
  assert.equal(await provider.isConfiguredAsync({providerConfig}), true);
  await provider.synthesize({text:"hi", providerConfig});
});
test("voice notes are Opus, and fall back to WAV when encoding fails", async () => {
  const note = await makeProvider(async () => audio(), async () => Buffer.from("OggS"))
    .synthesize({text:"hi", target:"voice-note"});
  assert.deepEqual([note.outputFormat, note.fileExtension, note.voiceCompatible], ["opus", ".opus", true]);
  const file = await makeProvider(async () => audio(), async () => { throw new Error("no ffmpeg"); })
    .synthesize({text:"hi", target:"voice-note"});
  assert.deepEqual([file.outputFormat, file.fileExtension, file.voiceCompatible], ["wav", ".wav", false]);
});
test("command line and directive overrides reach the request", () => {
  const provider = makeProvider();
  assert.deepEqual(provider.resolveTalkOverrides({params:{voiceId:"v"}}), {speakerVoiceId:"v"});
  assert.deepEqual(provider.resolveTalkOverrides({params:{modelId:"m"}}), {model:"m"});
  const policy = {allowVoice:true, allowModelId:true};
  assert.deepEqual(provider.parseDirectiveToken({key:"speakervoiceid", value:"v", policy}).overrides, {speakerVoiceId:"v"});
  assert.equal(provider.parseDirectiveToken({key:"model", value:"eleven_v3", policy}).overrides, undefined);
  assert.equal(provider.parseDirectiveToken({key:"voiceid", value:"v", policy:{}}).overrides, undefined);
  assert.equal(provider.parseDirectiveToken({key:"seed", value:"1", policy}).handled, false);
});
test("Talk settings override the speech settings", () => {
  assert.deepEqual(makeProvider().resolveTalkConfig({
    baseTtsConfig:{providers:{aniwaffle:{speakerVoiceId:"a", model:"waffle:0.1-preview"}}},
    talkProviderConfig:{voiceId:"b"},
  }), {speakerVoiceId:"b", model:"waffle:0.1-preview"});
});
test("lists the voices that work with Waffle", async () => {
  const waffle = ["pcm_24000", "pcm_44100", "pcm_48000", "aac_44100_128"];
  const provider = makeProvider(async (url, request) => {
    assert.equal(url, "https://aniwaffle.com/v1/voices");
    assert.equal(request.redirect, "error");
    assert.equal(request.headers.Authorization, "Bearer test-placeholder");
    assert.equal(request.headers["X-Aniwaffle-Client"], "openclaw/" + version);
    return Response.json({voices:[
      {id:"builtin_voice_068", name:"Kohana", output_formats:waffle, commercial_use:"allowed", nsfw:false},
      {id:"mine", name:"My voice", output_formats:waffle, commercial_use:"unspecified"},
      {id:"personal", name:"Nagi", output_formats:waffle, commercial_use:"prohibited"},
      {id:"variant_legacy_1", name:"Fish", output_formats:["pcm_16000", "pcm_44100", "opus_48000_64"]},
      {id:"variant_legacy_2", name:"Eleven", output_formats:["pcm_16000", "pcm_24000", "pcm_44100"]},
      {id:"old", name:"No formats reported"},
      {name:"No ID"}, null,
    ]});
  });
  assert.deepEqual(await provider.listVoices(), [
    {id:"builtin_voice_068", name:"Kohana", description:"Commercial use allowed"},
    {id:"mine", name:"My voice"},
    {id:"personal", name:"Nagi", description:"Not for commercial use"},
    {id:"old", name:"No formats reported"},
  ]);
});
test("refuses a voice list that is too large or not a list", async () => {
  const big = () => new Response(new ReadableStream({pull: controller => controller.enqueue(new Uint8Array(1 << 20).fill(32))}));
  await assert.rejects(makeProvider(async () => big()).listVoices(), /voice list is too large/);
  for (const body of ["<html>", "null", "{}"])
    await assert.rejects(makeProvider(async () => new Response(body)).listVoices(), /^Error: Aniwaffle returned an unexpected voice list$/);
});
test("a key with a line break stops before the request and is never quoted", async () => {
  let calls = 0;
  const provider = makeProvider(async (...args) => { calls++; return fetch(...args); });
  for (const apiKey of ["awp_first\nsecond", "awp_first second", "awp_first\u3042second"]) {
    const providerConfig = {apiKey};
    for (const attempt of [provider.synthesize({text:"hi", providerConfig}), provider.listVoices({providerConfig}), provider.listVoices({apiKey})])
      await assert.rejects(attempt, error => /invalid character/.test(error.message) && !/first|second/.test(error.stack.split("\n")[0]));
  }
  assert.equal(calls, 0);
});
test("a failure names the error code but not the response text", async () => {
  const provider = makeProvider(async () => Response.json({code:"unauthorized", detail:"private"}, {status:401}));
  await assert.rejects(provider.synthesize({text:"hi"}), /^Error: Aniwaffle returned HTTP 401 unauthorized: check your Aniwaffle API key$/);
});
test("a failure passes on the API's explanation, cleaned and short", async () => {
  const detail = "Free requests hold\n500 characters.\u001b[31m " + "x".repeat(400);
  const provider = makeProvider(async () => Response.json({code:"insufficient_credit", detail}, {status:402}));
  await assert.rejects(provider.synthesize({text:"hi"}), ({message}) => {
    assert.match(message, /^Aniwaffle returned HTTP 402 insufficient_credit: out of credits/);
    assert.match(message, /Aniwaffle says: Free requests hold 500 characters\. \[31m x+…$/);
    assert.ok(message.length < 480);
    return true;
  });
});
test("a failure never quotes the key, whole, cut or broken over two lines", async () => {
  const apiKey = "awp_abcdefghijklmnop";
  for (const body of [
    {code:"capability_disabled", detail:"Refused: Bearer " + apiKey},
    {code:"capability_disabled", detail:"Refused: Bearer awp_abcdefg…"},
    {code:"capability_disabled", detail:"Refused: awp_ab\r\ncdefghijklmnop"},
    {code:apiKey, detail:"Refused"},
    {code:"constructor", detail:null},
  ]) {
    const provider = makeProvider(async () => Response.json(body, {status:403}));
    for (const attempt of [provider.synthesize({text:"hi", providerConfig:{apiKey}}), provider.listVoices({apiKey})])
      await assert.rejects(attempt, /^Error: Aniwaffle returned HTTP 403( capability_disabled| constructor)?$/);
  }
});
test("an endless error response ends", async () => {
  const provider = makeProvider(async () => new Response(
    new ReadableStream({pull: controller => controller.enqueue(new Uint8Array(1 << 14).fill(32))}), {status:500}));
  await assert.rejects(provider.synthesize({text:"hi"}), /^Error: Aniwaffle returned HTTP 500$/);
});
test("keeps every sample, uses the configured voice and a new idempotency key each time", async () => {
  const keys = new Set();
  const provider = makeProvider(async (_, request) => {
    keys.add(request.headers["Idempotency-Key"]);
    assert.equal(JSON.parse(request.body).voice_id, "configured");
    return new Response(Uint8Array.from({length:600}, (_, i) => i % 251), {headers:{"Content-Type":"audio/pcm;rate=24000;channels=1"}});
  });
  const providerConfig = {speakerVoiceId:"configured"};
  const [first] = await Promise.all([provider.synthesize({text:"a", providerConfig}), provider.synthesize({text:"b", providerConfig})]);
  assert.deepEqual([...first.audioBuffer.subarray(44)], Array.from({length:600}, (_, i) => i % 251));
  assert.equal(keys.size, 2);
});
test("audio beyond the size limit is refused", async () => {
  const limit = 16 * 1024 * 1024;
  await assert.rejects(makeProvider(async () => audio(limit + 2)).synthesize({text:"hi"}), /size limit/);
  assert.equal((await makeProvider(async () => audio(limit)).synthesize({text:"hi"})).audioBuffer.length, limit + 44);
});
test("a voice list that never answers ends at its timeout", async () => {
  const provider = makeProvider((_, {signal}) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))));
  const alive = setTimeout(() => {}, 5000); // AbortSignal.timeout() alone does not keep Node running
  await assert.rejects(provider.listVoices({timeoutMs:20}), /timeout/);
  clearTimeout(alive);
});
test("a cancelled reply stops the request and the encoder's result", async () => {
  const waiting = new AbortController();
  const pending = makeProvider((_, {signal}) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))))
    .synthesize({text:"hi", signal:waiting.signal});
  waiting.abort();
  await assert.rejects(pending, /aborted/);
  const encoding = new AbortController();
  await assert.rejects(makeProvider(async () => audio(), async () => { encoding.abort(); return Buffer.from("OggS"); })
    .synthesize({text:"hi", target:"voice-note", signal:encoding.signal}), /aborted/);
  let left;
  await makeProvider(async () => { await new Promise(done => setTimeout(done, 30)); return audio(); }, async (_, timeoutMs) => { left = timeoutMs; return Buffer.from("OggS"); })
    .synthesize({text:"hi", target:"voice-note", timeoutMs:5000});
  assert.ok(left > 0 && left < 4990);
});
test("a 429 never retries or reflects the response payload", async () => {
  let count = 0;
  const provider = makeProvider(async () => {count++; return new Response("private",{status:429});});
  await assert.rejects(provider.synthesize({text:"test"}), /^Error: Aniwaffle returned HTTP 429$/);
  assert.equal(count,1);
});
for (const [name,reply] of [
  ["wrong rate", () => new Response(new Uint8Array(40),{headers:{"Content-Type":"audio/pcm;rate=48000;channels=1"}})],
  ["wrong channels", () => audio(40,2)],
  ["empty", () => audio(0)],
  ["partial frame", () => audio(1)],
  ["unexpected text", () => new Response("{}")],
]) test("rejects "+name, async () => {
  await assert.rejects(makeProvider(reply).synthesize({text:"word"}), /unexpected audio|truncated PCM/);
});
test("invalid inputs do not invoke the service", async () => {
  let calls=0;
  const provider=makeProvider(async()=>{calls++; return audio();});
  await assert.rejects(provider.synthesize({text:"hi",signal:AbortSignal.abort()}), /aborted/);
  await assert.rejects(provider.synthesize({text:""}), /nonempty/);
  await assert.rejects(provider.synthesize({text:"hi",providerConfig:{model:"x"}}), /Unsupported/);
  delete process.env.ANIWAFFLE_API_KEY;
  assert.equal(provider.isConfigured(),false);
  await assert.rejects(provider.synthesize({text:"hi"}), /API_KEY/);
  assert.equal(calls,0);
});
