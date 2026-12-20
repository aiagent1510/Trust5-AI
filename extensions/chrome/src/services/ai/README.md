# Trust5 provider layer

The provider router supports live model discovery for:

- Ollama's local `/api/chat` endpoint (no cloud key required).
- OpenAI Chat Completions, Anthropic Messages and Gemini `generateContent`.
- OpenAI-compatible Chat Completions endpoints: custom endpoints, OpenRouter, DeepSeek, xAI/Grok, Mistral, Groq, Z.ai/GLM, OpenCode Zen, Together AI, Fireworks AI, Cerebras and Meta Model API.

Reasoning models can stream their thinking text. Trust5 shows it in a collapsible **Thinking** block above the answer. It reads `reasoning_content` / `reasoning` deltas from OpenAI-compatible streams (Meta Muse, xAI Grok, DeepSeek, OpenRouter), Anthropic `thinking_delta`, Gemini `thought` parts and Ollama `message.thinking`. Thinking text is not spoken aloud by voice chat.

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


## Meta Model API (Muse)

Meta Model API is OpenAI-compatible. In Trust5 settings, open **Meta Muse, web search and live voice**: choose `muse-spark-1.3` (general work), `muse-wonder-1.0` (long, complex tasks) or `muse-ember-1.1` (fast repeated tasks), save your Model API key in the Meta slot, then press **Save Meta Muse as active model**. This creates a **Custom OpenAI-compatible** profile with base URL `https://api.meta.ai/v1`, so it also appears in the model list and can be edited there. Trust5 calls `/models` and `/chat/completions` with the key as a Bearer token and keeps Meta keys in a separate storage slot. Meta reasoning models always think; Trust5 shows their thinking when the stream includes it. For search grounding, turn on **Web search**: Trust5 then calls `https://api.meta.ai/v1/responses` with `tools: [{ "type": "web_search" }]` and appends the cited source links.

## Web search grounding

**Web search** is off by default. When it is on:

- OpenAI, Meta Model API (Muse) and xAI (Grok) use the Responses API (`/responses`) with `tools: [{ "type": "web_search" }]`. This is the current supported route: xAI removed live search from Chat Completions (`search_parameters` now fails), and Meta offers search grounding only on the Responses API.
- Anthropic sends the `web_search_20250305` tool on `/v1/messages`.
- Gemini sends `tools: [{ "google_search": {} }]` on `generateContent`.
- Ollama, LM Studio, OpenRouter and other OpenAI-compatible gateways answer normally without search.

The model decides whether a search is needed. Search queries leave the browser, go only to the selected provider, and may be billed by that provider. Answers stream as usual; a `Sources:` list is added once at the end when the response includes `url_citation` annotations.

## Live voice with Muse Realtime Voice and Grok Voice

Open **Meta Muse, web search and live voice** in settings and choose the live voice engine. Then use **+ > Live voice conversation** in the side panel chat.

- **server** (default): the existing GPT-Live WebRTC session server URL.
- **Muse Realtime Voice:** Trust5 connects directly to `wss://api.meta.ai/v1/voice/realtime` and sends the handshake as the first frame with your saved Meta key (`authorization.access_token`), model `muse-realtime-voice-1.0`, 24 kHz PCM audio and `native_vad` turn detection. When Web search is on, the session delegates lookups to `muse-ember-1.1` with the `web_search` tool.
- **Grok Voice:** Trust5 asks `POST https://api.x.ai/v1/realtime/client_secrets` for a short-lived token with your saved xAI key, then opens `wss://api.x.ai/v1/realtime?model=grok-voice-latest` with the `xai-client-secret.<token>` WebSocket subprotocol. It sends `session.update` with the chosen voice, 24 kHz PCM audio, `server_vad` and, when Web search is on, the `web_search` tool.

Microphone audio is captured at 24 kHz in the side panel and played back live. Both engines are billed by their provider per minute and for searches. A relay server is still recommended if you later add other users; for your own browser profile the key stays in local extension storage.

## Cloud voices

Voice chat and spoken replies use the saved **Speech provider** setting. With **Browser voice**, speech stays in Chrome. With **OpenAI TTS** or **ElevenLabs**, Trust5 reads the reply text and sends it to the official provider host to make audio, then plays the audio without saving it. The OpenAI speech request always uses `https://api.openai.com/v1/audio/speech` and ignores the chat base URL, so the key never goes to another provider.

## OVHcloud AI Endpoints (Kepler)

Create an **OVHcloud AI Endpoints · Kepler** model profile. The default API base URL is `https://oai.endpoints.kepler.ai.cloud.ovh.net/v1` and the default model ID is `qwen3-vl-30b-a3b`. Trust5 uses the OpenAI-compatible `/models` and `/chat/completions` routes; the API key is optional for endpoints that permit anonymous access, but add your OVHcloud key for authenticated usage and higher service limits. The Qwen3-VL model accepts image input when the endpoint and selected model expose vision support. The catalogue page path `/gladia` is not the API base URL. The separate `/v1/responses` route is not used by the current Chat Completions adapter.
