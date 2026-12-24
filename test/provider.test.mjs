import {test} from "node:test";
import assert from "node:assert/strict";
import plugin, {makeProvider} from "../index.js";
import {readFileSync} from "node:fs";

const {version} = JSON.parse(readFileSync(new URL("../package.json", import.meta.url)));

process.env.ANIWAFFLE_API_KEY = "test-placeholder";
delete process.env.ANIWAFFLE_VOICE_ID;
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
test("uses OpenClaw's nested config, respects stereo and per-call voice overrides", async () => {
  const provider = makeProvider(async (_,request) => {
    const {model,voice_id} = JSON.parse(request.body);
    assert.equal(voice_id,"override");
    assert.equal(model,"waffle:0.1-stereo-preview");
    return audio(80,2);
  });
  const providerConfig = provider.resolveConfig({rawConfig:{providers:{aniwaffle:{
    speakerVoiceId:"voice",model:"waffle:0.1-stereo-preview"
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
test("lists voices by ID and name", async () => {
  const provider = makeProvider(async (url) => {
    assert.equal(url, "https://aniwaffle.com/v1/voices");
    return Response.json({voices:[{id:"builtin_voice_051", name:"Maki", nsfw:false}]});
  });
  assert.deepEqual(await provider.listVoices(), [{id:"builtin_voice_051", name:"Maki"}]);
});
test("a failure names the error code but not the response text", async () => {
  const provider = makeProvider(async () => Response.json({code:"unauthorized", detail:"private"}, {status:401}));
  await assert.rejects(provider.synthesize({text:"hi"}), /^Error: Aniwaffle returned HTTP 401 unauthorized: check your Aniwaffle API key$/);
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
