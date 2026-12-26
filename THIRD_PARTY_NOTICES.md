# Third-party notices

Trust5 is built on the open-source OpenSidekick project (MIT licence),
rebranded for Trust5 with its own logo and colour scheme. Upstream source:
https://github.com/esterhuizen/opensidekick

No code from the repositories reviewed during the December 2026 integration
work has been copied or adapted into Trust5, with one exception: the small
MemTensor/MemOS memory-ranking helpers listed under "Reused third-party code
(23 December 2026)" below. Other repositories were reviewed through licence
files, metadata, README files, source layout and selected source files. Where
ideas were adopted, they were reimplemented from scratch in Trust5's own code.
Ideas and public product concepts are not copyrightable; source code is.

No upstream project's name, logo or brand is used as Trust5's brand. Permissive
licences allow code reuse with notices; they do not grant trademark rights.

If code from any other repository is later reused or adapted, this file will
be updated first with the repository, original author, source path, commit,
licence and the exact Trust5 destination, and the required copyright and
licence text will be kept.

## All 27 mission repositories checked (23 December 2026)

Each licence below was read from a licence file at the head commit shown in
`docs/INTEGRATION_RESEARCH.md`.

| Repository | Licence found | Code copied? |
| --- | --- | --- |
| `openclaw/openclaw` | MIT | No |
| `NousResearch/hermes-agent` | MIT (licence file read) | No |
| `HKUDS/nanobot` | MIT | No |
| `zhayujie/CowAgent` | MIT | No |
| `zeroclaw-labs/zeroclaw` | Apache-2.0 + MIT (dual) | No |
| `Anil-matcha/suparagent` | Apache-2.0 | No |
| `zeenie-ai/OpenCompany` | MIT | No |
| `paperclipai/paperclip` | MIT | No |
| `bytedance/deer-flow` | MIT | No |
| `All-Hands-AI/OpenHands` | MIT | No |
| `crewAIInc/crewAI` | MIT | No |
| `microsoft/autogen` | CC-BY-4.0 docs; MIT `LICENSE-CODE` | No |
| `langchain-ai/langgraph` | MIT | No |
| `EverMind-AI/Raven` | Apache-2.0 | No |
| `browser-use/browser-use` | MIT | No |
| `nanobrowser/nanobrowser` | Apache-2.0 | No |
| `n8n-io/n8n` | Sustainable Use License 1.0 (not open source) | No; rejected for code reuse |
| `rohitg00/agentmemory` | Apache-2.0 | No |
| `MemTensor/MemOS` | Apache-2.0 (local plugin also says MIT) | Yes — RRF and recency helpers adapted (see below) |
| `EKKOLearnAI/ekko-studio` | Business Source License 1.1 | No; rejected for code reuse |
| `andrewyng/openworker` | MIT | No; ideas only |
| `alibaba/qz-browser-agent` | Apache-2.0 | No |
| `AliSharjeell/OpenBUA` | No licence file | No; all rights reserved |
| `uiuing/browser-agent` | MIT | No |
| `abundantbeing/hermes-browser-extension` | MIT | No |
| `leaf76/hermes-chrome` | MIT | No |
| `CorsenAI/hermes-connector` | MIT | No |

## Reused third-party code (23 December 2026)

### MemTensor/MemOS — memory ranking helpers

- Project: MemOS — https://github.com/MemTensor/MemOS
- Author: MemTensor/MemOS contributors
- Licence: Apache-2.0 (repository root `LICENSE`; the local plugin
  `package.json` also says MIT). Upstream licence text is kept in
  `licenses/MemOS-LICENSE.txt`. No root `NOTICE` file was found.
- Source commit: `6c63b6eb8c0345c3075d00014899736b527d9073`
- Original paths:
  - `apps/memos-local-openclaw/src/recall/rrf.ts`
  - `apps/memos-local-openclaw/src/recall/recency.ts`
- Trust5 destination: `src/common/memory-fusion.js`, used by
  `src/common/memory.js`
- Changes made: converted TypeScript types/interfaces to plain ESM JavaScript;
  added safe defaults for missing ids, bad parameters and missing timestamps;
  renamed the exported functions and updated comments for Trust5. The RRF
  formula, decay formula, half-life and 0.3 floor are kept.
- Tests: `tests/memory-fusion.test.js`, `tests/memory.test.js`.
- Known limitations: these are ranking helpers only. Embeddings, vector
  storage, MMR and the rest of MemOS are not included. The source is
  Apache-2.0 and the local plugin says MIT; both notices are recorded here to
  be safe.

### saadkamal/opensky — desktop control (v0.81.0)

- Project: Opensky — https://github.com/saadkamal/opensky
- Author: Saad Kamal and Opensky contributors; Copyright (c) 2026 Saad Kamal
  and Opensky contributors
- Licence: MIT. Full text is kept in `licenses/Opensky-LICENSE.txt` and
  `service/desktop/LICENSE-OPENSKY.txt`.
- Source: `main` cloned 26 December 2026 (package version 0.9.17); files
  read: `app/commands.js`, `app/controls/windows.js`,
  `app/controls/windows-helper.cs`, `app/native.js`,
  `app/headless/capture.js`.
- Trust5 destinations: `service/desktop/opensky.mjs` (built-in command
  parser, action checks, notes and window formatting),
  `service/desktop/driver.mjs` (OS calls), `src/common/desktop.js`,
  `src/background/desktop-tools.js`.
- Changes: Opensky is an Electron app with a native add-on (koffi). None of
  that is included in Trust5. The desktop-control idea was re-implemented
  for Trust5's local helper: a small built-in command set, strict action
  checks before any OS call, and each system's own tools (Windows
  PowerShell with Windows Forms and user32; Linux xdotool, wmctrl and
  scrot; macOS screencapture, osascript and cliclick). Typed text is never
  put in a note or log line. Trust5 added eight `desktop_*` agent tools on
  its active model (including local and abliterated vision models), an
  approval card for each acting call, a `/pc` fast command in the side
  panel and a Settings card.
- Tests: `tests/desktop.test.js`; Linux E2E checks in
  `scripts/e2e-linux.mjs`.
- Known limits: at build time the driver was tested with fake OS runners
  only. Real screen capture and input were not run on Windows here.

### Earlier reused code (v0.19.0): Free-LLM

- Project: Free-LLM — https://github.com/nejib1/Free-LLM
- Author: Free-LLM contributors; Copyright (c) 2026 Free-LLM
- Licence: MIT (full text in `tools/free-llm-router/LICENSE`)
- Source commit: `0354f1d` (20 December 2026); original path: `router/`
- Trust5 destination: `tools/free-llm-router/`
- Changes: copied, then added `NOTICE.md` and a Trust5-branded dashboard
  (name, icon, colours, links, removal of upstream GitHub and update links)
  with a matching icon route in `src/server.js`. Routing engine, API, config
  and provider logic are unchanged. The MIT licence text is kept in
  `tools/free-llm-router/LICENSE`. Full list: `tools/free-llm-router/NOTICE.md`.
- Tests: 105 Node tests run from `tools/free-llm-router` passed on Linux
  before the Trust5 dashboard change. The dashboard change was checked in
  Chromium on Linux (panel loads, brand shown, no page errors).

#### Free-LLM provider catalogue data

- Licence: MIT; source commit `0354f1d`; original file `data/providers.json`
- Trust5 destination: generated `src/common/free-llm-sources.js` via
  `tools/build-free-llm-catalog.mjs`
- Changes: transformed to Trust5 catalogue shape (slim fields, only
  OpenAI-compatible providers with chat models, full-text notes shortened).
  No API keys or private data included.

## External desktop and browser-agent review (20 December 2026)

Source, licence files and manifests were read in `/tmp` clones only. No code
or assets were copied into Trust5. Full notes and commits are in
`docs/EXTERNAL_PROJECT_AUDIT.md`.

| Repository | Licence found | Commit | Decision |
| --- | --- | --- | --- |
| `openinterpreter/openinterpreter` | Apache-2.0 | `60fe0c1` | Idea only; old Python line was AGPL-3.0 |
| `OthersideAI/self-operating-computer` | MIT | `eb8165a` | Idea only |
| `simular-ai/Agent-S` | Apache-2.0 | `20a80fc` | Idea only |
| `bytedance/UI-TARS-desktop` | Apache-2.0 | `3ac2cb8` | Idea only for now |
| `saadkamal/opensky` | MIT | `0d42ee6` | Reuse allowed with attribution; very new, re-check before use |
| `parsaghaffari/browserbee` | Apache-2.0 | `9777766` | Reuse allowed with attribution; not maintained since Oct 2025 |
| `io-software-ai/browser-agent` | MIT | `b459d32` | Reuse allowed with attribution; hosted cloud is separate |
| `hooosberg/AgentLimb` | MIT (`main` only) | `e0d4fe4` | Reuse allowed with attribution; avoid old archive branch |
| `MatiasV3B/Autono` | MIT | `00820dd` | Reuse allowed with attribution; wrapped whisper folder is MIT too |
| `vortezwohl/Autono` | GPL-3.0 | `ebc66d3` | Reject code reuse |
| `hvbhanot/OI-Browser-Agent` | No licence file | `cc4d567` | Reject code reuse |
| `nanobrowser/nanobrowser` | Apache-2.0 | `09ffdf4` | Reuse allowed with attribution |
| `browser-use/browser-use` | MIT | `68dd14f` | Idea only; hosted cloud is separate |

No code from these projects is included at this time. A file-level licence
check and an entry here are required before any specific file is reused.

## Reused third-party code (v0.19.0) — Free-LLM Router (Trust5-branded dashboard)

See the Free-LLM entry above. The full isolated copy of the router stays in
`tools/free-llm-router/` with its own `LICENSE` and `NOTICE.md`.

### FreeLLMAPI (idea only, no code copied)

- Project: https://github.com/tashfeenahmed/freellmapi
- Author: Tashfeen Ahmed; Licence: MIT; commit reviewed: `54e5e4e` (20 December 2026)
- Files read: `server/src/services/scoring.ts`, `routing-decision.ts`
- Use: public routing-score idea (reliability, speed, cooldown guardrail).
  Trust5 wrote its own implementation in `src/common/free-router-policy.js`.
  No FreeLLMAPI source code is included. Users may optionally install
  FreeLLMAPI separately; Trust5 only links to it.

### Charmbracelet Crush (reviewed, rejected for code reuse)

- Project: https://github.com/charmbracelet/crush
- Licence: FSL-1.1-MIT (Functional Source License, not plain MIT); commit
  reviewed: `6b6bdf8`
- Decision: no code copied. The licence restricts competing commercial use, so
  Crush code is not suitable to put into Trust5. Ideas only.

## Module reuse review (v0.22.0)

`docs/MODULE_REUSE_REVIEW.md` checked the licence files of the closest
candidates at their current heads on 20 December 2026:

| Repository | Licence found | Head checked | Code copied? |
| --- | --- | --- | --- |
| `saadkamal/opensky` | MIT | `be0f2b5` | No; ideas only (approval overlay, input guard, explicit consent) |
| `io-software-ai/browser-agent` | MIT | `b459d32` | No; ideas only (page element handling, file input) |
| `nanobrowser/nanobrowser` | Apache-2.0 | `09ffdf4` | No; ideas only (guard rules) |

No third-party module was copied in v0.22.0. The new modules
`src/common/standing-rules.js`, `mcp-consent.js`, `secret-redaction.js`,
`provider-discovery.js`, `session-search.js`, `specialists.js`,
`child-tasks.js`, `workflow-edit.js` and `skills.js` are original Trust5 code.
The Crush-inspired ideas (provider auto-discovery, session history search and
fold, secret redaction) were written from scratch; no FSL code was copied
(`docs/CRUSH_INSPIRED.md`).

## Same-project code ported within Trust5

`tools/trust5-companion/` was copied from the Trust5 `main` line
(`trust5-platform-build/tools/trust5-companion`, commits `94fda53` and
`ae473f7`). It is the same project and the same MIT licence, not third-party
code. Its own README and SECURITY-REVIEW.md are kept in the folder. The Trust5
Cloud code in `service/cloud-*.mjs` is original code written for this branch,
with no third-party source copied.

In v0.22.0 the Companion folder gained original files `desktopExecutor.js`,
`desktopDriverWindows.js` and `devicePairing.js` (same project, MIT).

### Root MIT modules adapted into `extensions/chrome/` (v0.22.0)

These files are the same Trust5 project, not third-party code. The root
modules are MIT; the React extension tree is Apache-2.0. The React copies keep
an adaptation header comment that names the root source file.

| Root source (MIT) | React extension file (Apache-2.0) |
| --- | --- |
| `src/common/routines.js` | `extensions/chrome/src/services/work/routines.cjs` (with `reminderScheduler.cjs`) |
| `src/common/approvals.js` | `extensions/chrome/src/services/work/approvalsInbox.cjs` |
| `src/common/free-providers.js` | `extensions/chrome/src/services/ai/freeMode.cjs` |
| `src/common/provider-health.js` | `extensions/chrome/src/services/ai/providerHealth.cjs` |
| `src/common/agent-profiles.js` | `extensions/chrome/src/services/ai/agentProfiles.cjs` |

No third-party code was added to `extensions/chrome/`.

## api-anything (added v0.83.0)

`api-anything` version 0.12.0 by goodnight000 is used as an installed npm
dependency inside the Trust5 Companion (`tools/trust5-companion`), not copied
into Trust5's own source tree. Source: https://github.com/goodnight000/api-anything.
Licence: MIT. Licence text: `licenses/api-anything-LICENSE.txt`. Trust5 calls
it read-only through `tools/trust5-companion/src/webData.cjs` (callOnly, tier 1,
no writes). The CLI helper in `tools/api-anything/` is original Trust5 code.

## Existing Dependency Licences

Existing project dependencies keep their own licences as declared in
`package.json` and lockfiles. This file covers only third-party source reuse
into Trust5's own source tree.
