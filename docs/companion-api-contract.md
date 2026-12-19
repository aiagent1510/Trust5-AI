# Trust5 Companion API contract

Status: implemented API contract for the Windows Companion and Chrome extension (v1.0.0 integration).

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
  "version": "1.0.0",
  "runtime": "windows",
  "queue": { "queued": 0, "running": 0, "paused": 0, "failed": 0 },
  "capabilities": ["persistent-queue", "task-control", "portable-aes-gcm-provider-vault"]
}
```

### GET /v1/provider

Returns the configured OpenAI-compatible endpoint/model, whether the worker can start, whether an API key is available and the portable vault status.

### PUT /v1/provider

Saves the endpoint URL, exact model ID and keyless setting. API keys are encrypted in the portable provider vault and are never written to `provider.json`.

### POST /v1/provider/unlock
### POST /v1/provider/lock

Unlocks the portable AES-256-GCM vault with a passphrase or clears the in-memory passphrase.

### POST /v1/providers/models

Queries the configured provider's live `/models` endpoint. Public endpoints must use HTTPS; HTTP is allowed only for local/private-network model servers.

### GET /v1/provider/vault/export
### PUT /v1/provider/vault/import

Exports or imports the encrypted provider-vault payload. The vault is portable between authorised PCs when the same passphrase is known.

### Pairing

There is no unauthenticated `/v1/pair` route. Pairing is completed locally by `install-startup.ps1`, which binds the random bearer token to the exact extension ID in the current Windows user's environment. All subsequent API routes require that bearer token and the matching extension Origin.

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

### POST /v1/tasks/{id}/pause
### POST /v1/tasks/{id}/resume
### POST /v1/tasks/{id}/cancel

Each endpoint returns the authoritative updated task. Invalid transitions return HTTP 409 with a machine-readable error.

### Workspace and desktop endpoints

The Companion also exposes authenticated routes for approved workspace listing/reading, staged file proposals, proposal apply/rollback/discard, fixed maintenance checks, desktop session status/start/stop, allowlisted application launch and bounded desktop actions. Desktop input requires a visible, time-limited session.

### Profile backup

`GET|PUT /v1/profile-backup` reads/writes the Windows DPAPI CurrentUser profile backup. This is separate from the portable provider vault and cannot be moved to another Windows user or PC.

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

The current implementation exposes the routes above. The API remains local-only and requires the paired bearer token and exact extension Origin.
