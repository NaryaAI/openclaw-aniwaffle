# Aniwaffle speech for OpenClaw

Give OpenClaw a Japanese or English character voice. This local candidate targets OpenClaw 2026.12.14 and its [speech provider API](https://docs.openclaw.ai/plugins/sdk-provider-plugins/voice-and-audio). It offers one-shot speech for replies. It has no npm runtime dependencies.

## Try the local package

Extract the supplied archive in a dedicated directory. The archive contains a folder named `package`. Keep the extracted directory at a stable absolute path. Merge the following keys into your existing OpenClaw configuration and retain your other allowed plugins and load paths.

```json
{
  "plugins": {
    "allow": ["aniwaffle"],
    "load": {"paths": ["/absolute/path/to/package"]},
    "entries": {"aniwaffle": {"enabled": true}}
  },
  "tts": {
    "auto": "off",
    "provider": "aniwaffle",
    "providers": {
      "aniwaffle": {
        "speakerVoiceId": "builtin_voice_051",
        "model": "waffle:0.1-flash-preview"
      }
    }
  }
}
```

Set `ANIWAFFLE_API_KEY` in the OpenClaw environment using your secret manager. Keep it out of chat, the plugin folder, and source control. Reload OpenClaw. Run the first two commands to check registration. The final command sends speech text to Aniwaffle and can use credits.

```sh
openclaw plugins inspect aniwaffle
openclaw infer tts providers
openclaw infer tts convert --local --provider aniwaffle --text 'おかえり！ [laughing]' --output welcome.wav
```

Use `/tts audio おかえり！` for a one-off chat reply. Automatic read-aloud is off in the sample. No gateway restart is performed by this package.

The default is Nagi unless configured otherwise. This sample selects Maki. Pick a voice available to your workspace via [voices](https://aniwaffle.com/docs/api-voices). Flash, Mono and Stereo output 24 kHz WAV files. Use paired [span tags](https://aniwaffle.com/docs/emotion-tags) correctly. The provider forwards speech text with tags verbatim. Keep messages within the [workspace limits](https://aniwaffle.com/docs/api-reference). Dedicated calls and streaming are outside this plugin's scope. Some channels convert or downmix WAV audio.

Each call sends text, voice ID and model to `https://aniwaffle.com/v1/tts` with a bearer key. It rejects redirects and malformed audio. HTTP failures report status only. The plugin does not retry. The host may apply its own fallback policy.
