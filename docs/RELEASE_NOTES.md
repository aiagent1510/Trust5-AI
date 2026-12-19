# Trust5 AI Assistant — release notes

Version 0.1.0 · branch `kilo/dawn-core-kyb`

## What's new

- **Update Manager** (`src/services/update/`): release-feed client, browser-safe update client (SHA256-verified download, published-checksum fetch), and the Node installer (download → verify → backup → install → health check → auto rollback). Options page **Update** section: channel picker, "Check for updates", "Download & verify ZIP", copy apply command, rollback guidance. `trust5 dev update check|apply|rollback|status` commands in the dev engine/CLI, with integration tests.

- **Multi-agent swarm** (`src/services/swarm/`): a manager writes a plan, specialists run in parallel with bounded concurrency against shared context, a review pass flags issues, flagged specialists are revised for up to N rounds, and outputs are consolidated into one result. `swarmEngine.js` is injectable (`complete`, `dryRun`) for testing; `swarmComplete.js` adapts the provider router plus usage recording.
- **Chat panel Swarm section** (`src/chat/ChatBox.jsx`): goal and optional shared context, specialist toggles, concurrency/revision controls, live phase/agent/review log, consolidated result and copy button.
- **Usage and cost** (`src/services/ai/usageTracker.js`): records per-call prompt/completion tokens and estimated USD cost using a price table; local providers cost $0. Options shows totals, per-call history summary, and reset.
- **Backup / restore / migration** (`src/services/storage/backup.js`): exports `chrome.storage.local` + `sync` as a versioned JSON payload (v2), validates app id, migrates older payloads (v1→v2) and fails closed on future versions. Options offers download, restore (replace) and notices.
- **Local model discovery** (`src/services/ai/networkDiscovery.js`): probes loopback for known OpenAI-compatible server ports and lists exposed models. LAN scanning is implemented with an explicit subnet but is not exposed in the UI.
- **Provider catalog**: 20 providers including Hugging Face Inference, LM Studio, llama.cpp Server, KoboldCPP and text-generation-webui, with API-key storage entries for the new providers.
- **Provider scout and free/local options** (`src/services/ai/providerScout.cjs`): pure classification of saved profiles as local-free, free-tier or paid, credential presence without exposing secrets, and a curated list of local/free options with one-click profile creation. Wired into a new **Provider scout & free** options section with a results table and safety notes.
- **Unified IndexedDB schema registry** (`src/services/storage/databaseMigration.cjs`): declarative Knowledge/Memory/Projects store and index definitions, upgrade plans (fail closed on downgrades/unknown DBs), idempotent schema enforcement (adds missing stores/indexes), and an options "Data & migrations" version check. Covered by 5 unit tests.
- **Dev engine/CLI** (`tools/trust5-dev`): build/test/package plus recoverable checkpoints/rollback (Git + local snapshots, pre-rollback backup branch), with integration tests and a CI step.
- **Advanced options section**: swarm defaults, data/backup, local discovery and usage/cost.

## Verification

- Node regression suite: **119 pass / 0 fail** (`npm test` in `extensions/chrome`), including the new update-client and update-installer suites, plus the dev CLI's 4 integration tests.
- Real Chromium 156 (headless, `--load-extension`): extracted release ZIP loads; content script injects `#opensidekick-elements-container`; options page renders the **Update** section (Check for updates → download & SHA256-verify → copy apply command) plus Advanced/Data sections; sidebar and background render; **zero page errors**.
- End-to-end update verified against a mocked GitHub release feed: check reports `v0.2.0` available, the browser downloads and SHA256-verifies the ZIP (published hash matches exactly), zero page errors throughout.
- GitHub raw release URL was downloaded and matches the artifact SHA256 exactly (branch/tag URLs may serve a cached older ZIP briefly, so the commit link is reliable).

## Install

1. Download `trust5-ai-assistant-enhanced.zip`.
2. Chrome → `chrome://extensions` → enable Developer mode → **Load unpacked** → select the extracted folder (or use the unpacked `dist` folder from a build).
3. Open the side panel, send a message, or use the **＋/Tools** menu → **Run a multi-agent swarm…**.

## SHA256

`38c5ec13201969f333a325367372a92ae23788c8f3c01ee882da16e3697f9cef`

## Known limitations

- Swarm runs bill the configured provider; there is no cross-provider swarm routing yet. Local models cost $0.
- Backups include API keys and are not encrypted beyond the Chrome profile; store them securely.
- Backup replace mode wipes current local/sync data after import; download a fresh backup first.
- LAN discovery requires an explicit subnet and is not exposed in the UI.
- Swarm quality depends on the selected model; the manager plan is parsed from model output, so unusual formats fall back to a generated plan.
- Context window, browser storage quotas and provider limits still apply; no unlimited files/context claim.