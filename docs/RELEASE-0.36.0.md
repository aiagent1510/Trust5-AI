# Trust5 0.36.0 — Codex-style desktop shell, desktop work, free keys and newest Node.js

Published: 22 December 2026
Channel: stable

## What changed in 0.36.0

- **Codex-style layout with Trust5 colours.** The desktop app now has a dark teal sidebar (Trust5 colours) with New chat, Chat, Library, Code Review, Plugins, Projects, Recents and the Trust5 tools. The chat panel has a centred thread and a bottom composer with Desktop work, model picker (default Qwen3.5 4B Q4_K_M), + button, voice button and Send.
- **"is it running • llama.cpp: ..."** shows at the bottom of the sidebar and in the chat header (yes / no / not installed). The status chips stay in the top bar.
- **Default model:** Qwen3.5 4B (Q4_K_M). This was the model chosen by the user in this chat.
- **Desktop work with full access in a chosen folder.** New **Projects** panel sets the workspace folder. Trust5 can list, read and write files and run commands inside that folder only; paths outside the folder are refused. Chat has a **Desktop work** switch: the model can call tools (`list_dir`, `read_file`, `write_file`, `run_command`) in a short loop, and tool calls/results show in the chat. A **Desktop work** panel gives direct file and command buttons.
- **Get free keys.** New panel lists Google AI Studio, Groq, OpenRouter, Mistral, Cerebras and Hugging Face with sign-up links, steps, base URL and a "Save key" form. Keys go to the existing encrypted credential store and are never shown again.
- **Newest Node.js.** The Windows installer now reads `nodejs.org/dist/index.json` and installs the newest Node.js LTS (22+) instead of a fixed version, with SHA-256 check. The desktop app checks the newest LTS in the background and in the Update centre / Desktop work panels. **Update Node.js** downloads the Windows x64/arm64 portable zip, checks `SHASUMS256.txt`, verifies SHA-256 and swaps `runtime/node` (old files kept in `runtime/node.previous`). The build script also picks the newest LTS for the bundled portable Node.
- **Self-update.** The desktop app runs a silent signed-update check on start (Update centre). Chrome extension updates stay with the Chrome Web Store.
- **Saved state.** Chats, projects, library and workspace folder are stored in `desktop-state.json` in the desktop data folder.

## Added files

- `platform/src/desktop-work.mjs` — work store, workspace tools, free key guide, Node.js newest-version lookup and portable Node updater, work-mode prompt.
- `platform/tests/desktop-work.test.mjs` — 7 tests (work store, tools incl. outside-folder refusal, key guide, Node lookup/version compare, tool-call parsing, Node updater refusals, server routes with encrypted key check).

## Changed files in 0.36.0

- `platform/desktop/index.html`, `platform/desktop/style.css`, `platform/desktop/app.js` — new shell and panels; existing E2E ids kept.
- `platform/src/server.mjs` — `/api/work/*`, `/api/keys/signup`, `/api/node/status|check|update`, `work: true` chat mode, `llama` and `node` and `work` fields in `/api/status`.
- `platform/installer/Trust5-Setup.ps1`, `platform/scripts/build-installer.mjs` — newest Node.js LTS lookup.
- `package.json`, `package-lock.json`, `manifest.json`, `platform/installer/Trust5-Setup.iss`, `platform/installer/Trust5-Setup.nsi` — version 0.36.0.
- `docs/RELEASE-0.36.0.md`, `README.md`, `docs/PLATFORM.md`, `docs/CHECKLIST.md`, `docs/DEVELOPMENT_BACKLOG.md`.

## Checks run

- Platform tests: 83 tests, 82 pass, 1 skipped (live opt-in), 0 fail.
- Root `npm test`: pass.
- Desktop E2E in real Chromium: 11 checks passed, 0 page errors.
- Screenshots of the new Chat and Get free keys panels reviewed.

## Build outputs

- Installer: `dist/release/Trust5-Setup-0.36.0.exe`, 42.00 MB (44,039,694 bytes), PE32, bundles portable Node 26.15.1 (newest LTS from nodejs.org at build time) and llama.cpp b13623 Windows CPU runtime. Unsigned in this local build. SHA-256 `efb8cd695c2ada686ca9eeddb40482e9529c49553987b6c535f08fd745160de1`.
- Website rebuilt in `dist/website/`. Signed manifest verified (7 releases).

## Not verified here

- Real Windows run of the installer, PowerShell, Node auto-update and llama.cpp.
- The work-mode model loop against a real local model that follows the JSON tool protocol (the tools, routes and parsing are unit-tested).
- Voice input (depends on browser Web Speech support).
