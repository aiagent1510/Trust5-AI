# Trust5 AI Assistant

Trust5 is a Chrome side-panel assistant built from the OpenSidekick Apache-2.0 project. This repository is the independent Trust5 development fork; the upstream project and the live Trust5 website are not modified by work here.

## Current build

Current product version: **0.1.0**. CI installs locked dependencies, runs the Node regression suite, reports the full dependency audit, gates high/critical production dependency vulnerabilities, builds the extension and packages the install ZIP on pushes to every branch.

- Trust5-branded Chrome extension and settings page.
- Provider router for local Ollama, OpenAI, Anthropic, Gemini, and OpenAI-compatible gateways including OpenRouter, DeepSeek, xAI/Grok, Mistral, Groq, Z.ai/GLM, OpenCode Zen, Together AI, Fireworks AI and Cerebras.
- Live per-provider model discovery and a compact in-chat model selector, so current flagship IDs come from the user's enabled provider catalog instead of a stale hard-coded list. All third-party gateways use their OpenAI-compatible Chat Completions interface; a model exposed by a gateway but requiring a different protocol will fail the connection test.
- Optional automatic provider failover with an ordered backup list, retry handling for quota/rate-limit and temporary service failures, and visible provider-switch notices in chat.
- Local-first privacy control: cloud failover from Ollama is disabled unless the user explicitly enables it. Unconfigured backup providers are skipped.
- Multi-profile model manager: add a profile by provider, discover models exposed to the configured account or endpoint, select a model, test a real response and switch the active profile.
- Evidence-based model intelligence: classify a requested task, run opt-in text/tool/vision capability probes across saved profiles, rank eligible models using measured latency and observed reliability, and retain the latest ranking locally. Optional automatic routing can choose the best recently tested model for text requests; it is off by default, requires fresh evidence, respects local-only privacy and never reroutes screen captures. Evaluation sends test prompts to configured providers and may incur API charges.
- Live model discovery for Ollama, OpenAI, Anthropic, Gemini and OpenAI-compatible endpoints; Ollama also supports streamed local model downloads.
- Provider/model, endpoint, generation and system-prompt preferences.
- API keys stored as AES-GCM ciphertext in the extension's local-storage category. The key is deterministically derived from the publicly visible extension ID and storage-key name; this is obfuscation against casual inspection, not a security boundary against extension inspection or access to an unlocked Chrome profile.
- Separate ordinary assistant chat and browser-agent mode, with streamed replies, in-flight cancellation (including Escape), response regeneration, Markdown formatting, copy actions and starter prompts. Chat history is saved locally with debounced writes and bounded storage (up to 200 messages and 300,000 characters per tab; older or oversized text is trimmed).
- Tab-scoped conversations ignore stale async loads and stop active work when you switch target tabs, preventing cross-tab reply leakage.
- Permission-based Screen Vision: the user starts Chrome's native screen chooser, sees a local preview and persistent Stop sharing control, and manually sends a still frame to the active vision-capable model. No audio or automatic frame streaming is captured; screenshots are not saved in chat history, and image requests never automatically fail over to another provider.
- Assistant conversations persisted separately by browser tab.
- Explicit, user-managed local Memory notes stored in IndexedDB, with opt-in retrieval, per-note editing/deletion, delete-all, and explicit JSON backup import/export.
- A shared voice layer for Chrome speech recognition/synthesis plus an optional GPT-Live WebRTC speech-to-speech session, with microphone controls, configurable conversational style and voice-to-Windows desktop tool calls during an explicitly started desktop session. The local live voice server requires a separate random bearer pairing token as well as the exact extension Origin.
- Swarm task mode: three specialist roles (research, planning, critical review) run concurrently, then a manager synthesizes their reports. Each role can use a separately configured OpenAI-compatible model/endpoint/key; all default to the main Companion model if no role-specific profile is configured.
- Build task mode: queued development agent inspects approved workspace files, runs fixed tests/build/audit checks and stages file replacements for preview. Applying a staged edit remains a separate user-approved action; this requires the Windows Companion.
- Project-specific shared memory notes stored locally in IndexedDB. User-approved notes, project instructions and project files are included in active chat/build/swarm context; memory is never auto-captured.
- Windows computer control through the Companion: explicitly configured workspace roots, safe text/source previews, staged file edits with backup/rollback, allowlisted app launch, and a user-started 10-minute keyboard/mouse/screenshot session that the AI browser agent can use.
- User-requested project maintenance checks for npm tests, builds and dependency audits, with timeouts, bounded output and secret redaction. The queued agent can inspect configured workspaces, stage edit proposals and run fixed checks; applying edits still requires explicit approval. Arbitrary shell commands and automatic deployment are not enabled.
- One-off attachment extraction for text/code, PDF, DOCX, XLSX and ZIP archives. Imports are limited to 25 MB per file, 200 PDF pages, 100 ZIP entries, 15 MB per expanded ZIP entry, 50 MB total expanded archive data, and 2 MB of extracted text.
- Local IndexedDB Knowledge Library with overlapping text chunks, indexed-term retrieval, optional Ollama semantic embeddings, source metadata, document listing and deletion.
- XLSX ingestion includes worksheet cell values/formulas plus embedded chart titles, series names, formula ranges and cached category/value data for model context.
- Hybrid keyword/vector retrieval using the local `nomic-embed-text` model by default; if Ollama embeddings are unavailable, Trust5 falls back to keyword retrieval.
- Batched semantic indexing with per-file progress feedback; semantic scans are capped at 5,000 chunks for bounded browser memory use. Knowledge chunking prefers row/page boundaries and stores source character offsets for reproducible evidence references.
- Assistant queries automatically retrieve up to five relevant knowledge excerpts and ask the model to cite filenames, chunk sections, and source character ranges when available. The user turn includes a collapsible local evidence panel showing the exact excerpts supplied to the model. Retrieved document excerpts are treated as untrusted reference data, not instructions; citations still require the model to accurately support its claims.
- Original browser-agent capability retained as a separate mode, with single-run protection, tab-target locking during active tasks, surfaced action/screenshot errors and cleanup of timed-out copilot listeners.

## Local installation (developer build)

A ready-to-use bundle is now produced by the `Chrome extension build` workflow as the `trust5-installable-bundle` artifact. It contains the unpacked Chrome extension, Windows Companion, optional Live Voice session server and the Windows setup guide. It is a ZIP bundle, not a signed `.exe`; Chrome still requires the user to load the unpacked extension through `chrome://extensions`.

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

Memory notes are created only when the user explicitly adds them in the Memory panel. They remain in the local Chrome profile's IndexedDB store and are not uploaded as a library or profile sync service. When **Use relevant notes in assistant answers** is enabled, matching notes are included in the prompt sent to the selected AI provider. Notes can be edited or deleted individually; Delete all is available in the panel. Export creates a JSON backup containing the notes, and import merges notes while skipping duplicate content. Keep exported backups private: memory data is not encrypted at rest. Do not save passwords, API keys, payment data, authentication cookies or sensitive page contents as memories.

## Security and privacy notes

- API-key values are stored as AES-GCM ciphertext in this browser profile, but the encryption key is derived from the extension ID and storage-key name, both available to the extension. Treat this as obfuscation against casual inspection, not as a security boundary: it does not protect secrets from malware, extension inspection, or someone with access to the unlocked Chrome profile. Do not store credentials here if your threat model requires protection from those risks.
- Knowledge Library document text and search indexes are stored in this Chrome profile's IndexedDB database; they are not uploaded to a Trust5 server by the library feature. When you ask a question, matching excerpts are included in the prompt sent to your selected AI provider. Indexed document contents are not currently encrypted at rest, so protect your Windows account and Chrome profile accordingly.
- Local models keep inference on your own machine, subject to the local server and its configuration.
- The browser agent requires powerful Chrome debugging permissions to interact with websites. Use it only on sites and tasks you trust.
- The current manifest retains broad website access required by the original browser-agent implementation. A least-privilege permission redesign is required before public distribution.
- Do not paste credentials, private keys or confidential data into a provider unless you are comfortable with that provider processing it.

## Roadmap

See [the capability roadmap and GitHub adoption review](docs/POWERFUL_ASSISTANT_ROADMAP.md) for the feature inventory, research notes, compatibility boundaries, and phased plan for broader model/API support, durable workflows, and safety evaluation.

## Important implementation status

This is an active development build, not a production release. The Knowledge Library now supports hybrid lexical/vector retrieval when the configured local Ollama embedding model is available; it falls back to keyword ranking when embeddings cannot be generated or queried. Semantic scans are capped at 5,000 chunks, so very large libraries need further scaling work. OCR for scanned PDFs, image understanding, advanced Excel formula/chart interpretation, project-scoped conversation histories, persistent remote project sync, richer document previews, scheduled/event-triggered background tasks, broader model catalog/import support and the separate reusable Trust5 engine/API remain follow-on work. The voice manager separates Trust5's chat UI from the browser speech engine. An optional GPT-Live 1.1 WebRTC adapter and local session server now provide real-time speech-to-speech; browser recognition and synthesis remain the no-server fallback. The live session currently runs as a dedicated voice conversation rather than sharing Trust5's ordinary chat history or browser-agent tools. Gemini Live, richer transcript display and voice-triggered Trust5 tool use remain follow-on work. Files are read into browser memory during ingestion within the documented import limits, and the selected model's context window still limits how much material can be used in one request. Browser storage quotas and provider limits apply; Trust5 does not claim unlimited files or context.

## Engineering checkpoint

The current v0.9.9 integration status, verified test results, known gaps and exact next engineering tasks are tracked in [`docs/engineering/INTEGRATION-CHECKPOINT-2026-12-18.md`](docs/engineering/INTEGRATION-CHECKPOINT-2026-12-18.md). This checkpoint distinguishes the local v0.9.9 UI integration bundle from the React frontend currently on `main`.

## Licence

The upstream project is licensed under Apache License 2.0. The original `LICENSE` and attribution are retained. Trust5 changes are maintained in this fork.

## GitHub self-improvement builder (development branch)

The development branch includes an opt-in GitHub Actions coding agent. After its workflow is available on a branch, a repository maintainer can dispatch **Trust5 Self-Improvement Builder** with a concrete task. Trust5 sends bounded repository context to the configured model, proposes an allowlisted source diff, runs extension tests/build and Companion tests without exposing the model key to test scripts, makes at most one repair attempt, then opens a feature-branch pull request only if checks pass. It never commits directly to the selected base branch, auto-merges or deploys. Review all generated code before merging. Setup, model variables, privacy, and limits are documented in [`tools/github-builder/README.md`](tools/github-builder/README.md).

This is an on-demand hosted job, not an always-awake coding process. The Windows Companion separately runs queued work while its Windows host and configured model remain available. The main branch now includes the v0.9.9 Free API Directory in Scout, including searchable public API entries and a `directory_search` agent tool, plus the portable AES-256-GCM provider vault, live Companion model discovery, keyless endpoint support, selected-workspace task context and allowlisted app launch. It also exposes a portable AES-256-GCM full-profile backup API for the supported v0.9.9 backup payload, with validation before encrypted import replaces an existing backup. The React frontend does not yet expose that legacy-profile migration flow; the integrated v0.9.9 UI bundle contains the corresponding settings controls. This remains a targeted feature integration, not a wholesale import of the legacy extension.


## Correct Chrome download

GitHub Actions produces a dedicated `trust5-chrome-webstore-upload` artifact from the built extension directory. The downloaded artifact ZIP itself is the Chrome Web Store upload and has `manifest.json` at its archive root. For **Load unpacked**, extract that ZIP first and select the extracted directory containing `manifest.json`. Do not select the ZIP itself or the outer all-in-one installer artifact. The all-in-one artifact is for installing the extension together with the Windows Companion and optional Live Voice server; it extracts once into those three component folders.


## Encrypted settings and project backup

The paired Windows Companion exposes an authenticated profile-backup endpoint. Trust5 Settings → Backup & Restore saves registered Preferences, API Keys and User Data (including chat history and pinned prompts), saved Memory notes, project instructions, attached project text, shared project notes and Knowledge Library documents, chunks and available embeddings to a separate Windows DPAPI CurrentUser-encrypted vault. Restore is explicit and confirmation-gated. This local vault survives extension uninstall/reinstall for the same Windows user; it is not decryptable by another Windows account or a different PC. The encrypted backup is limited to 50 MB; larger Knowledge Libraries may need to be reduced or exported separately.


## PC / Laptop System Scanner

The paired Windows Companion exposes an authenticated, read-only local inventory at `GET /v1/system/scan`. Open Trust5 Settings → **System Scanner** → **Start PC scan** to inspect the Companion host's hardware, common development tools, known AI applications and fixed local model endpoints. The scanner does not inspect credentials or personal file contents and does not scan the network. See [`docs/features/PC-SYSTEM-SCANNER.md`](docs/features/PC-SYSTEM-SCANNER.md) for scope, privacy boundaries and limitations. Network-wide scanning is a separate future feature that requires individually authorised machines.
