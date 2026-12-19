# Trust5 Diagnostics, Repair and Recovery

## Required loop
1. Detect: bounded checks for extension, Companion, storage, DPAPI vault, model endpoints, browser permissions, MCP, paired hosts, updates and worker processes.
2. Diagnose: classify failure, gather safe evidence, likely cause and confidence.
3. Plan: list repairs with impact, risk, permissions, downtime and rollback.
4. Approve: automate only low-risk reversible repairs when the user enables that policy; require explicit approval for higher-risk changes.
5. Snapshot: capture reversible state; never log plaintext credentials.
6. Apply: reviewed, allowlisted repair with deadline and cancellation.
7. Verify: rerun failing check and regression tests; command success alone is not proof.
8. Roll back: restore snapshot on verification failure and verify rollback.
9. Learn: store failure signature, remedy, version and evidence as a proposed skill; never silently rewrite policy.

## Initial engine
src/recoveryEngine.cjs is a testable orchestration primitive with injected checks, repairs and journal writer. It produces reports, plans only repairs for failed checks, requires approval for non-low-risk repairs, and rolls back when apply throws.

The Companion now exposes authenticated diagnostics, repair-plan, repair-apply and recovery-journal APIs. Default diagnostics exercise the task store, DPAPI vault and paired-network inventory. The journal is persisted with bounded retention and redaction. Options exposes diagnostics and approval controls.

It is not yet full automatic self-repair. No production repair actions are registered yet; the engine has no speculative shell commands. A real repair catalogue still needs verified snapshots, post-repair checks, Windows-specific repair tests and explicit per-action rollback.

## Policy
- Low risk: restart a failed local worker, refresh stale cache, re-index derived data.
- Medium risk: restore validated config backup, reinstall signed component, rotate scoped session token.
- High risk: Chrome permission changes, firewall/network changes, file deletion, system settings, credentials, SSH trust or production deployments.
- Never execute model-generated shell commands as repairs.
- Preserve pre-repair state and maintain bounded journal.
- Failed rollback is a critical incident: stop repairs and surface a recovery bundle.

## Test matrix
Healthy/degraded checks; timeouts/exceptions; unknown IDs; approval; success; verification failure; rollback success/failure; idempotency; cancellation; journal failure; Windows Task Scheduler recovery; real Chromium extension tests.
