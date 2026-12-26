# Branch comparison — current branch against `remotes/trust5ai/main`

Last checked: 20 December 2026. Branch: `freebuff/4e6bfea801a6d1ab5039fe26`.
No branch was switched, renamed, created, merged, committed or pushed.

## What actually exists locally

- Local branches: `freebuff-base`, `freebuff/4e6bfea801a6d1ab5039fe26`.
- Remote-tracking refs: `trust5ai/main`, `trust5ai/local-service`.
- There is **no local `arena/7c0ab763-trust5-ai` branch** and no remote with that
  name in this clone. The current checked-out branch is the one used below.
- The claim of "74 Arena-only commits" does not match the local refs. Against
  `remotes/trust5ai/main`:
  - commits only on this branch: **10**
  - commits only on main: **507**
  - merge base: `c3e820c` (Add Trust5 Update Manager)
- Full generated file-level list: `docs/arena-main-file-diff.txt` (276 paths).
- Full list of the 10 branch-only commits: `docs/arena-main-commits.txt`.

## Commits only on this branch (10)

1. `c3e820c` Add Trust5 Update Manager: in-app notices, verified downloads and desktop rollback.
2. `49f6aa4` Add page watch: timer checks a page and notes changes in chat.
3. `feaf3e1` Add a real Chromium test for the side panel command palette and chat export.
4. `f06c79b` Add Freebuff edition: new shield icon, command palette, Markdown chat export.
5. `252baaf` Match service files to the GitHub freebuff/local-service branch.
6. `5c630ea` Add standalone local Trust5 service (vault, SQLite store, task queue, backup).
7. `13ccde3` Add the local Trust5 service: encrypted vault, SQLite store, task queue, portable backup.
8. `99c2482` Import Trust5 v0.9.9 baseline from uploaded ZIP.
9. `3b700d5` Import cloud project files.
10. `d74b696` Initial cloud project.

## Structural finding

Main and this branch diverged into two different extension layouts:

- **This branch:** vanilla JavaScript extension at the repository root (`src/`,
  `manifest.json`, `tests/*.test.js`), based on the v0.9.9 ZIP, with local
  `service/` and `agent/` tools. It has newer work from this chat, not yet
  committed: Routines, Activity log, "Needs you" inbox, Memory manager, voice
  and media catalog (v0.14.0–v0.17.0).
- **Main:** React/webpack extension under `extensions/chrome/`, plus
  `tools/trust5-companion/`, `tools/github-builder/`, `tools/live-voice-server/`
  and encrypted profile/Knowledge Library backup work. Most of `extensions/chrome/`
  appears as deleted in the diff only because this branch stores the extension
  at the root instead.

## Classification summary

| Category | Paths / areas | Decision |
| --- | --- | --- |
| **Retain (this branch only)** | `manifest.json`, `src/**`, `tests/*.test.js`, `service/**`, `agent/trust5-scan.mjs`, `agent/trust5-engineer.mjs`, local `tools/make-icons.mjs`, new docs | Keep. This is the working Trust5 extension and local service used by this branch. |
| **Port from main (missing here)** | `tools/trust5-companion/**` (server, queue store, PC scan, network scanner, signed self-update, tests, PowerShell scripts, docs) | **Ported in this pass** to `tools/trust5-companion/`. 28 tests passed. |
| **Port from main (still missing)** | `extensions/chrome/src/**` React UI and webpack build; `extensions/chrome/tools/**`; `extensions/chrome/tests/**`; `tools/github-builder/**`; `tools/live-voice-server/**`; `.github/workflows/**`; encrypted profile/Knowledge Library backup modules | Not ported. They depend on the React/webpack tree and another extension layout. Do not merge blindly into the vanilla root extension. Review as separate features (encrypted profile backup, Knowledge Library, live voice helper, GitHub builder). |
| **Duplicate / same purpose** | Root `src/background`, `src/common`, `src/sidepanel`, `src/options` vs main `extensions/chrome/src/background`, `src/chat`, `src/options`, `src/copilot`; root `service/` vs main profile backup; root `agent/trust5-scan.mjs` vs Companion PC/network scan | Treat root `src/` as the primary extension here and main's React extension as a separate implementation. Reuse individual pure modules or tests only after checking their build and APIs. Companion scan is the richer local PC/network path. |
| **Superseded / do not port** | `Trust5-Chrome-v0.2.0.zip`–`v0.4.0.zip`, `t5part.*`, `trust5.patch.b64`, `trust5-v0.10.0`–`v0.13.0` ZIPs (release snapshots), `docs/arena-main-file-diff.txt` "D" entries caused by the layout difference | Keep archives only as history. Do not build from old ZIPs or describe them as the Arena build. |
| **Main-only docs to read, not overwrite** | `docs/V099_INTEGRATION_AUDIT.md`, `docs/companion-api-contract.md`, `docs/INSTALL_WINDOWS.md`, `docs/TRUST5_ASSISTANT_PRODUCT_ROADMAP.md`, `docs/FEATURE_PARITY.md` | Reference only. This branch keeps its own docs set. |

## File-level actions taken

- Added `tools/trust5-companion/` from the main-line platform build (same
  repository, same MIT licence). No third-party code.
- Generated `docs/arena-main-file-diff.txt` (276 paths: 114 added here, 159
  absent here, 3 modified) and `docs/arena-main-commits.txt` (10 commits).
- Added the Trust5 Cloud local prototype under `service/cloud-*.mjs`, with
  tests in `tests/cloud.test.js`.

## Remaining work from this comparison

1. Review main's encrypted profile backup and Knowledge Library code for porting
   into the root extension's own backup format (do not copy secrets in plaintext).
2. Decide whether the React extension or the vanilla extension is the long-term
   product before merging UI code across layouts.
3. Review main-only tests (`extensions/chrome/tests/*.cjs`) for cases worth
   porting to root tests.
4. The 74-commit Arena history mentioned in the mission is not present in this
   clone. Fetch or supply that branch to do the requested 74-commit audit.
