# Trust5 platform completion loop

This is an active engineering checklist, not a declaration that Trust5 is finished. Each item is checked against source, automated tests, builds, and where possible an actual supported runtime before being marked complete. External inputs such as a missing v0.9.9 ZIP and Windows-only tests remain explicit blockers.

## Ordered backlog

1. **Connect Platform Companion tasks and controls to the extension** — COMPLETE. Legacy mode remains available; task IDs/modes/actions are adapted. Automated adapter tests and extension build pass.
2. **Connect Platform workspace review and safe project checks** — COMPLETE. Root selection, bounded browsing, read, staged proposal lifecycle, guarded rollback and explicit confirmation before fixed checks. Model tool calls cannot execute project scripts directly. Automated tests pass; real Windows/Chrome use not yet tested.
3. **Connect the Platform Companion DPAPI profile vault to Settings** — IMPLEMENTED; Windows acceptance remains unverified. Settings can back up/restore saved preferences and provider keys, excludes the local Companion token/endpoint, validates known schema keys, asks before restore, and rolls back local writes if a storage write fails. The built-in DPAPI test is skipped on this non-Windows host, so do not mark the full acceptance gate complete until tested on Windows.
4. **Publish and validate a Windows Companion bundle** — PORTABLE SOURCE BUNDLE IMPLEMENTED; Windows install/upgrade acceptance is still TODO. A reproducible ZIP contains only the runtime source, package metadata, README, and startup/uninstall scripts; it is explicitly not a signed MSI or bundled Node installer. Validate PowerShell installation, restart recovery, permissions and upgrade behavior on Windows.
5. **Project-aware coding workflow** — TODO. Verify Build prompts can stage multi-file proposals, review complete changes, explicitly approve, then run confirmed test/build checks and recover after process restart.
6. **Profile durability and portable migration** — TODO. Cover projects, memory, chats and knowledge, backup format migrations, export/import, duplicate/conflict handling and reinstall restore. DPAPI is same-Windows-user protection, not cross-device portability.
7. **Provider/model engineering routing** — TODO. Add explicit engineering model profiles, endpoint health/capability probes, bounded fallback and usage/cost reporting; test using mocks plus real local providers only when available.
8. **GitHub development workflow** — TODO. Validate the manual bounded builder end-to-end on a test branch, verify permissions, tests, artifact and PR; never auto-merge/deploy.
9. **Voice and desktop integration** — TODO. Test auth, lifecycle, interruption, Stop/Stop All, explicit desktop sessions and permission revocation on Windows/Chrome. Keep local ASR/TTS and true speech-to-speech claims distinct.
10. **Release hardening** — TODO. Automated manifest-reference checks, archive extraction, clean install/upgrade, SHA256, reproducible package, current README/migration/release notes; run Chrome and Windows smoke tests before calling a release installable.

## Loop protocol

For each iteration: select the highest-priority unblocked item; inspect current call sites and data contracts; implement the smallest safe vertical slice; add regression tests for both the normal path and failure/rollback; run focused tests, full extension tests and relevant backend tests; build and inspect/package when UI or release files change; inspect `git diff --check` and complete diff; commit to the active branch; update this checklist with what was verified and what remains. Do not merge `main` wholesale, overwrite a known-good artifact before verification, or claim unavailable platform testing.
