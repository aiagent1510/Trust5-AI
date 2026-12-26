# Trust5 agent feature parity

Last checked: 20 December 2026. Branch: `freebuff/4e6bfea801a6d1ab5039fe26`.

This file maps what Trust5 does today against the public capabilities of other
personal AI agents. It uses public product pages, help centres and licences
only. No private source code, prompts, credentials or protected details were
used, and no competitor branding is copied.

Status words used below:

- **Implemented** — code, tests and a user-facing path exist in this repository.
- **Partial** — a real path exists, but a named part of the capability is missing.
- **Missing** — no working path yet.

## Sources

| Product | Public source |
| --- | --- |
| Orca (Stably AI) | https://github.com/stablyai/orca , https://orca.dev/docs , https://orca.dev/bots (MIT licence) |
| Meta Muse | https://ai.meta.com/muse/ , https://www.meta.com/help/artificial-intelligence/1484325780075655 , https://www.meta.com/help/superintelligence/1331373868832401 |
| Claude (Cowork) | https://claude.com/docs/cowork/scheduled-tasks , https://support.claude.com/en/articles/14116274-organize-your-tasks-with-projects-in-claude-cowork |
| ChatGPT | https://help.openai.com/en/articles/20001540-creating-and-managing-team-tasks-in-chatgpt , https://help.openai.com/en/articles/11752874-chatgpt-agent |
| OpenWorker (Andrew Ng) | https://github.com/andrewyng/openworker , https://openworker.com/desktop , https://github.com/andrewyng/openworker/blob/main/README.md (MIT licence) |

## Is Orca worth copying into Trust5?

Orca is an MIT-licensed desktop agent development environment (TypeScript /
Electron). It runs existing command-line coding agents in parallel, one git
worktree per task, and adds a diff reviewer, a per-worktree browser, remote
SSH/VM runtimes, and chat bots for Slack, Linear and GitHub.

**Short answer: not worth copying its code, worth adopting its ideas.**

- Its licence would allow reuse with the copyright and permission notice kept,
  but the code is built for an Electron desktop app with Node, terminals and
  git worktrees. Trust5 is a Chrome extension (Manifest V3) with no Node runtime
  and no worktree control. Porting whole modules would mean rewriting them.
- Its repository is very large (several gigabytes per the GitHub API metadata)
  and depends on desktop tooling. Pulling it in would add size and risk without
  a working feature.
- The useful ideas are platform-neutral and map onto Trust5:
  - a clear list of background workers with their current state;
  - a visible "needs you" point for anything waiting on approval (Trust5 has
    permission cards and plan approval already);
  - a run history so a background job is inspectable after the fact;
  - parallel helpers coordinated by a lead agent (Trust5's `delegate_task`
    research sub-agents are a first slice);
  - reviewing a recorded sequence before replaying it (Trust5 records
    workflows; step editing and a dry-run review are still missing).

If any Orca code is ever reused, its MIT copyright notice must be kept in a
third-party notice file. None of its code is copied today.

## Is OpenWorker worth copying into Trust5?

OpenWorker is MIT-licensed and has three parts: a desktop app (Tauri + React
shell, Python agent server built on aisuite), an `openworker` command-line
runner, and a Rust "agent harness" SDK with a TypeScript client. It also has a
Rust speech-to-text sidecar. The repository holds Python, Rust and TypeScript
(about 2,500 source files per public code-index listings).

**Short answer: its code does not fit a Chrome extension, but its safety
model is the best guide we have seen so far — and one idea is now built.**

- The Python/Rust/desktop code assumes a local process, a terminal, a file
  system and (for commands) a sandbox such as NVIDIA OpenShell. A Manifest V3
  extension has none of those, so taking modules would mean rewriting them.
  No OpenWorker code is copied into Trust5.
- The ideas worth adopting (all described on its public README and site):
  - an audit trail that answers "who did this, and why?" — every tool call
    records its approval provenance (auto-approved, user-approved, denied)
    and is kept with the conversation. **Adopted in v0.15.0** as the activity
    log, with original code and browser-only storage.
  - hard floors: a small set of dangerous, irreversible actions always ask a
    human, in every mode. Trust5 already does this for payment, deleting,
    transfers, sensitive sites and typing into secret fields; the list is
    covered by `safety.js` tests, not yet by one readable policy table.
  - unattended runs never self-approve; their asks wait for a person. **Adopted
    in v0.16.0**: a scheduled run parks its first confirmation request in the
    "needs you" inbox and logs the run as waiting ("Needs you"). The user can
    approve it once in the side panel, which re-runs the task from the parked
    page with a single-use grant for that exact origin, tool and label; or
    decline it. No code from OpenWorker was copied.
  - a ladder of earned autonomy: one-off approval, then a standing rule, then
    a visible, revocable allowlist. Trust5 has one-off/always on permission
    cards and a Settings allowlist, but no single screen that shows and revokes
    all standing rules from the approval that created them.
  - specialists with their own tools and instructions, and sandboxed command
    execution. Specialists are a planned Trust5 gap; command sandboxing does
    not apply because Trust5 does not run shell commands.

## Inventory

| # | Capability | Status | What Trust5 has now | Main gap / next step |
| --- | --- | --- | --- | --- |
| 1 | Persistent, resumable tasks with plans, checkpoints, progress, cancellation and recovery | Partial | Plan-first approval mode (`plan.js`, agent plan cards); step ceiling with "keep going?" prompt; chats restored from history; routines log and retry failures (this change); local `service/` task queue | A chat task itself does not checkpoint mid-run and resume after a browser restart. Next: save an active task plan + completed steps, and offer Resume. |
| 2 | Named specialist agents that collaborate and hand off | Partial | `delegate_task` runs up to 5 research sub-agents in parallel with fresh context, web search only, and returns condensed notes (`subagent.js`) | No named roles, shared task thread, or handoff between page-acting agents. Next: pick named specialists with fixed tool scopes and show their reports in one visible task thread. |
| 3 | Routines on schedules or events, with run log, retries, pause/resume, safe missed runs | **Implemented for time schedules** | Settings → Scheduled tasks: minute intervals, Start URL, Run now, Pause/Resume; durable run log (newest 100, 10 shown per task); one automatic retry after 5 minutes for a failed scheduled run; retry cancelled by pause/delete; missed slots counted on wake and run once; backup includes the log | Event triggers (new mail, file change, page change — page watches cover page text), per-run Stop, and run history inside the side panel. |
| 4 | Reviewed task teaching: recorded/described workflow to editable, testable skill without secrets | Partial | Record a workflow captures clicks, selects, typing and Enter; password/secret fields are skipped with a note; workflows are listed, renamable, deletable in Settings and replayable from the side panel | Steps cannot be edited or reordered; no dry-run preview; no explicit guard list for card fields, one-time codes or CAPTCHA labels; no "describe a workflow" teaching path. |
| 5 | Connectors and tools with least-privilege scopes, revocation and approvals | Partial | Remote MCP servers (streamable HTTP, optional bearer token, enable/disable, delete); agent tools gated by site rules, block lists, sensitive-site checks and permission cards; optional local agent bridge | No per-tool or per-scope consent screen for MCP tools, no connector data-flow summary per server, no rate limit per server. |
| 6 | Browser, desktop, file, research, coding, voice and multimodal help with honest fallbacks | Implemented (broad) | 32 agent tools: tabs, reading, clicking, typing, scrolling, screenshots, downloads, JS (off by default), CDP (off by default), web search with citations, image generation, memory, sub-agents, element badges; attachments and folder attach; browser dictation and read-aloud; image-capable models; page watch; update manager | Desktop control only through the optional local bridge/Companion; no code-run sandbox; voice is browser speech plus optional provider TTS. Working tree adds a voice/image/video provider catalog (v0.13.0, not committed yet). |
| 7 | User-controlled memory with view, edit, export, delete, forget | **Implemented** | `memory_save`, `memory_search`, `memory_forget` agent tools; memories ride into the system prompt; stored in `chrome.storage.local`; Settings → Memory manager (v0.17.0) lists, searches, adds, edits, deletes, exports and imports facts; full backup includes and merges memories. Since 23 Dec 2026 `searchMemories()` fuses the IDF lexical ranking with an exact-phrase/tag channel through adapted MemOS RRF and recency helpers (14-day half-life, 0.3 floor) | No semantic/embedding recall, no MMR, and no automatic consolidation of duplicate or stale facts beyond exact-text dedupe. Extension memory is not yet synced with the local service SQLite memory table. Next: review prompts for related facts, project-scoped memory and service sync. |
| 8 | Unified durable activity and approval history (proposals, decisions, actions, failures, rollbacks) | **Implemented for agent actions and unattended asks** | Activity & approvals dialog (palette, + menu): permission proposals and outcomes, plan proposals/decisions, step-limit choices, and every tool call with status (ran, failed, declined, blocked, skipped) and provenance (automatic, you, plan). Last 200 kept in `trust5.activityLog.v1`; type filter, search, Export JSON, Clear; backup includes it. Routine runs keep their own log. "Needs you" inbox (v0.16.0) parks confirmations from scheduled runs and records the approve/decline decision in the activity log | Update installs, downloads and desktop rollbacks are still only in their own screens; standing site rules are not listed in the activity dialog. Next: one view for standing rules with revoke. |
| 9 | Onboarding, settings, accessibility, responsive UI, helpful errors, offline/permission states | Partial | First-run restore banner; settings rail with sections; command palette with keyboard navigation; ARIA labels and live regions on panel cards; searchable provider/catalog lists; hints and error lines throughout; local-only providers need no key | No formal accessibility audit (screen reader and keyboard pass) and no responsive test matrix. |
| 10 | Secure hosted or cross-device execution | Partial (local prototype) | Local Node `service/` on 127.0.0.1 with encrypted vault and bearer token; Windows Companion foundation ported to `tools/trust5-companion/` (queue, PC/network scan, signed update); Trust5 Cloud prototype (v0.18.0) has accounts, workspaces, encrypted BYOK, free/pro plans, task queue and metering on 127.0.0.1 | No hosted worker, payments, email, HTTPS deployment, cloud UI or real desktop input yet. These need production services and a Windows machine for desktop testing. |

## Safety controls present today

- Permission evaluation runs in the service worker and agent loop, not in the
  prompt: site allow/block rules, `allowlist` mode, sensitive-site patterns
  (banking, payment, crypto), high-consequence label checks (buy, pay, delete,
  transfer), payment-form detection, and typing into password/card/code fields.
- Unattended scheduled runs use Auto mode with a small step cap (25) and
  never self-approve. A confirmation request is parked in the "needs you"
  inbox and declined; the run is logged as waiting ("Needs you") and is not
  auto-retried. Approving re-runs the task from the parked page with a
  single-use grant that matches only the exact origin, tool and label.
- Prompt-injection heuristics flag suspicious page text and add a warning note.
  Optional smart checks can escalate, never relax, a decision.
- Saved history stores only visible user/assistant turns, skips screenshots and
  never saves a chat that touched a sensitive site.
- API keys and config stay in the browser profile. The full backup includes
  them, and the UI says so.

## This increment: Routines (v0.14.0)

**Acceptance criteria**

1. Every scheduled, manual or retry run of a scheduled task writes one bounded
   log entry with trigger, status, start, duration, summary and notes.
2. Skipped runs (busy, no model, bad URL, page open failed, no page) are logged
   with a reason and are never retried.
3. A failed scheduled run of an enabled task gets at most one retry, 5 minutes
   later. A failed retry, a manual failure, or a confirmation stop is not
   retried. Pausing or deleting the task cancels a pending retry.
4. The Settings card shows Active/Paused, Pause/Resume, the last run, any retry
   or missed-run notice, and the last 10 runs per task.
5. When Chrome wakes after missed intervals, the task runs once and records how
   many scheduled slots were missed. No catch-up burst.
6. Deleting a task removes its log entries. Backup export/import and daily
   auto-backup carry the log; import merges by run id.
7. All new rules are covered by Node tests, and the existing suite still passes.

**Where the code lives**

- `src/common/routines.js` — pure rules (normalize, cap, prune, merge, missed
  run count, retry decision, failure kind, labels, notice).
- `src/background/storage.js` — `loadRoutineLog`, `appendRoutineLog`,
  `pruneRoutineLogStore` under `ROUTINE_LOG_KEY`.
- `src/background/service-worker.js` — scheduled and retry alarms, run logging,
  single retry creation, missed-run detection, prune on config change.
- `src/options/options.js` + `options.html` + `options.css` — status, run
  history, Pause/Resume, live refresh on log changes.
- `src/sidepanel/sidepanel.js` — palette entry "Scheduled tasks & run history".
- `src/common/full-backup.js`, `src/common/constants.js` — backup field and key.
- `tests/routines.test.js`, `tests/full-backup.test.js` — tests.

**Checks actually run here (v0.14.0)**

- `node --check` on the changed worker, storage, options, side panel, backup,
  constants and routine files; manifest and package JSON parse.
- Not run: `npm run test:browser` (Playwright/Chromium is not installed in this
  environment), so the Settings card and palette link were not clicked through.
  Chrome alarm scheduling and retry timing were not observed in a live browser.

## Activity log increment (v0.15.0)

**Acceptance criteria**

1. Every permission card writes a proposal entry and one decision entry
   (approved once, approved for this site, declined, or timed out).
2. Plan cards and the step-limit prompt write proposal/decision entries.
3. Every finished tool call writes one entry: action (with provenance:
   automatic, user or plan), failure, declined decision, blocked, or skipped.
4. No tool arguments, typed text, page content or URL query ever enters the
   log; sites are bare hostnames and every text field is one line and bounded.
5. The log keeps at most 200 entries newest first, is written through one
   serialized queue, and survives backup/import by id merge.
6. The side panel dialog lists, filters by type, searches, exports JSON and
   clears the log; the command palette and + menu open it.
7. Unit tests cover every builder and bound; the full Node suite passes.

**Where the code lives**

- `src/common/activity.js` — builders, normalization, caps, merge, filter.
- `src/background/storage.js` — `loadActivityLog`, `appendActivity`,
  `clearActivityLog` under `ACTIVITY_LOG_KEY`.
- `src/background/service-worker.js` — permission/plan/continue wrappers;
  `tool_end` hook for chat and scheduled runs; list/clear messages.
- `src/background/agent.js` — `callProvenance` on successful `tool_end`.
- `src/sidepanel/sidepanel.html`, `sidepanel.css`, `sidepanel.js` — dialog,
  palette and + menu entries.
- `src/common/full-backup.js`, `src/common/constants.js`, `options.js` — backup
  field and import merge.
- `tests/activity.test.js`, `tests/full-backup.test.js`.

**Checks actually run here (v0.15.0)**

- `npm test` — 206 passed, 0 failed (196 before this change; 10 new activity
  tests plus the extended full-backup test).
- `node --check` on every changed JS file; manifest and package JSON parse.
- Not run: `npm run test:browser` (no Playwright/Chromium here), so the
  Activity dialog, its Export/Clear buttons and the palette/+ menu entries were
  not clicked through. The worker wrappers were not exercised against a live
  Chrome service worker; their pure builders are unit-tested.

## Next highest-value gaps

1. "Needs you" approval inbox (OpenWorker idea): a scheduled run that needs a
   confirmation parks the request instead of failing, and runs again once the
   user approves it, so unattended runs never self-approve.
2. Memory manager screen (capability 7): list, edit, forget, export notes.
3. Per-tool approval and data-flow notes for MCP servers (capability 5).
4. Workflow step editor with dry-run and broader secret-field guards
   (capability 4).
5. Named specialists with scoped tools and one shared task thread
   (capability 2).
6. Put standing site rules and update/rollback events into the same activity
   view (capability 8).
