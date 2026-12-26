# External project audit: desktop and browser agents

Date of review: 20 December 2026.

Purpose: check the real licence and source of external desktop and browser
agent projects before Trust5 reuses any code or idea. Trust5 is an MIT Chrome
extension and has a planned paid cloud tier.

Method:

- Cloned each repository with `git clone --depth 1` into `/tmp` only.
- Read `LICENSE`, `README`, package manifests, directory layout and key source
  folders at the commit shown.
- Did not copy any external source into the Trust5 workspace.
- Did not build or run their test suites.
- Did not audit every file, dependency or transitive licence. Do a file-level
  check before copying a specific file.

## Licence rules used

- **MIT, Apache-2.0, BSD, ISC**: code reuse is allowed, with attribution.
  Apache-2.0 needs the licence text, any `NOTICE` file, and a note on changed
  files.
- **GPL, AGPL, LGPL, BSL, FSL, SSPL**: do not reuse code in Trust5. Use ideas
  only, written fresh.
- **No licence file**: all rights reserved. Do not reuse code. Ideas only.
- **Idea only**: read the source and write independent Trust5 code. Do not copy
  expressions, prompts, comments or assets.

## Summary

| Project | Exact repo | Licence | Commit reviewed | Recommendation |
| --- | --- | --- | --- | --- |
| Open Interpreter | `openinterpreter/openinterpreter` | Apache-2.0 | `60fe0c1` | Idea only |
| Self-Operating Computer | `OthersideAI/self-operating-computer` | MIT | `eb8165a` | Idea only |
| Agent S | `simular-ai/Agent-S` | Apache-2.0 | `20a80fc` | Idea only |
| UI-TARS Desktop | `bytedance/UI-TARS-desktop` | Apache-2.0 | `3ac2cb8` | Idea only (reuse allowed with attribution) |
| Opensky | `saadkamal/opensky` | MIT | `0d42ee6` | Reuse code with attribution |
| BrowserBee | `parsaghaffari/browserbee` | Apache-2.0 | `9777766` | Reuse code with attribution |
| IO Software Browser Agent | `io-software-ai/browser-agent` | MIT | `b459d32` | Reuse code with attribution |
| AgentLimb | `hooosberg/AgentLimb` | MIT | `e0d4fe4` | Reuse code with attribution |
| Autono (browser agent) | `MatiasV3B/Autono` | MIT | `00820dd` | Reuse code with attribution |
| Autono (Python framework) | `vortezwohl/Autono` | GPL-3.0 | `ebc66d3` | Reject code reuse; idea only |
| OI Browser Agent | `hvbhanot/OI-Browser-Agent` | No licence file | `cc4d567` | Reject code reuse; idea only |
| Nanobrowser | `nanobrowser/nanobrowser` | Apache-2.0 | `09ffdf4` | Reuse code with attribution |
| Browser Use | `browser-use/browser-use` | MIT | `68dd14f` | Idea only (reuse allowed with attribution) |

## Desktop projects

### Open Interpreter

- Repo: `https://github.com/openinterpreter/openinterpreter`. The old
  `OpenInterpreter/open-interpreter` URL now leads here.
- Licence: Apache-2.0. Root `LICENSE` starts with Apache License 2.0. Root
  `NOTICE` names OpenAI Codex and Ratatui (MIT). Other licence files exist for
  bundled parts (for example `third_party/wezterm`, `third_party/voice`,
  `.github/licenses/llama-server`).
- Commit: `60fe0c1209337e5b38000907ee2ea8139923c303` (14 December 2026).
- Source: a Rust coding agent largely built on a Codex CLI fork. `codex-rs/`
  is about 140 MB. It runs commands in a terminal and uses skills for computer
  use (external `agent-browser` or `trycua`), not an in-extension browser
  agent.
- Licence history note: the old Python `open-interpreter` project was
  AGPL-3.0. The current code is a new Apache-2.0 line. Check the commit and
  NOTICE before using any part.
- Recommendation: **idea only**. The Rust CLI stack is far from the Trust5
  extension. Its sandbox and approval ideas are useful reading, but there is
  no small, relevant module to copy.

### Self-Operating Computer

- Repo: `https://github.com/OthersideAI/self-operating-computer`.
- Licence: MIT (Copyright 2023 OthersideAI).
- Commit: `eb8165a2efb1b34d66a28ecebf8ca97ae67cbb79` (19 October 2026).
- Source: small Python project (about 18 source files). `operate/operate.py`
  and `operate/main.py` run the loop. `operate/models/prompts.py` and
  `apis.py` call vision models. `operate/utils/` has screenshot, OCR, label
  and operating-system helpers.
- Recommendation: **idea only**. It is Python desktop code, not browser or
  Windows Companion code. MIT permits reuse with attribution if Trust5 later
  needs a specific helper.

### Agent S

- Repo: `https://github.com/simular-ai/Agent-S`.
- Licence: Apache-2.0. Root `LICENSE` and `agent_s4/LICENSE` are both
  Apache-2.0.
- Commit: `20a80fc5f3988750668ab8689e30086eef879a7e` (17 December 2026).
- Source: Python computer-use agents. `gui_agents/s2` and `s3` hold agents,
  grounding, memory and engines. `agent_s4` holds an orchestrator, benchmark
  harness, state store and VM/scratch-sandbox code. Project ships macOS and
  Windows installers.
- Recommendation: **idea only**. Python plus VM/sandbox design does not fit
  the extension. Ideas worth noting: worker/grounding split, procedural
  memory, sandbox preflight checks.

### UI-TARS Desktop

- Repo: `https://github.com/bytedance/UI-TARS-desktop`.
- Licence: Apache-2.0 (root `LICENSE`; README states Apache License 2.0). One
  sub-package, `multimodal/tarko/llm-client`, has its own `LICENSE` file. Check
  sub-package licences before reuse.
- Commit: `3ac2cb8d946d78d5ff92ad17b318eaafa18c178c` (9 October 2026).
- Source: large Electron + React + TypeScript monorepo. `apps/ui-tars` is the
  desktop app (main, preload, renderer, IPC routes, updater). `packages/ui-tars`
  has `action-parser`, `operators`, `sdk`, `cli`, `shared` and `visualizer`.
  It supports local, remote and browser operators, plus MCP tools.
- Recommendation: **idea only** for now. The licence allows reuse with
  attribution, but the monorepo is large and Electron-based. `action-parser`
  and operator interfaces are good design references. Do not use their brand,
  icons or names without permission.

### Opensky

- Repo: `https://github.com/saadkamal/opensky`.
- Licence: MIT (Copyright 2026 Saad Kamal and Opensky contributors).
- Commit: `0d42ee6d0b41cad54bbfb1a7a4355b182ec35b6d` (20 December 2026,
  version 0.9.7).
- Source: Electron/Node JavaScript desktop agent. `app/` has about 60 files:
  `main.js`, `native.js`, `pointer.js`, `screen-sample.js`, `windows-apps.js`,
  `workflows.js`, `permissions.js`, `updates.js`, provider files, voice/whisper
  and overlay/bar UI. `bin/opensky-cli.js` gives a CLI. It has an approval gate,
  live screen sharing with a clear stop, local Ollama/Whisper support and
  signed updates. There are 83 test files under `test/`.
- Recommendation: **reuse code with attribution** (selected modules only).
  Best fit for the Trust5 Companion desktop executor: Windows app launch,
  screen capture consent, action approval and update verification. Caution:
  the project is only days old and moves fast. Audit security and tests at the
  exact commit before reuse. Keep the MIT notice.

## Browser-agent projects

### BrowserBee

- Repo: `https://github.com/parsaghaffari/browserbee`.
- Licence: Apache-2.0. Root `LICENSE` only; no root `NOTICE` file found.
- Commit: `97777660b99d63f1cdf89c69affafc86d6214df9` (22 October 2025).
- Source: TypeScript/React Chrome extension, about 117 source files.
  `src/agent/` has `AgentCore`, `ExecutionEngine`, `ToolManager`,
  `approvalManager`, `MemoryManager`, `PageContextManager`, `PromptManager`
  and `TokenManager`. `src/agent/tools/` covers navigation, mouse, keyboard,
  observation and tab context. Providers include Anthropic, OpenAI, Gemini,
  Ollama and OpenAI-compatible. Uses `playwright-crx` in the background.
- Maintenance: the author says work stopped on 22 October 2025. Treat it as a
  reference, not a live upstream.
- Recommendation: **reuse code with attribution** (selected modules only).
  Good ideas and code references: approval manager, local memory of tool
  sequences, token/cost tracking. Keep Apache-2.0 `LICENSE` and mark changed
  files. Review `playwright-crx` and the extension permissions first.

### IO Software Browser Agent

- Repo: `https://github.com/io-software-ai/browser-agent`.
- Licence: MIT (Copyright 2026 Eason). The README says the optional hosted
  "Browser Agent Cloud" is operated separately and is not in this repository.
- Commit: `b459d32289ca8d105d655d232651053be0e42e8a` (8 November 2026).
- Source: TypeScript/React Chrome side-panel agent, about 48 source files.
  `src/` has `agent.ts`, `tools.ts`, `skills.ts`, `memory.ts`, `pdf.ts`,
  `backend.ts`, `providers.ts`, `history.ts`, `selection.ts` and
  `sidepanel.tsx`. `extension/` holds the built extension and locales. Works
  with a hosted backend, or BYOK for Anthropic, OpenAI, Gemini, OpenRouter and
  any OpenAI-compatible endpoint (including local servers). Manifest uses
  `sidePanel`, `storage`, `scripting`, `tabs`, `webRequest`, `identity` and
  `<all_urls>`.
- Recommendation: **reuse code with attribution** (selected modules only).
  Closest architecture to Trust5: side panel, BYOK, local endpoints, page
  reading and PDF handling. Do not copy cloud branding or assume its backend
  is open.

### AgentLimb

- Repo: `https://github.com/hooosberg/AgentLimb`.
- Licence: MIT at the reviewed `main` commit (Copyright 2025-2026 hooosberg).
  `LICENSE`, README and package.json all say MIT. Note: the older
  `archive/cowork-local` branch is not verified here and may carry older
  terms. Use `main` only.
- Commit: `e0d4fe46b4e3af51f74f6334c8594db4c74b0a59` (18 December 2026,
  version 0.9.6).
- Source: plain JavaScript Chrome MV3 extension plus a local MCP bridge with
  no runtime dependencies. `kernel/control/background/` has `debugger.js`,
  `router.js`, `tab-marker.js`, `bridge-client.js` and the service worker.
  `kernel/control/content/a11y-tree.js` builds the accessibility tree.
  `kernel/control/host/tools.js` defines browser tools. `host/` has
  `mcp-server.mjs`, `bridge-server.mjs` and `install.mjs`. About 18 test files.
  Manifest uses `debugger`, `identity`, `clipboardWrite`, `<all_urls>` and
  more.
- Recommendation: **reuse code with attribution** (selected modules only).
  Useful references: local MCP bridge, accessibility tree refs, batch actions,
  state-delta checks. Do not copy the "copy prompt = trust" pairing model:
  Trust5 needs explicit pairing codes and approval. Treat `debugger` access as
  high risk. Keep the MIT notice.

### Autono (browser agent)

- Repo: `https://github.com/MatiasV3B/Autono`. This is the Chrome browser
  agent. Do not confuse it with `vortezwohl/Autono` (see below).
- Licence: MIT (Copyright 2024-2026 Autono Contributors). Vendored
  `Autono/vendor/whisper/` is MIT (Copyright 2025-2026 Timur Kh) with its own
  `LICENSE` and `NOTICE.md`; keep both if that folder is used.
- Commit: `00820dda849628c431f94bc1473b60e2d797902b` (17 October 2026).
- Source: plain JavaScript Chrome MV3 extension, about 49 source files.
  `Autono/background.js`, `content/`, `side-panel/`, `lib/`, `options/` and
  `components/`. Side-panel chat and task modes, DOM extraction
  (`domExtractor.js`, `buildDomTree.js`), local "Antigravity Bridge" and
  remote control. Settings have ask-first, auto-approve and no-permission
  modes; it says it never types into password, card or one-time-code fields.
- Recommendation: **reuse code with attribution** (selected modules only).
  Useful: DOM extraction, secret-field guard idea, approval prompts. Do not
  copy auto-approve or "without permissions" modes: they conflict with Trust5's
  approval-first design. Keep the MIT notices.

### Autono (Python framework)

- Repo: `https://github.com/vortezwohl/Autono`.
- Licence: GPL-3.0.
- Commit: `ebc66d3d9cd5c2a802af8b531af67a1b70c56a63` (23 June 2026).
- Source: Python ReAct agent framework with MCP support. It is not a Chrome
  extension or browser agent despite the similar name.
- Recommendation: **reject code reuse**. Use ideas only if useful. GPL-3.0
  code is not compatible with Trust5's MIT plus paid cloud plan.

### OI Browser Agent

- Repo: `https://github.com/hvbhanot/OI-Browser-Agent`.
- Licence: **none**. No `LICENSE`, `NOTICE` or `COPYING` file. GitHub API
  returns `license: null`.
- Commit: `cc4d56752d489b3516bf4c39b77c56927ec8b084` (24 June 2026).
- Source: plain JavaScript Chrome extension for Open WebUI. Files:
  `background.js`, `content-agent.js`, `content-bridge.js`, `content-main.js`,
  `sidepanel.js`, `options.js`, HTML and icons. Vision-based one-action loop
  with screenshots. It is a small personal project with no repository
  description or licence.
- Recommendation: **reject code reuse**. Without a licence, all rights are
  reserved. Idea only: screenshot plus one-action think/observe loop. If the
  author adds a licence later, review it again at the new commit.
- Related but different: `openinterpreter/interpreter-extension` is MIT, but
  that is Open Interpreter's extension, not this project.

### Nanobrowser

- Repo: `https://github.com/nanobrowser/nanobrowser`.
- Licence: Apache-2.0.
- Commit: `09ffdf47e53b1f2b35ccc815fbc83c56f266965f` (4 December 2026).
- Source: WXT + React + TypeScript Chrome extension, about 363 source files.
  `src/agent/` has `loop.ts`, `guards.ts`, `compaction.ts`, `context.ts`,
  `records.ts`, `restore.ts` and `tools.ts`. `src/browser-control/` uses
  `chrome.debugger` with Puppeteer for frames and tabs. `src/llm/` supports
  Anthropic, OpenAI, Gemini, Bedrock and local models. Site permissions can be
  Allow, Ask or Block. README says it sends anonymous daily usage counts
  without page data (see its `PRIVACY.md`).
- Recommendation: **reuse code with attribution** (selected modules only).
  Useful references: guard rules before send/delete/upload, context compaction,
  Allow/Ask/Block site permissions. Large codebase; take small parts and keep
  Apache-2.0 notices.

### Browser Use

- Repo: `https://github.com/browser-use/browser-use`.
- Licence: MIT (Copyright 2024 Gregor Zunic). `pyproject.toml` says MIT.
  `CLOUD.md` states that Browser Use Cloud is hosted and not open source.
- Commit: `68dd14f0b5203a086dac0f50acee6b3322e4bd7f` (16 December 2026).
- Source: Python library and CLI, version 1.0.12, about 77 source files.
  `browser_use/` has `agent`, `browser`, `tools.py`, `repl`, `skills`, `mcp`,
  `remote_upload.py`, `harness_cloud.py` and telemetry. Runs on a Python REPL
  with a browser harness / Chrome DevTools Protocol. Needs Python 3.11+.
- Recommendation: **idea only** for the Chrome extension. MIT permits reuse
  with attribution for Python Companion work, but its separate browser harness
  and cloud defaults do not fit Trust5's extension model. Do not use the
  Browser Use name or logo.

## Open follow-ups

- Deep file-level licence check before any copy: headers, vendored folders,
  npm dependencies, fonts, icons and model weights.
- Read the exact files to reuse and add entries to `THIRD_PARTY_NOTICES.md`
  and `docs/SOURCE_CODE_EXTRACTION_MATRIX.md`.
- Re-check Opensky at the commit used, because it changes quickly.
- Decide if `openinterpreter/interpreter-extension` (MIT) should be audited
  separately as a browser extension.
- The scratch clones are in `/tmp/audit-repos` and are not part of the Trust5
  workspace.
