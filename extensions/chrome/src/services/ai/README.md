# Trust5 provider layer

The provider router supports live model discovery for:

- Ollama's local `/api/chat` endpoint (no cloud key required).
- OpenAI Chat Completions, Anthropic Messages and Gemini `generateContent`.
- OpenAI-compatible Chat Completions endpoints: custom endpoints, OpenRouter, DeepSeek, xAI/Grok, Mistral, Groq, Z.ai/GLM, OpenCode Zen, Together AI, Fireworks AI and Cerebras.

The model picker queries each provider's `/models` catalog when supported. Catalog contents depend on the user's account, region, plan and current provider availability; discover models and run **Test model connection** before relying on a profile. Compatibility gateways only use the Chat Completions protocol here. Some OpenCode Zen models or provider features may require Responses, Anthropic Messages, multimodal, or tool-specific protocol support and are not guaranteed to work through this generic adapter.

Provider settings and keys are stored in Chrome extension storage. API-key values are AES-GCM ciphertext, but the key is derived from the public extension ID and storage-key name, so this is obfuscation rather than a meaningful security boundary. Browser-side API calls also mean keys are available to the local browser profile; this is not a substitute for a server-side secret vault in a multi-user hosted product.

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
