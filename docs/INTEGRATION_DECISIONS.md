# Integration decisions

Last updated: 20 December 2026.

Format: decision, source, licence, what was reused, Trust5 destination, tests,
known limitations.

## D1 — Adopt Orca/OpenWorker "needs you" idea for scheduled runs

- Source: public descriptions of `stablyai/orca` and `andrewyng/openworker`.
- Licence: both MIT. No source code copied.
- Reused: idea of a queue where unattended runs park approval requests for the
  user, and an audit trail that records who approved an action.
- Trust5 destination:
  - `src/common/approvals.js` — inbox model, 24h expiry, max 10 items,
    parked-request builder, exact-match single-use grant check.
  - `src/common/routines.js` — `waiting` status ("Needs you") and `approval`
    trigger for the resumed run.
  - `src/background/service-worker.js` — scheduled `requestPermission` parks
    the request and declines the action; approve runs the task once more with
    one grant that must match origin + tool + label; decline removes it.
  - `src/sidepanel/*` — banner, "Needs you — approvals" dialog, palette and
    + menu entries.
  - `src/common/full-backup.js`, `src/options/options.js` — backup includes
    the inbox; import merges by id and drops entries for missing tasks.
- Tests: `tests/approvals.test.js`, `tests/routines.test.js`,
  `tests/full-backup.test.js`.
- Known limitations: approve/decline runtime behaviour in a real browser was
  not run here (no Chromium in this environment). A waiting task still needs
  the user to press Approve; it never self-approves.

## D2 — Adopt OpenWorker approval provenance as Trust5 Activity log

- Source: `andrewyng/openworker` public README (MIT). No code copied.
- Trust5 destination: `src/common/activity.js`,
  `src/background/storage.js`, `src/background/service-worker.js`,
  `src/background/agent.js`, side panel activity dialog, backup.
- Tests: `tests/activity.test.js`, `tests/full-backup.test.js`.
- Known limitations: holds agent decisions, not update installs or desktop
  rollbacks. Standing rules are not yet listed there.

## D3 — Reuse Orca run-history idea for Routines

- Source: `stablyai/orca` public docs (MIT). No code copied.
- Trust5 destination: `src/common/routines.js`, routine log storage, worker
  schedule/retry/skip logic, Settings routine history, backup.
- Tests: `tests/routines.test.js`, `tests/full-backup.test.js`.

## D4 — Defer code reuse from browser-agent repositories

- Candidates: `nanobrowser/nanobrowser` (Apache-2.0),
  `alibaba/qz-browser-agent` (Apache-2.0), `browser-use/browser-use` (MIT).
- Decision: defer until a focused source, dependency and licence review is
  done. Trust5's existing MV3 extension already covers the core browser loop,
  so importing another extension would risk duplication and manifest bloat.
- Next review question: does any of them solve recovery after navigation, tab
  management or form verification better than Trust5's current tools?

## D5 — Do not reuse code with unclear or absent licence

- `NousResearch/hermes-agent` reports "Other" at the API level.
- `AliSharjeell/OpenBUA` reports no licence.
- Decision: no code reuse from either until a licence file is read and found
  compatible. Public concepts may still inform independent design.

## D7 — Vendor Free-LLM Router and extract its free provider data

- Source: `nejib1/Free-LLM`, MIT, commit `0354f1d`.
- Reused: `router/` copied unchanged to `tools/free-llm-router/` (105 tests
  pass); `data/providers.json` transformed to a slim Trust5 catalogue
  (`src/common/free-llm-sources.js`, 74 providers) and merged into the
  provider catalogue.
- Trust5 destination: Settings → Free mode; `src/common/provider-catalog.js`;
  `tools/build-free-llm-catalog.mjs`; `tools/free-llm-router/`.
- Limitations: live provider calls and browser UI not tested here.

## D8 — Adapt FreeLLMAPI routing idea without copying code

- Source: `tashfeenahmed/freellmapi`, MIT, commit `54e5e4e`.
- Reused: public scoring idea (reliability, speed, cooldown guardrail).
  Trust5 wrote `src/common/free-router-policy.js` independently and wired it
  into `src/common/free-pool.js`. FreeLLMAPI is offered as an optional linked
  local helper, not bundled.
- Tests: `tests/free-mode.test.js`, `tests/free-pool.test.js`.

## D9 — Reject Crush code reuse

- Source: `charmbracelet/crush`, FSL-1.1-MIT, commit `6b6bdf8`.
- Decision: no code copied because the licence restricts competing commercial
  use before its MIT conversion date. Record ideas only.

## D10 — Port Freebuff features into the React extension (v0.22.0)

- Source: Trust5 root modules in this repository (same project, MIT),
  adapted to the Apache-2.0 React extension in `extensions/chrome/`.
- Files: `routines.js` → `src/services/work/routines.cjs` (with
  `reminderScheduler.cjs`), `approvals.js` → `approvalsInbox.cjs`,
  `free-providers.js` → `freeMode.cjs`, `provider-health.js` →
  `providerHealth.cjs`, `agent-profiles.js` → `agentProfiles.cjs`. Each copy
  has a header comment naming the root source. No new dependencies.
- Tests and build: `extensions/chrome` 161 tests pass (26 new), webpack
  build OK. Browser UI not clicked here.
- Limitation: the React extension has no unattended task runner yet, so the
  approvals inbox is a service, store and manual UI section only.

## D11 — FreeLLMAPI stays an optional external helper (v0.22.0)

- Source: `tashfeenahmed/freellmapi`, MIT, commit `54e5e4e` (see D8).
- Decision: do not port the Electron desktop app. Keep the Free mode link and
  local preset as an optional helper the user installs and runs separately.
- Reasons and user steps: `docs/FREELLMAPI_DECISION.md`. No code copied.

## D12 — Module reuse review: ideas first, no third-party code copied (v0.22.0)

- Candidates checked at their current heads: Opensky (MIT, `be0f2b5`), IO
  Software Browser Agent (MIT, `b459d32`), Nanobrowser (Apache-2.0,
  `09ffdf4`). Licence files and paths are in `docs/MODULE_REUSE_REVIEW.md`.
- Decision: adapt ideas only in this release (approval overlay, input guard,
  page element handling, guard rules). No source file copied, so no new
  attribution is needed. Pin a commit and check the exact files before any
  future copy.

## D13 — Build Crush-inspired ideas independently (v0.22.0)

- Source: public product ideas of `charmbracelet/crush` (FSL-1.1-MIT). No
  code, text or assets copied (see D9).
- Built: `src/common/provider-discovery.js` (local server detection, Settings
  Find providers / Check local servers, `probeProviders` message),
  `src/common/session-search.js` (history search, date groups, Summary button
  in the side panel, `searchSessions` / `foldSession` messages),
  `src/common/secret-redaction.js` (logs, error text, stored tool summaries,
  workflow secret-field guard).
- Tests: `tests/provider-discovery.test.js`, `tests/session-search.test.js`,
  `tests/secret-redaction.test.js`, `tests/workflow-edit.test.js`,
  `tests/background-integration.test.js`. Browser UI not clicked here.
- Status record: `docs/CRUSH_INSPIRED.md`.

## D14 — Reuse MemOS memory-ranking helpers in Trust5 recall

- Source: `MemTensor/MemOS` (Apache-2.0 root `LICENSE`; local plugin
  `package.json` also says MIT), commit
  `6c63b6eb8c0345c3075d00014899736b527d9073`.
- Files read and adapted: `apps/memos-local-openclaw/src/recall/rrf.ts` and
  `recency.ts` (31 and 27 lines).
- Reused: RRF formula with k=60 and time-decay formula with 14-day half-life
  and 0.3 floor. No other MemOS code was copied.
- Trust5 destination: `src/common/memory-fusion.js`; `searchMemories()` in
  `src/common/memory.js` fuses the existing IDF lexical list with an exact
  phrase/tag channel and applies the decay. Settings and agent tools both call
  this function, so the change reaches both paths.
- Licence: upstream text kept in `licenses/MemOS-LICENSE.txt`; entry in
  `THIRD_PARTY_NOTICES.md`.
- Tests: `tests/memory-fusion.test.js` (6 tests) and `tests/memory.test.js`.
  Root suite passed after the change.
- Known limitations: no embeddings, vector store, MMR or tiered memory from
  MemOS. This improves local recall ranking only. The extension memory is
  still separate from the local service SQLite memory table.

## D6 — Defer other frameworks

- `n8n`, `crewAI`, `autogen`, `langgraph`, `OpenHands`, `deer-flow` are large
  runtimes in other languages. Adding them would create a second platform
  beside the Chrome extension. Decision: learn from their public patterns;
  do not add as dependencies without a concrete feature gap they uniquely fill.
