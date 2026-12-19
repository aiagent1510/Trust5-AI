# Trust5 optional GPT-Live session server

This small local service enables real-time speech-to-speech in the Chrome extension. It is optional: the normal extension, local Ollama chat, browser speech input and browser speech output continue to work without it.

## Requirements

- Node.js 18 or newer (uses the built-in `fetch`; no npm packages required).
- An OpenAI API key with access to GPT-Live. API usage is billed separately from ChatGPT subscriptions.
- The installed Trust5 Chrome extension ID.

## Start it on Windows PowerShell

1. Install/load the Trust5 unpacked extension in Chrome.
2. Open `chrome://extensions`, find Trust5 and copy its ID.
3. Open PowerShell in this folder.
4. Set the two environment values for this PowerShell window:

```powershell
$env:OPENAI_API_KEY = "YOUR_OPENAI_API_KEY"
$env:TRUST5_EXTENSION_ORIGIN = "chrome-extension://YOUR_32_CHARACTER_EXTENSION_ID"
$env:TRUST5_LIVE_TOKEN = (node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
Write-Host "Copy this pairing token into Trust5 Settings > API keys > Live voice server pairing token:" $env:TRUST5_LIVE_TOKEN
node .\server.mjs
```

The default voice is `halo`; set `TRUST5_LIVE_VOICE` to another supported voice to change it. The default model is `gpt-live-1.1`; set `TRUST5_LIVE_MODEL` to a model available to your OpenAI account to change it. You can customise the assistant behaviour with `TRUST5_LIVE_INSTRUCTIONS`. The server binds to `127.0.0.1` only. It checks both the exact extension Origin and a 256-bit bearer pairing token; Origin checks alone are not authentication. Paste the generated pairing token into Trust5 Settings > API keys > Live voice server pairing token. Keep both the OpenAI API key and pairing token private. Do not expose this local service to the public internet.

## Configure Trust5

Open Trust5 settings, enable **Live voice**, and set the session server URL to:

`http://127.0.0.1:3215/api/session`

Save settings, reopen the side panel and use **Live Voice**. Chrome will ask for microphone permission the first time. Click the button again to end a session.

## Privacy and cost

Live voice sends microphone audio to OpenAI for processing and receives generated audio. The local server keeps the permanent API key out of the extension and browser. Audio processing and session duration may incur API charges. Stop the session when finished.

The server uses the configured GPT-Live model (default `gpt-live-1.1`) and the current WebRTC session endpoint. It does not add browser-control tools to the live session; Trust5's browser agent remains a separate mode.
