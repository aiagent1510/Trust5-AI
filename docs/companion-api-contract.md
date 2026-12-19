# Trust5 Companion API contract

Status: proposed integration contract for the Windows Companion and Chrome extension.

The Companion is the persistent runtime. The Manifest V3 extension is the user interface and must not pretend that a queued task is running until the Companion acknowledges it.

## Local endpoint

- Bind only to loopback: `127.0.0.1`.
- Default port: `43127`.
- API prefix: `/v1`.
- Do not bind to LAN interfaces.
- Require a paired bearer token on every endpoint except the initial pairing handshake.
- Validate the request Origin against the installed Trust5 extension origin; reject ordinary web origins.
- Use JSON responses and explicit error codes.

## Endpoints

### GET /v1/health

Returns:
```json
{
  "ok": true,
  "service": "trust5-companion",
  "version": "0.1.0",
  "runtime": "windows",
  "queue": { "queued": 0, "running": 0, "paused": 0, "failed": 0 },
  "capabilities": ["persistent-queue", "task-control"]
}
```

### POST /v1/pair

One-time local pairing handshake. The Companion must require an explicit user action in its own UI or a short-lived pairing code displayed locally. Never accept an unauthenticated request that silently creates a permanent token.

### GET /v1/tasks

Returns tasks known to the Companion, including status, progress, timestamps, attempt count and last error.

### POST /v1/tasks

Accepts a task object with an idempotency key:
```json
{
  "id": "work_xxx",
  "instruction": "User-approved goal",
  "priority": 2,
  "createdAt": 0,
  "approvalPolicy": "ask-for-consequential-actions"
}
```

Repeated submissions with the same task ID must return the existing task and must not start duplicate work.

### POST /v1/tasks/{id}/action

Attach one confirmed, allowlisted desktop action to a queued or paused task:
```json
{
  "type": "desktop.open_app",
  "app": "notepad",
  "confirmed": true
}
```
The action is validated against the same allowlist as `POST /v1/desktop/actions`. A task accepts only one action or one plan; replacing it returns HTTP 409. Only the extension should send this request after the user explicitly confirms the proposed action.

To attach an ordered plan, send `{ "steps": [ ... ] }` with 1 to 3 confirmed allowlisted actions:
```json
{
  "steps": [
    { "type": "desktop.open_app", "app": "notepad", "confirmed": true },
    { "type": "desktop.open_folder", "folder": "downloads", "confirmed": true }
  ]
}
```
The Companion validates every step with the same allowlist and confirmation rules. The task executor runs the steps in order and stops at the first failure with the step number in the task error. `desktop.list_windows` needs no confirmation.

### POST /v1/tasks/{id}/pause
### POST /v1/tasks/{id}/resume
### POST /v1/tasks/{id}/cancel

Each endpoint returns the authoritative updated task. Invalid transitions return HTTP 409 with a machine-readable error.

### GET /v1/events

Optional Server-Sent Events stream for task progress. The extension must reconnect safely and also support polling.

## Task execution safety

- The Companion persists the queue independently of Chrome and recovers it after Windows restarts.
- Bound concurrent work, task duration and retry counts.
- Every task must have a visible status and append-only audit log.
- Pause and cancel must be honoured between execution steps.
- Never execute arbitrary shell commands from an untrusted webpage or model output.
- Require explicit user approval for file deletion, external messages, purchases, account/security changes, publishing or other consequential actions.
- Screen capture is opt-in, visibly active and user-controlled. No covert recording.
- Do not store provider secrets in task logs.
- The Companion must expose a local stop-all control.

## Extension integration rules

- Treat the Companion as unavailable until `GET /v1/health` succeeds.
- The extension's local queue remains a draft/outbox until the Companion acknowledges a task.
- Show distinct states: `Saved locally`, `Sending`, `Accepted by Companion`, `Running`, `Paused`, `Completed`, `Failed`, `Cancelled`.
- Never label queued work as 24/7 execution when the Companion is disconnected.
- Use request timeouts and bounded retries. Do not retry non-idempotent operations without an idempotency key.
- Store the pairing token only in extension local storage and never expose it to content scripts.

This contract is the integration target; it does not claim the Companion implementation already exists.
