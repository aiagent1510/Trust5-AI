# Trust5 engineering checkpoint — 18 December 2026

## Current deliverable

The local v1.0.1 integration bundle uses the Trust5 v0.9.9 extension source and interface as its product baseline, with the Windows Companion and Live Voice service integrated alongside it. It includes portable encrypted full-profile backup export/import for the supported v0.9.9 backup format.

## Source audit and verification

- Uploaded source archive: `Trust5-v0.9.9.zip` (extracted and inspected in the build workspace).
- v0.9.9 extension tests: 140 passed, 0 failed.
- Existing GitHub repository: `aiagent1510/Trust5-AI`, branch `main`; React extension frontend plus provider router, Windows Companion, knowledge, swarm, voice and build-agent subsystems.
- The local integration bundle has 98 Chrome extension files, 21 Windows Companion source/test files, and the optional Live Voice server. The archive's Chrome `manifest.json` is at its root.
- Local v1.0.1 tests: extension 140/140; Companion 72 passed, 1 Windows-only DPAPI test skipped on Linux, 0 failed; Live Voice 3/3.
- JavaScript syntax, manifest resource paths, options-page ID bindings and ZIP integrity checks passed.
- GitHub PR #28 (portable full-profile backup API) was merged after its Windows Companion and build CI jobs passed. Merge commit: `30c1867ba9cb0639aa207f41835e1a02349fd902`.
- Main-branch README status update: `eca2d2c11e1a0920b6b17b9dbc1826fb52e0c3a7`.

## Important distinction — not yet complete

The GitHub `main` branch still uses its React extension frontend. The complete v0.9.9 interface has not yet been wholesale imported into that React codebase. The local v1.0.1 installer is the combined v0.9.9 UI + Companion + Live Voice package; GitHub main currently contains targeted backend/Scout integrations and the portable profile-backup API. The React frontend does not yet expose the legacy full-profile migration workflow.

The local portable full-profile backup covers the existing v0.9.9 extension export payload. It does not package Companion task queue/checkpoints, staged edit backups or approved workspace directories. Those remain local and must be backed up separately.

## Exact next engineering tasks

1. Build a complete feature inventory from the v0.9.9 source and current GitHub main, mapping every user-visible feature to its implementation and tests.
2. Import the v0.9.9 extension source into a dedicated integration workspace in GitHub without replacing the current React frontend until a verified migration path exists. Preserve both frontends during the transition.
3. Reconcile duplicate provider routers, API-key stores, model profiles, memory systems and agent loops. Define one canonical provider/profile API and a backwards-compatible migration for v0.9.9 data.
4. Wire the portable full-profile backup API into the React settings UI, or keep the v0.9.9 UI as the primary UI until the React UI demonstrably matches its capabilities and design.
5. Unify portable backup/restore for Companion task queue, checkpoints, workspace proposal history and project metadata. Do not copy workspace folders without explicit source/destination selection.
6. Extend the model router to classify and test vision, coding, reasoning, tool use and latency using real, consented provider probes; retain local-only routing unless cloud use is explicitly enabled.
7. Strengthen the swarm into a manager-owned task graph with shared artifacts, dependency handoffs, reviewer feedback and a final acceptance pass.
8. Complete the Windows computer-control UX and test it on Windows 10/11 with explicit session, workspace and action permissions.
9. Bring the knowledge/project library into the primary UI with durable indexing, import/export and clear source citations.
10. Connect Live Voice to the shared conversation/task context, preserving barge-in and explicit desktop session controls; test against a real configured API.
11. Perform a visual review on the user's Windows desktop, full end-to-end tests with their chosen local provider, backup migration tests and an installer upgrade/rollback test.
12. Only then declare the unified platform release-ready and promote the verified integration to GitHub main.

## Release files from this checkpoint

- `Trust5-Chrome-Extension.zip` — standalone Chrome extension; `manifest.json` at archive root.
- `Trust5-Full-Installer.zip` — Chrome extension, Windows Companion, Live Voice service, install script and documentation.
- `Trust5-SHA256SUMS.txt` — SHA256 checksums for both archives.

A headless Chromium screenshot attempt did not complete in this environment. Static DOM/resource checks passed, but a real visual review remains outstanding. The Windows DPAPI test was skipped locally and was exercised by the successful GitHub Windows CI job. No real cloud API smoke test was run because no credentials were supplied.