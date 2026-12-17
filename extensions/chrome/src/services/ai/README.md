# Trust5 provider layer

The provider router supports:

- Ollama's local `/api/chat` endpoint (no cloud key required).
- OpenAI Chat Completions and the opt-in OpenAI Responses adapter for OpenAI/custom compatible profiles.
- OpenAI-compatible endpoints for OpenRouter, Groq, DeepSeek, Mistral, xAI/Grok, Together AI, Fireworks AI, Cerebras, Perplexity, LM Studio, and custom compatible servers.
- Z.ai's OpenAI-compatible chat-completions API, configurable by base URL and model.

The Settings page can fetch model IDs from compatible `/models` endpoints, scan the standard local Ollama and LM Studio addresses, and send a short test prompt. Provider keys are stored separately in encrypted extension storage. OpenRouter can list free model IDs, but even a free cloud model generally requires an OpenRouter API key and is subject to provider availability and limits; cloud access is not zero-configuration.
- Anthropic Messages.
- Gemini `generateContent`.

Provider settings and keys are stored in Chrome extension storage. API-key storage uses the existing encrypted storage category. Browser-side API calls mean the key is available to the local browser profile; this is suitable for a personal extension but is not a substitute for a server-side secret vault in a multi-user hosted product. Each cloud provider has its own key slot so failover cannot accidentally reuse another provider's credential.

Arena is available as an official OpenAI-compatible provider preset. Trust5 preconfigures `https://api.arena.ai/v1` and `arena-auto`; add an API key from the Arena dashboard. Arena API usage is billed against the workspace balance and its rate limits apply. The `arena-auto` model is tuned for coding; discover or enter a direct model ID when preferred. See [Arena API docs](https://platform.arena.ai/docs/api).

For spoken responses, the extension supports the browser's built-in speech, OpenAI TTS, and ElevenLabs TTS. The latter two send reply text to those services and may incur separate charges; their keys stay in local extension storage. Browser speech input and the optional OpenAI realtime voice server are separate features. No third-party realtime ElevenLabs conversation is claimed.

## Ollama

Start Ollama locally and pull a model, for example:

```powershell
ollama serve
ollama pull gemma4:e4b
```

Set the Ollama URL to `http://localhost:11434`. Depending on your Ollama version and browser environment, you may need to allow the extension origin using `OLLAMA_ORIGINS`. Do not expose the Ollama port to the public internet.

## OpenAI-compatible endpoints

Set the base URL to the server's API root ending in `/v1`, for example `http://localhost:1234/v1`. Enter a key only if the server requires one. Trust5 appends `/chat/completions`.

## Opt-in local smoke test

From `extensions/chrome`, run this only when you want to send a short, non-sensitive marker prompt to a local model:

```powershell
$env:TRUST5_LOCAL_SMOKE = "1"
$env:TRUST5_SMOKE_PROVIDER = "ollama"
$env:TRUST5_SMOKE_MODEL = "your-installed-model"
npm run smoke:local
```

For LM Studio, set `TRUST5_SMOKE_PROVIDER="openai-compatible"` and `TRUST5_SMOKE_BASE_URL="http://localhost:1235/v1"`. The script refuses non-loopback URLs, HTTPS, URL credentials, and runs without the explicit opt-in and model name; it also caps the response at 256 KB and times out after 60 seconds. It sends no API key. This validates only local endpoint reachability and a basic completion; it does not verify the Chrome extension's CORS, permissions, UI, or full provider integration. Do not put private prompts in this smoke test.

## Limits

Model context windows, local RAM/VRAM, API quotas, provider image/file limits, and browser storage limits still apply. Trust5 does not claim unlimited context or unlimited file sizes. Text attachments use local extraction; Knowledge Library indexing uses local Chrome storage and optional Ollama embeddings. A one-frame `getDisplayMedia` capture may be added to prompts for vision-capable models; it is opt-in per capture, and image support differs by provider/model. These paths have mocked payload-conversion tests but still need real-provider and Chrome/device interoperability testing.
