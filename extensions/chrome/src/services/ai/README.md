# Trust5 provider layer

The provider router supports:

- Ollama's local `/api/chat` endpoint (no cloud key required).
- OpenAI Chat Completions.
- OpenAI-compatible endpoints (for compatible local servers and hosted gateways).
- Z.ai's OpenAI-compatible chat-completions API, configurable by base URL and model.
- Anthropic Messages.
- Gemini `generateContent`.

Provider settings and keys are stored in Chrome extension storage. API-key storage uses the existing encrypted storage category. Browser-side API calls mean the key is available to the local browser profile; this is suitable for a personal extension but is not a substitute for a server-side secret vault in a multi-user hosted product.

## Ollama

Start Ollama locally and pull a model, for example:

```powershell
ollama serve
ollama pull gemma4:e4b
```

Set the Ollama URL to `http://localhost:11434`. Depending on your Ollama version and browser environment, you may need to allow the extension origin using `OLLAMA_ORIGINS`. Do not expose the Ollama port to the public internet.

## OpenAI-compatible endpoints

Set the base URL to the server's API root ending in `/v1`, for example `http://localhost:1234/v1`. Enter a key only if the server requires one. Trust5 appends `/chat/completions`.

## Limits

Model context windows, local RAM/VRAM, API quotas, provider image/file limits, and browser storage limits still apply. Trust5 does not claim unlimited context or unlimited file sizes. Text attachments use local extraction; Knowledge Library indexing uses local Chrome storage and optional Ollama embeddings. A one-frame `getDisplayMedia` capture may be added to prompts for vision-capable models; it is opt-in per capture, and image support differs by provider/model. These paths have mocked payload-conversion tests but still need real-provider and Chrome/device interoperability testing.
