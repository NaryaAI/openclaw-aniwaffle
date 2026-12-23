import {test} from "node:test";
import assert from "node:assert/strict";
import plugin, {makeProvider} from "../index.js";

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
    assert.deepEqual(JSON.parse(request.body), {
      model: "waffle:0.1-flash-preview", text: line, voice_id: "builtin_voice_062", output_format: "pcm_24000",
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
