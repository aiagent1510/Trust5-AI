# Trust5 AI Assistant

Trust5 is a Chrome side-panel assistant built from the OpenSidekick Apache-2.0 project. This repository is the independent Trust5 development fork; the upstream project and the live Trust5 website are not modified by work here.

## Current build

Current product version: **0.1.0**. CI installs locked dependencies, runs the Node regression suite, reports the full dependency audit, gates high/critical production dependency vulnerabilities, builds the extension and packages the install ZIP on pushes to every branch.

- Trust5-branded Chrome extension and settings page.
- Provider router for local Ollama, OpenAI Chat Completions and Responses, Anthropic, Gemini, Z.ai, OVHcloud AI Endpoints and OpenAI-compatible chat-completions servers, including opt-in single-frame visual understanding.
- User-directed OpenAPI 3 JSON spec scanning for OpenAI-compatible APIs; derives and validates the base URL and reports chat/model-list capabilities without global GitHub crawling or executing spec operations.
- Optional automatic provider failover with an ordered backup list, retry handling for quota/rate-limit and temporary service failures, and visible provider-switch notices in chat.
- Local-first privacy control: cloud failover from Ollama is disabled unless the user explicitly enables it. Unconfigured backup providers are skipped.
- Ollama model discovery through the local tags endpoint.
- Provider/model, endpoint, generation and system-prompt preferences.
- Ollama local model discovery and streamed model downloads.
- API keys stored in the extension's existing encrypted local-storage category.
- Separate ordinary assistant chat and browser-agent mode.
- Assistant conversations persisted separately by browser tab.
- User-authored named assistant profiles with per-turn role instructions, selectable in chat and stored locally; they share Trust5 safety controls and do not receive separate tools or approval privileges.
- Reusable user-authored skills and prompt templates, selected explicitly for each use; neither can grant tool permissions.
- Local conversation search by message text, JSON export by conversation or all saved threads, and explicit retention pruning controls; legacy undated conversations are kept unless manually cleared.
- Explicit, user-managed local Memory notes stored in IndexedDB, with opt-in retrieval for relevant assistant questions and per-note deletion.
- A shared voice layer for Chrome speech recognition/synthesis plus an optional GPT-Live WebRTC speech-to-speech session, with microphone controls and a separate local credential/session server.
- One-off attachment extraction for text/code, page-labeled PDF text, local English OCR for scanned PDF pages, DOCX, XLSX and ZIP archives.
- Local IndexedDB Knowledge Library with overlapping text chunks, indexed-term retrieval, optional Ollama semantic embeddings, source metadata, document listing and deletion.
- XLSX ingestion includes worksheet cell values/formulas plus embedded chart titles, series names, formula ranges and cached category/value data for model context.
- Hybrid keyword/vector retrieval using the local `nomic-embed-text` model by default; if Ollama embeddings are unavailable, Trust5 falls back to keyword retrieval.
- Batched semantic indexing with per-file progress feedback; semantic scans are capped at 5,000 chunks for bounded browser memory use. Knowledge chunking prefers row/page boundaries and stores source character offsets for reproducible evidence references.
- Assistant queries automatically retrieve up to five relevant knowledge excerpts and ask the model to cite filenames, chunk sections, and source character ranges when available. The user turn includes a collapsible local evidence panel showing the exact excerpts supplied to the model. Retrieved document excerpts are treated as untrusted reference data, not instructions; citations still require the model to accurately support its claims.
- Original browser-agent capability retained as a separate mode, with single-run protection, tab-target locking during active tasks, surfaced action/screenshot errors and cleanup of timed-out copilot listeners.

## Local installation (developer build)

Requirements: Node.js 18 or newer and Google Chrome.

```powershell
cd extensions/chrome
npm ci
npm run build
npm run package:zip
```

The build now copies the manifest, icons and PDF worker into `dist`, making that folder a self-contained unpacked extension. Open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select `extensions/chrome/dist`. `npm run package:zip` creates `artifacts/Trust5-Chrome-Extension-Test.zip` with `manifest.json` at the archive root; extract it and select the extracted folder to load in Chrome. The GitHub Actions artifact contains the unpacked folder and this install ZIP. Download the newest successful `trust5-chrome-extension` artifact from [GitHub Actions](https://github.com/aiagent1510/Trust5-AI/actions). Open a successful Chrome extension build, expand **Artifacts**, and download the ZIP.

To update after pulling changes, run the build again and press Reload on the extension card.

### Run regression tests

```powershell
cd extensions/chrome
npm test
```

The Node test suite covers provider routing and model selection across Ollama, OpenAI, OpenAI-compatible, Gemini, Anthropic and Z.ai; credential and failure classification; cloud-fallback privacy; streamed response safety; storage error handling; persistent companion queue state; vector-similarity edge cases; and voice utilities. Tests use mocked fetch/storage and do not require paid API credentials. The suite runs from `extensions/chrome` and includes the local companion tests.

## Configure a provider

Open the extension settings from the side panel.

### Local Ollama

1. Install and run Ollama on your PC.
2. Pull a model, e.g. `ollama pull gemma4:e4b`.
3. Keep the server at `http://localhost:11434` (or set your own local address).
4. In Trust5 settings choose **Ollama**, discover installed models, select one and save.

Ollama must permit requests from the extension origin. If the browser blocks local requests, configure Ollama's allowed origins for your local Chrome extension. Do not expose the Ollama API to the public internet.

### Online providers

Add the relevant API key in Trust5 settings, choose the provider, set the model and save. Prompts sent to an online provider are processed by that provider and are not local-only.

### Z.ai / GLM

Choose **Z.ai · GLM models**, save a Z.ai API key, and set the model ID and API base URL in provider settings. The default API root is `https://api.z.ai/api/paas/v4`; Trust5 appends `/chat/completions`. Verify model availability and billing with Z.ai before use.

### OpenAI-compatible servers and OVHcloud

Choose **OpenAI-compatible** or a built-in OpenAI-compatible provider such as **OVHcloud AI Endpoints**. The OVHcloud preset uses `https://oai.endpoints.kepler.ai.cloud.ovh.net/v1` with `qwen3-vl-30b-a3b`; you can edit either value. Add an OVHcloud key if you have one; Trust5 permits a blank key for services that explicitly allow anonymous access. Provider limits still apply.

For other compatible services, set the API root (normally ending in `/v1`), model name and optional key. Trust5 calls `/chat/completions`, discovers `/models` when available, and maps attached images to the OpenAI-compatible vision payload. OpenAI and custom OpenAI-compatible profiles can select **OpenAI Responses** instead; this uses `/responses` with streamed text/image input and supports MCP function calls through the same explicit per-call approval flow as Chat Completions. Service-specific compatibility must still be verified with that endpoint. In a model profile, you may enter a user-chosen OpenAPI 3 JSON spec URL and press **Scan API spec**. Trust5 asks before making a credential-free GET; it rejects redirects, times out after 10 seconds, caps the response at 1 MB, and displays the discovered route for review. The endpoint is applied only after you choose **Use endpoint**. Trust5 only parses the spec; it does not execute documented operations. Only HTTPS or loopback HTTP URLs are accepted. The scanner recognizes `POST /chat/completions` or `POST /responses`, choosing Chat Completions by default when both exist and Responses mode for Responses-only specs. OpenAPI Responses-only services need the explicit OpenAI Responses profile mode if the service implements that request schema. For GitHub, you may enter one public repository root and choose **Discover GitHub spec**; Trust5 makes two unauthenticated API GETs, displays license/update details and checks a few recognized root-level JSON spec names. It does not run GitHub-wide searches, recursively crawl repositories, send tokens, or execute discovered operations.

### Automatic provider failover

1. Add and save API keys for the online providers you want to use as backups.
2. In **Automatic provider failover**, enable automatic switching.
3. Enter backup provider IDs in priority order, separated by commas: `gemini, openai, anthropic, zai, ollama`.
4. Save settings. Trust5 skips backups that are not configured and temporarily cools down providers after retryable failures.
5. If Ollama is your primary provider, cloud backups remain blocked until you explicitly enable **Allow cloud backups**. Enabling this sends the current conversation prompt to the chosen cloud provider.

Failover is disabled by default. It retries quota/rate-limit and temporary availability failures, not invalid credentials or invalid model selections. It will not restart on another provider after text has already streamed to the chat, to avoid duplicate answers. A provider's own account quota still applies; Trust5 cannot create extra quota or rotate multiple accounts for the same provider.

## Experimental local companion prototype

An optional Node.js loopback task service is documented in [tools/companion](tools/companion/README.md). The Chat side panel includes a task queue for the paired companion. With a local Ollama model configured, the companion can generate draft/plan/answer results while Chrome is closed; it does not browse, run shell commands, or perform external actions.

## Optional GPT-Live voice

Trust5 can start a natural speech-to-speech session using GPT-Live over WebRTC. The browser extension does not store or send your permanent OpenAI API key. A small local Node server keeps that key in its environment and creates the session. See [the live voice server setup guide](tools/live-voice-server/README.md).

The helper requires Node.js 18+, an OpenAI API key with GPT-Live access, and the exact installed extension origin. It binds to 127.0.0.1 and rejects requests from origins other than the configured extension ID. Live audio is sent to OpenAI and API usage is billed separately from ChatGPT subscriptions. Live voice is disabled until explicitly enabled in Trust5 settings.

## Local Memory

Memory notes are created only when the user explicitly adds them in the Memory panel. They remain in the local Chrome profile's IndexedDB store and are not uploaded as a library or profile sync service. When **Use relevant notes in assistant answers** is enabled, matching notes are included in the prompt sent to the selected AI provider. Delete individual notes in the panel or disable retrieval in settings. Memory data is not currently encrypted at rest.

## Security and privacy notes

- Keys are stored in this browser profile using the existing extension storage encryption mechanism. This is local-at-rest obfuscation/encryption, not a server-side secrets vault or protection against malware or someone with access to the unlocked browser profile.
- Knowledge Library document text and search indexes are stored in this Chrome profile's IndexedDB database; they are not uploaded to a Trust5 server by the library feature. When you ask a question, matching excerpts are included in the prompt sent to your selected AI provider and a copy of the evidence excerpts is retained with that local chat turn for review. Indexed documents and chat history are not currently encrypted at rest, so protect your Windows account and Chrome profile accordingly.
- Local models keep inference on your own machine, subject to the local server and its configuration. Scanned-PDF OCR runs locally with bundled English trained data; scanned pages are rasterized by PDF.js and OCR is limited to 100 pages per PDF. The companion sends task text only to loopback Ollama; queued task instructions and results are plaintext in the companion's local JSON file.
- Screen sharing captures a single user-selected frame after Chrome's sharing chooser; Trust5 stops the capture track immediately and sends the image only when you submit the chat. The image remains in local chat history until cleared and is not encrypted at rest.
- The browser agent requires powerful Chrome debugging permissions to interact with websites. Click, typing, keypress and drag actions now pause for explicit one-time approval in the side panel; passive actions such as wait, scroll and screenshot do not. Approval requests expire after two minutes, and Stop cancels a pending approval. Review each action and use the agent only on sites and tasks you trust.
- Website host access is optional and requested for one HTTP/HTTPS origin only when you start Browser agent; no page content script runs automatically across all sites. The Trust5 site allowlist adds a separate app-level restriction. The Chrome `debugger` permission remains an install-time permission because the existing agent architecture uses DevTools Protocol; review that permission before installing, and do not use the browser agent on sensitive sites.
- Do not paste credentials, private keys or confidential data into a provider unless you are comfortable with that provider processing it.

## Roadmap

See [the capability roadmap and GitHub adoption review](docs/POWERFUL_ASSISTANT_ROADMAP.md) for the feature inventory, research notes, compatibility boundaries, and phased plan for broader model/API support, durable workflows, and safety evaluation.

## Important implementation status

This is an active development build, not a production release. The Knowledge Library supports hybrid lexical/vector retrieval with optional local Ollama embeddings and a keyword fallback; semantic scans are capped at 5,000 chunks. Browser-agent actions that can interact with page controls require approval, while passive page observation and scrolling remain automatic. The local companion executes queued text-generation tasks with Ollama and persists/retries them, but it does not perform browser, shell, email, or file-system actions. The chat supports a user-selected single screen frame for vision-capable providers; the frame is not continuously captured. Remaining work includes advanced spreadsheet formula/chart understanding, multi-step agent plans, real Windows/Chrome pairing validation, and end-to-end safety/evaluation tests. GPT-Live remains a separate voice conversation rather than shared chat/tool context. Browser storage, local model capacity, context windows and provider limits apply; Trust5 does not claim unlimited files or context.

## Licence

The upstream project is licensed under Apache License 2.0. The original `LICENSE` and attribution are retained. Trust5 changes are maintained in this fork.
