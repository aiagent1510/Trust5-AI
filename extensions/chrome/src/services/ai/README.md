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

## Limits

Model context windows, local RAM/VRAM, API quotas, provider file limits, and browser storage limits still apply. Trust5 does not claim unlimited context or unlimited file sizes. Large-file ingestion, indexed knowledge bases, streaming, and tab-isolated project memory are planned follow-on modules and must be tested independently before being described as production-ready.

## LM Studio

Start LM Studio's Developer > Local Server, load the model you want Trust5 to use, and enable CORS for browser-extension requests. Use `http://localhost:1234/v1` for the same PC, or `http://<private-LAN-IP>:1234/v1` for another trusted PC. Trust5 discovers the model IDs exposed by `GET /v1/models` and sends chat/test requests to `POST /v1/chat/completions`; authentication is optional unless enabled in LM Studio. Vision requests use OpenAI-compatible image URL content blocks and require a loaded vision-capable model. Keep the server restricted to your private network; do not expose port 1234 to the public internet.


## OVHcloud AI Endpoints (Kepler)

Create an **OVHcloud AI Endpoints · Kepler** model profile. The default API base URL is `https://oai.endpoints.kepler.ai.cloud.ovh.net/v1` and the default model ID is `qwen3-vl-30b-a3b`. Trust5 uses the OpenAI-compatible `/models` and `/chat/completions` routes; the API key is optional for endpoints that permit anonymous access, but add your OVHcloud key for authenticated usage and higher service limits. The Qwen3-VL model accepts image input when the endpoint and selected model expose vision support. The catalogue page path `/gladia` is not the API base URL. The separate `/v1/responses` route is not used by the current Chat Completions adapter.
