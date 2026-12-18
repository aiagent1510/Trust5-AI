# Trust5 AI Assistant

Trust5 is a Chrome side-panel assistant built from the OpenSidekick Apache-2.0 project. This repository is the independent Trust5 development fork; the upstream project and the live Trust5 website are not modified by work here.

## Live Free API Finder

Trust5 can refresh a live catalogue of free-tier LLM API providers from the public
[free-llm-api-hub dataset](https://github.com/pacocartones/free-llm-api-hub).
The catalogue includes source verification dates, model IDs, rate-limit notes,
signup links, card requirements and commercial-use caveats. Trust5 filters this
to text providers that declare OpenAI-compatible inference endpoints.

The finder can check whether a provider's `/models` endpoint is online, requires
a key, is rate-limited, or is unavailable. An endpoint check is not proof that
chat completions or tool calling work: after adding a provider, enter your own
key from its official signup page, refresh its models, and run Trust5's
connection test. Model capability tests remain separate.

**Trust5 does not harvest API keys from GitHub.** Public repositories are used
only as metadata sources; exposed credentials in commits, gists or issue
threads are not collected, tested or added. Keys are supplied by the user and
stored in the encrypted API-key store. Free quotas are provider-controlled and
may change or prohibit certain uses. Read the linked provider terms before
using a free tier, especially for commercial or UK/EU-facing services.

The dataset is MIT-licensed; Trust5 consumes its published JSON feed at runtime
and does not bundle its provider records. Source: [pacocartones/free-llm-api-hub](https://github.com/pacocartones/free-llm-api-hub).

## Current build

Current product version: **0.1.0**. CI installs locked dependencies, runs the Node regression suite, performs a dependency security audit and builds the unpacked Chrome extension.

- Trust5-branded Chrome extension and settings page.
- Provider router for local Ollama, OpenAI, Anthropic, Gemini, and OpenAI-compatible gateways including OpenRouter, DeepSeek, xAI/Grok, Mistral, Groq, Z.ai/GLM, OpenCode Zen, Together AI, Fireworks AI and Cerebras.
- Live per-provider model discovery and a compact in-chat model selector, so current flagship IDs come from the user's enabled provider catalog instead of a stale hard-coded list. All third-party gateways use their OpenAI-compatible Chat Completions interface; a model exposed by a gateway but requiring a different protocol will fail the connection test.
- Optional automatic provider failover with an ordered backup list, retry handling for quota/rate-limit and temporary service failures, and visible provider-switch notices in chat.
- Local-first privacy control: cloud failover from Ollama is disabled unless the user explicitly enables it. Unconfigured backup providers are skipped.
- Multi-profile model manager: add a profile by provider, discover models exposed to the configured account or endpoint, select a model, test a real response and switch the active profile.
- Live model discovery for Ollama, OpenAI, Anthropic, Gemini and OpenAI-compatible endpoints; Ollama also supports streamed local model downloads.
- Provider/model, endpoint, generation and system-prompt preferences.
- API keys stored as AES-GCM ciphertext in the extension's local-storage category. The key is deterministically derived from the publicly visible extension ID and storage-key name; this is obfuscation against casual inspection, not a security boundary against extension inspection or access to an unlocked Chrome profile.
- Separate ordinary assistant chat and browser-agent mode, with streamed replies, in-flight cancellation (including Escape), response regeneration, Markdown formatting, copy actions and starter prompts. Chat history is saved locally with debounced writes and bounded storage (up to 200 messages and 300,000 characters per tab; older or oversized text is trimmed).
- Tab-scoped conversations ignore stale async loads and stop active work when you switch target tabs, preventing cross-tab reply leakage.
- Permission-based Screen Vision: the user starts Chrome's native screen chooser, sees a local preview and persistent Stop sharing control, and manually sends a still frame to the active vision-capable model. No audio or automatic frame streaming is captured; screenshots are not saved in chat history, and image requests never automatically fail over to another provider.
- Assistant conversations persisted separately by browser tab.
- Explicit, user-managed local Memory notes stored in IndexedDB, with opt-in retrieval for relevant assistant questions and per-note deletion.
- A shared voice layer for Chrome speech recognition/synthesis plus an optional GPT-Live WebRTC speech-to-speech session, with microphone controls and a separate local credential/session server.
- One-off attachment extraction for text/code, PDF, DOCX, XLSX and ZIP archives. Imports are limited to 25 MB per file, 200 PDF pages, 100 ZIP entries, 15 MB per expanded ZIP entry, 50 MB total expanded archive data, and 2 MB of extracted text.
- Local IndexedDB Knowledge Library with overlapping text chunks, indexed-term retrieval, optional Ollama semantic embeddings, source metadata, document listing and deletion.
- Hybrid keyword/vector retrieval using the local `nomic-embed-text` model by default; if Ollama embeddings are unavailable, Trust5 falls back to keyword retrieval.
- Batched semantic indexing with per-file progress feedback; semantic scans are capped at 5,000 chunks for bounded browser memory use.
- Assistant queries automatically retrieve up to five relevant knowledge excerpts and ask the model to cite filenames and section numbers.
- Original browser-agent capability retained as a separate mode, with single-run protection, tab-target locking during active tasks, surfaced action/screenshot errors and cleanup of timed-out copilot listeners.

## Local installation (developer build)

Requirements: Node.js 18 or newer and Google Chrome.

```powershell
cd extensions/chrome
npm ci
npm run build
```

The build now copies the manifest, icons and PDF worker into `dist`, making that folder a self-contained unpacked extension. Open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select `extensions/chrome/dist`. The GitHub Actions artifact contains the same ready-to-load folder. Download the newest successful `trust5-chrome-extension` artifact from [GitHub Actions](https://github.com/aiagent1510/Trust5-AI/actions). Open a successful Chrome extension build, expand **Artifacts**, and download the ZIP.

To update after pulling changes, run the build again and press Reload on the extension card.

### Run regression tests

```powershell
cd extensions/chrome
npm test
```

The Node test suite covers provider failover error classification, image-payload validation and multimodal request formatting for Ollama/OpenAI/Anthropic/Gemini, vector-similarity edge cases, spoken-response cleanup/chunking, voice selection and settings normalization, speech-recognition transcript parsing, Chrome storage callback failures and document archive limits. Companion API tests cover authentication, CORS, input validation, state conflicts and sanitized internal errors. The same tests run automatically in GitHub Actions before every extension build.

## Configure a provider and add a model

Open **Trust5 settings** using the gear in the Chrome side panel. The settings page is divided into **Models & providers**, **API keys**, **Windows Companion**, and **Voice & Memory**.

1. Open **API keys** and add the key for the cloud provider you plan to use. Save settings. Ollama does not need an API key; a custom OpenAI-compatible endpoint may use one if its server requires it.
2. Return to **Models & providers**. In **Add a model provider**, choose Ollama, OpenAI, Anthropic, Gemini or a custom OpenAI-compatible endpoint, then select **Add model**.
3. Check the profile name and endpoint. For a custom endpoint, set its API root (normally ending in `/v1`).
4. Select **Discover available models**. Trust5 asks that provider or endpoint for the model list available to the saved or newly entered credential. Select a returned model from the list.
5. Select **Test model connection**. Trust5 sends a short test prompt and requires a text response; a successful list request by itself does not count as a working model.
6. Save settings. The profile marked **Active** is used for new Assistant Chat requests. Add more profiles when you want to keep several models available and switch between them.

If a provider cannot list models through its API, enter the exact model identifier manually and use **Test model connection** to check it. Model availability, access permissions and billing depend on the provider account.

## Screen Vision

1. Open **Tools** in the chat composer and select **Share screen**.
2. Choose a browser tab, window or entire display in Chrome's native screen-sharing chooser. Trust5 does not start capturing until you approve this prompt.
3. A preview and persistent **Screen sharing is on** banner appear. Use **Stop sharing** at any time, or stop the share from Chrome's own sharing controls.
4. Type what you want Trust5 to inspect, then press **Ask about screen**. If the message is blank, Trust5 asks the model to read the visible chat/interface and explain what is happening.
5. Trust5 captures one still image for that request. It does not send continuous video frames or capture audio. The screen stream remains local until you explicitly send a capture. The image is not saved in the chat history.

Screen Vision works in **Assistant** mode (including Build prompts), not Browser Agent or the 24/7 Work queue. The active model must support image input; a text-only model may reject the request. Trust5 sends the screenshot only to the active provider and disables automatic provider failover for that image request, so it will not silently forward your screen to another provider. When you choose **Ask about screen**, the screenshot and your prompt are sent to that provider and may be subject to its data handling, image limits and API charges.

### Local Ollama

1. Install and run Ollama on your PC.
2. Pull a model, e.g. `ollama pull gemma4:e4b`.
3. Keep the server at `http://localhost:11434` (or set your own local address).
4. Add an Ollama profile, discover installed models, select one, test it and save.

Ollama must permit requests from the extension origin. If the browser blocks local requests, configure Ollama's allowed origins for your local Chrome extension. Do not expose the Ollama API to the public internet.

### OpenAI-compatible servers

Select **Custom OpenAI-compatible endpoint**, enter the API root (normally ending in `/v1`), and add an optional key if required by that server. Trust5 uses `/models` for discovery and `/chat/completions` for chat.

### Automatic provider failover

1. Add and save API keys for the online providers you want to use as backups.
2. In **Automatic provider failover**, enable automatic switching.
3. Enter backup provider IDs in priority order, separated by commas: `gemini, openai, anthropic, ollama`.
4. Save settings. Trust5 skips backups that are not configured and temporarily cools down providers after retryable failures.
5. If Ollama is your primary provider, cloud backups remain blocked until you explicitly enable **Allow cloud backups**. Enabling this sends the current conversation prompt to the chosen cloud provider.

Failover is disabled by default. It retries quota/rate-limit and temporary availability failures, not invalid credentials or invalid model selections. It will not restart on another provider after text has already streamed to the chat, to avoid duplicate answers. A provider's own account quota still applies; Trust5 cannot create extra quota or rotate multiple accounts for the same provider.

## Optional GPT-Live voice

Trust5 can start a natural speech-to-speech session using GPT-Live over WebRTC. The browser extension does not store or send your permanent OpenAI API key. A small local Node server keeps that key in its environment and creates the session. See [the live voice server setup guide](tools/live-voice-server/README.md).

The helper requires Node.js 18+, an OpenAI API key with GPT-Live access, and the exact installed extension origin. It binds to 127.0.0.1 and rejects requests from origins other than the configured extension ID. Live audio is sent to OpenAI and API usage is billed separately from ChatGPT subscriptions. Live voice is disabled until explicitly enabled in Trust5 settings.

## Local Memory

Memory notes are created only when the user explicitly adds them in the Memory panel. They remain in the local Chrome profile's IndexedDB store and are not uploaded as a library or profile sync service. When **Use relevant notes in assistant answers** is enabled, matching notes are included in the prompt sent to the selected AI provider. Delete individual notes in the panel or disable retrieval in settings. Memory data is not currently encrypted at rest.

## Security and privacy notes

- API-key values are stored as AES-GCM ciphertext in this browser profile, but the encryption key is derived from the extension ID and storage-key name, both available to the extension. Treat this as obfuscation against casual inspection, not as a security boundary: it does not protect secrets from malware, extension inspection, or someone with access to the unlocked Chrome profile. Do not store credentials here if your threat model requires protection from those risks.
- Knowledge Library document text and search indexes are stored in this Chrome profile's IndexedDB database; they are not uploaded to a Trust5 server by the library feature. When you ask a question, matching excerpts are included in the prompt sent to your selected AI provider. Indexed document contents are not currently encrypted at rest, so protect your Windows account and Chrome profile accordingly.
- Local models keep inference on your own machine, subject to the local server and its configuration.
- The browser agent requires powerful Chrome debugging permissions to interact with websites. Use it only on sites and tasks you trust.
- The current manifest retains broad website access required by the original browser-agent implementation. A least-privilege permission redesign is required before public distribution.
- Do not paste credentials, private keys or confidential data into a provider unless you are comfortable with that provider processing it.

## Important implementation status

This is an active development build, not a production release. The Knowledge Library now supports hybrid lexical/vector retrieval when the configured local Ollama embedding model is available; it falls back to keyword ranking when embeddings cannot be generated or queried. Semantic scans are capped at 5,000 chunks, so very large libraries need further scaling work. OCR for scanned PDFs, image understanding, advanced Excel formula/chart interpretation, persistent project workspaces, richer document previews, resumable background tasks, broader model catalog/import support and the separate reusable Trust5 engine/API remain follow-on work. The voice manager separates Trust5's chat UI from the browser speech engine. An optional GPT-Live 1.1 WebRTC adapter and local session server now provide real-time speech-to-speech; browser recognition and synthesis remain the no-server fallback. The live session currently runs as a dedicated voice conversation rather than sharing Trust5's ordinary chat history or browser-agent tools. Gemini Live, richer transcript display and voice-triggered Trust5 tool use remain follow-on work. Files are read into browser memory during ingestion within the documented import limits, and the selected model's context window still limits how much material can be used in one request. Browser storage quotas and provider limits apply; Trust5 does not claim unlimited files or context.

## Licence

The upstream project is licensed under Apache License 2.0. The original `LICENSE` and attribution are retained. Trust5 changes are maintained in this fork.

### Task-aware free-provider ranking and benchmarks

The Chrome provider settings include task-specific ranking for general chat, coding, vision and browser-agent compatibility. Directory descriptions provide an initial estimate; endpoint probes add reachability and latency evidence. Use **Benchmark top 8** to run a small, deterministic OpenAI-compatible request against up to eight configured providers for the selected task. The vision probe sends a synthetic blue-circle image, and the browser probe requests a harmless function call named `trust5_probe`; neither performs browser actions. These are compatibility smoke tests, not comprehensive quality or security evaluations.

**Auto-select best passing provider** is opt-in. When enabled, Trust5 may switch the active model profile after a task benchmark, but only among providers already added and configured by the user and only when a provider passes the selected task probe. The user can leave this setting off and select a provider manually. Benchmark requests consume provider quota and send the synthetic prompt/image to that provider. Never put private customer data into a benchmark.

The benchmark only supports HTTPS endpoints (or localhost for local development), uses the profile's own key from encrypted API-key storage, and never reads credentials from public repositories. A successful benchmark confirms only the narrow probe that was run; model quality, policy compliance, tool safety, context length and service uptime still require separate evaluation.


### Build and installation

From `extensions/chrome`, run `npm ci`, `npm test`, and `npm run build`. The generated unpacked extension is in `dist/`. To install it in Chrome, open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select the `extensions/chrome/dist` folder. CI packages the same `dist/` output as the `Trust5-Free-API-Finder.zip` workflow artifact; extract the ZIP before loading it in Chrome. Keep this build marked as a development build until the permission model and security limitations above are addressed.
