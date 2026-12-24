# Aniwaffle for OpenClaw

[Aniwaffle](https://aniwaffle.com) text-to-speech as an [OpenClaw](https://openclaw.ai) speech provider. Your assistant answers in a Japanese-first, anime-style character voice that also speaks English.

- **Spoken replies**: a WAV file on the web chat and other channels.
- **Voice notes**: Opus on Telegram, WhatsApp, Matrix and Feishu. This needs `ffmpeg` on the Gateway host.
- **Your voices**: the built-in voices plus the ones you made in Aniwaffle Studio.

It has no npm dependencies of its own. Tested with OpenClaw 2026.12.19; needs 2026.12.14 or newer.

## Install

You need OpenClaw with a chat model that already answers.

```bash
openclaw plugins install @aniwaffle/openclaw-aniwaffle
```

Or from this repository. OpenClaw asks for `--force` because the source is outside ClawHub:

```bash
openclaw plugins install git:github.com/NaryaAI/openclaw-aniwaffle --force
```

OpenClaw then asks you to accept that the plugin adds a speech provider. Type `y` and press Enter. In a script, add `--accept-capabilities`.

## Set up

[Create an Aniwaffle API key](https://aniwaffle.com/app/keys). Open `~/.openclaw/.env` on the Gateway host in a text editor, creating the file if there is none, and add this line:

```bash
ANIWAFFLE_API_KEY=<your Aniwaffle API key>
```

Then turn speech on:

```bash
chmod 600 ~/.openclaw/.env
openclaw config set tts.provider aniwaffle
openclaw config set tts.auto always
openclaw gateway restart
```

If you run the Gateway in a terminal, stop it and start it again there instead of the last command.

Check it without a chat:

```bash
openclaw infer tts convert --text "おかえり！今日もお疲れさま。" --output hello.wav
```

In a chat, replies now come with audio. OpenClaw itself leaves out commands, very short replies, replies that are mostly code and replies with a file. In the web chat, press play to hear it. To hear one line, send `/tts audio おかえり！`. To speak only when asked, set `tts.auto` to `off`.

**On the Free plan**, one request can hold 500 characters, and OpenClaw sends up to 1,500 unless you change it. Send `/tts limit 450` once in the chat: OpenClaw then speaks a summary of longer replies, or their beginning if it cannot make one, and still shows the full text.

## Choose a voice

```bash
openclaw infer tts voices --provider aniwaffle
openclaw config set tts.providers.aniwaffle.speakerVoiceId builtin_voice_067
```

The list holds the voices that work with Waffle, the speech model of this plugin, and says which ones allow commercial use.

| Setting under `tts.providers.aniwaffle` | Default |
| --- | --- |
| `speakerVoiceId` | `builtin_voice_068` (Kohana) |
| `model` | `waffle:0.1-flash-preview`, for everyday conversation and at half the credits. `waffle:0.1-preview` has stronger emotion; `waffle:0.1-stereo-preview` has two channels, which voice notes mix down to one |
| `apiKey` | `ANIWAFFLE_API_KEY` from the environment |

Aniwaffle reads inline [emotion and sound tags](https://aniwaffle.com/docs/emotion-tags) such as `[laughing]`. The plugin passes them on unchanged.

For commercial use you need a paid [plan](https://aniwaffle.com/pricing) and a voice that allows it. Of the built-in voices, Kohana, Miharu (`builtin_voice_067`) and Shiho (`builtin_voice_069`) do.

## If there is no sound

| Message | What to do |
| --- | --- |
| `aniwaffle: not configured` | The Gateway cannot see the key. Put it in `~/.openclaw/.env` and restart the Gateway. |
| `HTTP 401 unauthorized` | The key is wrong or was deleted. |
| `The Aniwaffle API key has a space, a line break …` | Copy the key again and put it on one line. |
| `HTTP 400 invalid_voice` | Use a voice ID from the list above, not a name. |
| `HTTP 402 insufficient_credit` | You are out of credits, or the reply is over your plan's length. On Free, send `/tts limit 450`. |
| A file instead of a voice note, or no voice note | Install `ffmpeg` on the Gateway host. |

## What it sends

Each spoken reply sends its text, the voice ID, the model and the plugin's name and version to `https://aniwaffle.com/v1/tts` with your key. Listing voices calls `https://aniwaffle.com/v1/voices` the same way. The plugin itself keeps nothing and does not retry. OpenClaw stores the audio it delivers, and can fall back to another speech provider you have set up.

## Development

```bash
node --test test/*.test.mjs
```

[BSD-2-Clause](LICENSE)
