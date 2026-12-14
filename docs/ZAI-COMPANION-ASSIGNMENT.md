# Z.ai implementation assignment: Windows Companion execution and screen vision

Work ONLY on branch `zai/always-on-companion`. Do not push to `main`, do not change the Trust5 brand/UI, and do not touch account credentials or secrets. Commit your work and open a pull request into main when ready.

## Current foundation on main
- `tools/trust5-companion/` contains a Node.js localhost-only HTTP service, durable JSON queue, idempotent task creation, pause/resume/cancel/stop-all, Windows logon scheduled-task installer, bearer-token generation, and an API contract at `docs/companion-api-contract.md`.
- The Chrome extension stores local work tasks and exposes Chat / Build / 24/7 Work queue UI.
- The Companion currently persists and manages tasks but DOES NOT execute AI work. Do not claim it does.

## Priority 1 — real Companion execution architecture
1. Inspect the existing extension, queue and companion code before changing anything.
2. Design and implement an executor interface with explicit states: accepted, queued, planning, executing, awaiting_approval, paused, completed, failed, cancelled.
3. Implement a bounded worker loop with single-instance lock, heartbeat, restart recovery, max task duration, bounded retries/backoff, pause/cancel checks between steps, and append-only audit logs.
4. Do not execute arbitrary shell commands from model output or webpage content. Use a strict allowlist of tools. Require approval for writes, file deletion, messages, publishing, purchases, account/security changes and other consequential actions.
5. Never mark a task completed until a real executor returns success and verifies its output. If no AI provider/executor is configured, show blocked/waiting-for-provider rather than fake progress.
6. Make stop-all work immediately and persist its state.
7. Add tests for crash recovery, duplicate submissions, stale locks, retry caps, cancellation, approval gates, and concurrent worker protection.

## Priority 2 — Chrome integration
1. Add a Companion connection panel/status indicator and explicit pairing UX.
2. Integrate health, task sync, pause/resume/cancel, stop-all, polling or SSE.
3. Use only 127.0.0.1, authenticated requests, strict extension-origin validation and timeouts. Never expose the port to LAN.
4. Do not put tokens in content scripts, logs, webpages or repository files.
5. Do not claim the Companion is online unless a live health check succeeds.

## Priority 3 — user-controlled screen vision
1. Implement an explicit user-started capture session using supported Windows APIs/browser capture APIs; visible active indicator and obvious stop button.
2. No hidden/background capture, no capture before consent, no upload to cloud without a separate explicit choice.
3. Minimize/blur sensitive regions where feasible and avoid saving screenshots by default.
4. Add tests for consent/session lifecycle and stop behavior. Document platform limitations.

## Deliverables
- Small, reviewable commits on `zai/always-on-companion`.
- Tests and build results.
- A PR into main with exact implemented/not-implemented list, security notes and setup instructions.
- Do not overwrite the current branch or main. Preserve existing extension features and Trust5 styling.
