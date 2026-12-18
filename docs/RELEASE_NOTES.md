# Trust5 AI Assistant — release notes

Version 0.1.0 · branch `kilo/dawn-core-kyb`

## What's new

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

- Node regression suite: **98 pass / 0 fail** (`npm test` in `extensions/chrome`), including 20 new swarm/usage/backup/engine tests, 5 provider-scout tests, 5 database-migration tests, and the dev CLI's 3 integration tests.
- Real Chromium 156 (headless, `--load-extension`): extracted release ZIP loads; content script injects `#opensidekick-elements-container`; options page renders the Advanced section (backup, discovery, usage, data migrations), the Provider scout & free section (scout controls, free/local options, add-profile actions), and the sidebar/background render; **zero page errors**.
- GitHub raw release URL was downloaded and matches the artifact SHA256 exactly (verified at commit `9dbfd78`; branch/tag URLs may serve a cached older ZIP briefly, so the commit link is reliable).

## Install

1. Download `trust5-ai-assistant-enhanced.zip`.
2. Chrome → `chrome://extensions` → enable Developer mode → **Load unpacked** → select the extracted folder (or use the unpacked `dist` folder from a build).
3. Open the side panel, send a message, or use the **＋/Tools** menu → **Run a multi-agent swarm…**.

## SHA256

`c56168bfa833deb0b9665ba7a6d61c1a3a992d7a038953f4f9822081777d4994`

## Known limitations

- Swarm runs bill the configured provider; there is no cross-provider swarm routing yet. Local models cost $0.
- Backups include API keys and are not encrypted beyond the Chrome profile; store them securely.
- Backup replace mode wipes current local/sync data after import; download a fresh backup first.
- LAN discovery requires an explicit subnet and is not exposed in the UI.
- Swarm quality depends on the selected model; the manager plan is parsed from model output, so unusual formats fall back to a generated plan.
- Context window, browser storage quotas and provider limits still apply; no unlimited files/context claim.