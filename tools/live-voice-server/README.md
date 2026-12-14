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
node .\server.mjs
```

The default voice is `halo` (natural British English); set `TRUST5_LIVE_VOICE` to `vesper` for a natural British male voice. The server binds to `127.0.0.1` only. It rejects requests unless the Origin exactly matches the extension ID you configured. Do not expose this local service to the public internet. Keep the API key in the server environment; never paste it into Trust5's extension settings or source code.

## Configure Trust5

Open Trust5 settings, enable **Live voice**, and set the session server URL to:

`http://127.0.0.1:3215/api/session`

Save settings, reopen the side panel and use **Live Voice**. Chrome will ask for microphone permission the first time. Click the button again to end a session.

## Privacy and cost

Live voice sends microphone audio to OpenAI for processing and receives generated audio. The local server keeps the permanent API key out of the extension and browser. Audio processing and session duration may incur API charges. Stop the session when finished.

The server uses GPT-Live `gpt-live-1.1` and the current WebRTC session endpoint. It does not add browser-control tools to the live session; Trust5's browser agent remains a separate mode.
