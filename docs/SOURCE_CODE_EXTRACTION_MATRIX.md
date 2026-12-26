# Source code extraction matrix

Last updated: 20 December 2026. A component is only marked **Integrated** when
the code exists in this repository and its tests pass. "Metadata only" means
only public repository metadata was seen, not source code.

## Trust5 branches

| Project | Branch / commit | Licence | Feature | Source files | Dependencies | Tests | Trust5 equivalent | Gap | Decision | Destination | Status | Limitations |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Trust5 (same repo) | main-line platform build at `ae473f7`/`94fda53` (`remotes/trust5ai/main`) | MIT (same project) | Windows Companion foundation: persistent task queue, loopback bearer auth, PC system scan, paired network scan, signed self-update | `tools/trust5-companion/src/{server,store,networkScanner,updateManager,releaseSignature}.js`, tests `*.cjs`, PowerShell scripts, README/SECURITY docs | Node 18+, no npm deps (PowerShell scripts need Windows) | 28 Node tests passed on Linux after port; Windows PowerShell tests not run here | Root branch had only `agent/trust5-scan.mjs`; no persistent Companion queue or updater | Desktop execution target, remote machine pairing, signed updates | **Extract whole folder** (same repo, no third-party licence issue) | `tools/trust5-companion/` | **Integrated (Node tests pass; Windows scripts untested)** | Does not yet capture the screen, move the mouse, type keys or execute AI tasks; Windows install/update scripts need a Windows machine |
| Trust5 (same repo) | main `ae473f7` | MIT / Apache-2.0 | React extension UI, webpack build, GitHub builder, live voice server | `extensions/chrome/**`, `tools/github-builder/**`, `tools/live-voice-server/**` | React/webpack/other Node deps | 161 tests pass and webpack build OK in `extensions/chrome` (v0.22.0) | Root vanilla extension and its own voice helpers | Alternative UI/build stack | **Merged in tree; Freebuff features ported** (v0.22.0) | `extensions/chrome/**` | **Integrated (tests and build pass; UI not clicked)** | Separate build step; React extension has no unattended task runner, so its approval inbox is service + manual UI only |
| Trust5 (same repo) | main `2d28723` and related commits | MIT / Apache-2.0 | Encrypted profile backup and Knowledge Library | `extensions/chrome/src/services/files/knowledgeBase.js`; main backup modules compared in `docs/KNOWLEDGE_LIBRARY_REVIEW.md` | webpack build | Reviewed against root `src/common/backup-crypto.js` | Root full backup (`full-backup.js`) includes config, vault-adjacent extras, logs, memory, inbox | Encrypted profile backup and Knowledge Library | **Keep `backup-crypto.js` for root; Knowledge Library already present in React extension** | — | **Reviewed (v0.22.0)** | No code port needed for Knowledge Library; browser UI not clicked |
| Trust5 (same repo) | main Companion folder | MIT | Consent-gated desktop executor and remote device pairing | New Companion files `desktopExecutor.js`, `desktopDriverWindows.js`, `devicePairing.js` | Node 18+, no npm deps; Windows PowerShell driver | `tests/companion-executor.test.js`, `tests/companion-pairing.test.js` (23 tests) pass on Linux with a fake driver; existing companion tests 142 pass, 1 skipped | Companion had queue, scans and updater only | Desktop capture and input, remote device pairing and revoke | **New implementation in same project** | `tools/trust5-companion/src/` | **Integrated (Linux tests pass; Windows driver untested)** | Real Windows run still needed; no real two-machine pairing test |
| Trust5 (this branch) | working tree | MIT (original code) | Trust5 Cloud: accounts, sessions, workspaces, BYOK encryption, free/pro plans, tasks, metering, entitlements, email, billing, hosted worker, customer UI | `service/cloud-store.mjs`, `service/cloud-server.mjs`, `cloud-billing.mjs`, `cloud-email.mjs`, `cloud-worker.mjs`, `service/cloud-ui/**` | Node 22.5+ (`node:sqlite`), no npm deps, `fetch` for email and worker | 33 tests across `tests/cloud.test.js`, `tests/cloud-production.test.js`, `tests/cloud-complete.test.js` | Local `service/` only had single-user vault/store | Customer accounts, cloud tasks, allowances, web UI | **New implementation** | `service/cloud-*.mjs`, `service/cloud-ui/` | **Integrated (local server v0.3.0; tests pass)** | HTTPS, hosting, real email and Stripe accounts, live browser click-through still missing |
| Trust5 root modules (MIT) adapted into `extensions/chrome/` | root working tree v0.22.0 | MIT (same project) | Routines, approvals inbox, free mode, provider health, model profiles | Root `src/common/{routines,approvals,free-providers,provider-health,agent-profiles}.js` → React `src/services/{work,ai}/*.cjs` | none new | 26 new tests; 161 pass in `extensions/chrome` | React extension lacked the Freebuff features | Feature parity between both extension trees | **Adapt same-project code** (headers name the root source) | `extensions/chrome/src/**` | **Integrated (tests and build pass; UI not clicked)** | Not third-party code; same project, recorded in `THIRD_PARTY_NOTICES.md` |
| `charmbracelet/crush` (ideas only) | main `6b6bdf8` | FSL-1.1-MIT | Provider auto-discovery, session history search/fold, secret redaction | No Crush code read or copied; ideas written from scratch in `src/common/{provider-discovery,session-search,secret-redaction}.js` | none | Unit and integration tests pass (root suite 396) | Trust5 had manual providers, basic history list, partial key redaction | Local discovery, history search and summary, log redaction | **Independent implementation, no code** | `src/common/` | **Integrated (v0.22.0)** | Ideas only; `docs/CRUSH_INSPIRED.md`; browser UI not clicked |

## Free-mode projects (v0.19.0)

| Project | Branch / commit | Licence | Feature | Source files | Dependencies | Tests | Trust5 equivalent | Gap | Decision | Destination | Status | Limitations |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `nejib1/Free-LLM` | main `0354f1d` | MIT (LICENSE read) | Free-LLM Router: local zero-dependency router that stacks free keys with automatic failover, adapters, key encryption, dashboard, CLI | `router/**` (all files, including `bin/free-llm.js`, `src/{router,config,upstream,server,filters,state,usage,adapters/*}.js`, tests) | Node 18+, no npm dependencies | 105 tests passed on Linux from copied folder | Trust5 had simple 3-alternate free-pool fallback; no local router | One local endpoint over many free keys, automatic failover, free model catalogue | **Vendor whole folder unchanged** | `tools/free-llm-router/` (`npm run free-router`) | **Integrated (tests pass; live calls not tested)** | Separate local process; user must add keys in its dashboard; not clicked through from extension UI here |
| `nejib1/Free-LLM` | main `0354f1d` | MIT | Free provider catalogue snapshot | `data/providers.json` (93 providers, 495 models) | none | n/a (data validation in Trust5 tests) | Trust5 `PROVIDER_CATALOG` and Free Key Center (22 entries) | Many free providers missing | **Extract + transform data** | Generated `src/common/free-llm-sources.js`; builder `tools/build-free-llm-catalog.mjs`; merged into `src/common/provider-catalog.js`; shown in Settings → Free mode | **Integrated (unit tests pass)** | Snapshot date 2026-12-19; limits change; 74 usable OpenAI-compatible providers after dedupe |
| `tashfeenahmed/freellmapi` | main `54e5e4e` | MIT (LICENSE read) | Free-key routing score: reliability, speed, cooldown guardrail | Inspected `server/src/services/scoring.ts`, `routing-decision.ts` only | TypeScript server/Electron stack | Not run | Trust5 fallback tried alternates in fixed order | Health-aware ordering and cooldown | **Adapt idea independently, no code copied** | `src/common/free-router-policy.js`, wired in `src/common/free-pool.js`; helper link in Free mode | **Integrated (unit tests pass)** | No key budgets or 87-provider catalog imported; optional external helper only |
| `charmbracelet/crush` | main `6b6bdf8` | FSL-1.1-MIT (read) | Terminal coding agent features (providers, sessions, LSP, plugins) | README and licence reviewed only; Go code not copied | Go runtime | Not run | Trust5 already has providers, sessions, tools | n/a | **Reject code reuse** (competes with commercial agent use before MIT conversion) | — | Rejected for code; ideas only | Re-check licence after two-year MIT conversion if wanted |

## External desktop computer-use projects

Licences, README files, manifests and source layout were read in shallow
clones on 20 December 2026. No code was copied. Full notes and commit hashes
are in `docs/EXTERNAL_PROJECT_AUDIT.md`. A file-level licence and dependency
check is still needed before any specific file is reused.

| Project | Repository | Commit | Licence | Decision | Status | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| Open Interpreter | `openinterpreter/openinterpreter` | `60fe0c1` | Apache-2.0 | Idea only | Source reviewed | Rust CLI fork of Codex CLI; old Python line was AGPL-3.0; check NOTICE |
| Self-Operating Computer | `OthersideAI/self-operating-computer` | `eb8165a` | MIT | Idea only | Source reviewed | Small Python desktop loop |
| Agent S | `simular-ai/Agent-S` | `20a80fc` | Apache-2.0 | Idea only | Source reviewed | Python GUI agents, grounding and VM/sandbox code |
| UI-TARS Desktop | `bytedance/UI-TARS-desktop` | `3ac2cb8` | Apache-2.0 | Idea only for now | Source reviewed | Large Electron monorepo; action parser and operators are references; check sub-package licences |
| Opensky | `saadkamal/opensky` | `0d42ee6` | MIT | Reuse allowed with attribution | Source reviewed; not copied | Electron desktop agent; best fit for Windows Companion executor; very new, audit at exact commit before use |

## External Chrome browser-agent projects

| Project | Repository | Commit | Licence | Decision | Status | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| BrowserBee | `parsaghaffari/browserbee` | `9777766` | Apache-2.0 | Reuse allowed with attribution | Source reviewed; not copied | TypeScript Chrome extension; approval, memory and token tracking references; unmaintained since Oct 2025 |
| IO Software Browser Agent | `io-software-ai/browser-agent` | `b459d32` | MIT | Reuse allowed with attribution | Source reviewed; not copied | Closest architecture to Trust5 (side panel, BYOK, local endpoints); hosted cloud is separate |
| AgentLimb | `hooosberg/AgentLimb` | `e0d4fe4` | MIT (`main` only) | Reuse allowed with attribution | Source reviewed; not copied | Plain JS MV3 plus local MCP bridge; do not copy old archive branch or blind trust pairing |
| Autono | `MatiasV3B/Autono` | `00820dd` | MIT | Reuse allowed with attribution | Source reviewed; not copied | Plain JS MV3 browser agent; do not copy auto-approve modes; `vortezwohl/Autono` is a different GPL-3.0 project and is rejected |
| OI Browser Agent | `hvbhanot/OI-Browser-Agent` | `cc4d567` | None (all rights reserved) | Reject code reuse | Source reviewed; not copied | Idea only; small personal Open WebUI extension |
| Nanobrowser | `nanobrowser/nanobrowser` | `09ffdf4` | Apache-2.0 | Reuse allowed with attribution | Source reviewed; not copied | Large WXT/React extension; guard rules, compaction and Allow/Ask/Block references |
| Browser Use | `browser-use/browser-use` | `68dd14f` | MIT | Idea only | Source reviewed; not copied | Python library; hosted cloud is separate |

The 27 mission repositories were checked again on 23 December 2026. Real
licence files and head commits are recorded in `docs/INTEGRATION_RESEARCH.md`.
Only MemOS code was reused in this pass:

| Project | Branch / commit | Licence | Feature | Source files | Dependencies | Tests | Trust5 destination | Status | Limitations |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `MemTensor/MemOS` | main `6c63b6eb8c0345c3075d00014899736b527d9073` | Apache-2.0 root; local plugin `package.json` says MIT | RRF fusion and recency decay for memory recall | `apps/memos-local-openclaw/src/recall/rrf.ts`, `recency.ts` (58 lines total) | none added | `tests/memory-fusion.test.js` (6 tests) and root suite pass | `src/common/memory-fusion.js`, used by `src/common/memory.js` | **Integrated (adapted)** | Ranking helpers only; no embeddings, MMR or MemOS storage |

All other 26 repositories were source/layout and licence checked only (no code
copied). The decision table and best next candidates are in
`docs/INTEGRATION_RESEARCH.md`. `n8n-io/n8n` (Sustainable Use License),
`EKKOLearnAI/ekko-studio` (BSL 1.1) and `AliSharjeell/OpenBUA` (no licence)
are rejected for code reuse. `microsoft/autogen` has CC-BY-4.0 `LICENSE` docs
and MIT `LICENSE-CODE`; check file-level terms before any reuse.

## What is needed before more external extraction

1. Network access to clone or fetch the listed repositories (or upload ZIPs).
2. Reading each actual `LICENSE` / `COPYING` file and recording commit hashes.
3. Checking runtime fit: Trust5 extension is Manifest V3 JavaScript; the
   Companion is Node.js; external Python/Electron/Rust projects need ports or
   an external service.
4. Windows access to test any real desktop input, screen capture or installer.
