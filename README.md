# Trust5 AI Assistant

Trust5 is a Chrome side-panel assistant built from the OpenSidekick Apache-2.0 project. This repository is the independent Trust5 development fork; the upstream project and the live Trust5 website are not modified by work here.

## Current build

Current product version: **0.1.0**. The latest dependency cleanup removed unused vulnerable build tools; CI reports zero npm audit vulnerabilities and a successful webpack build.

- Trust5-branded Chrome extension and settings page.
- Provider router for local Ollama, OpenAI, Anthropic, Gemini and OpenAI-compatible chat-completions servers.
- Ollama model discovery through the local tags endpoint.
- Provider/model, endpoint, generation and system-prompt preferences.
- Ollama local model discovery and streamed model downloads.
- API keys stored in the extension's existing encrypted local-storage category.
- Separate ordinary assistant chat and browser-agent mode.
- Assistant conversations persisted separately by browser tab.
- Browser speech recognition for microphone input, optional continuous listening after explicit activation, and configurable spoken responses.
- Local extraction for text/code, PDF, DOCX, XLSX and ZIP archives containing supported documents.
- Original browser-agent capability retained as a separate mode.

## Local installation (developer build)

Requirements: Node.js 18 or newer and Google Chrome.

```powershell
cd extensions/chrome
npm ci
npm run build
```

The build now copies the manifest and icon assets into `dist`, making that folder a self-contained unpacked extension. Open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select `extensions/chrome/dist`. The GitHub Actions artifact contains the same ready-to-load folder.

To update after pulling changes, run the build again and press Reload on the extension card.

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

### OpenAI-compatible servers

Set the API root (normally ending in `/v1`), model name and optional key. Trust5 calls `/chat/completions`.

## Security and privacy notes

- Keys are stored in this browser profile using the existing extension storage encryption mechanism. This is local-at-rest obfuscation/encryption, not a server-side secrets vault or protection against malware or someone with access to the unlocked browser profile.
- Local models keep inference on your own machine, subject to the local server and its configuration.
- The browser agent requires powerful Chrome debugging permissions to interact with websites. Use it only on sites and tasks you trust.
- The current manifest retains broad website access required by the original browser-agent implementation. A least-privilege permission redesign is required before public distribution.
- Do not paste credentials, private keys or confidential data into a provider unless you are comfortable with that provider processing it.

## Important implementation status

This is an active development build, not a production release. Provider chat and the settings UI are the first implementation milestone. Tab-isolated persistent conversations, voice input/output and hands-free controls, document ingestion (PDF/DOCX/XLSX and large files), searchable project knowledge, robust streaming/cancellation, model catalog/download management, and the separate reusable Trust5 engine/API are follow-on work. Browser and provider context limits, local hardware capacity, file parsing constraints and API quotas still apply; Trust5 does not claim unlimited files or context.

## Licence

The upstream project is licensed under Apache License 2.0. The original `LICENSE` and attribution are retained. Trust5 changes are maintained in this fork.
