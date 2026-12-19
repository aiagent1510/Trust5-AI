# Trust5 Windows Companion

The Trust5 Companion is the local Windows runtime for Trust5. It binds only to loopback (`127.0.0.1`), requires a bearer token, and stores its queue under the current user's profile using atomic file replacement.

## Run locally

Requires Node.js 18 or later.

PowerShell:
```powershell
$env:TRUST5_COMPANION_TOKEN = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
npm start
```

Health: `http://127.0.0.1:43127/v1/health`

Authenticated request example:
```powershell
$headers = @{ Authorization = "Bearer $env:TRUST5_COMPANION_TOKEN" }
Invoke-RestMethod http://127.0.0.1:43127/v1/tasks -Headers $headers
```

## Implemented scope

- Persistent, bounded task queue independent of Chrome.
- Idempotent task submission by task ID.
- Pause, resume, cancel and stop-all.
- Localhost-only binding and bearer-token authentication.
- Atomic queue writes and bounded task history.
- Structured task executor for confirmed desktop actions. Tasks without an action stay queued for a future AI planner.
- Allowlisted Windows desktop actions: list windows, focus a window by PID, open an approved app, open a named user folder, open an HTTP/HTTPS URL, and lock the PC. A task can also run an ordered plan of up to 3 allowlisted actions. No arbitrary shell command is accepted.
- Local audit log of desktop actions at `desktop-actions.log` in the data folder.
- Read-only PC inventory scan and paired-SSH network scan.
- Verified self-update with SHA-256, Ed25519 signature, backup, restart, health check and rollback.
- Windows DPAPI secret vault for provider API keys, exposed through authenticated `/v1/secrets` routes and used by the extension when enabled.
- Authenticode signing for the release PowerShell scripts.

## Important limits

- Desktop control is an allowlist of controlled operations, not full keyboard and mouse automation or screen capture.
- Free-text work tasks do not execute automatically. In Trust5 settings, **Work task desktop actions**, **Plan action** asks the active model for a plan of 1 to 3 allowlisted desktop actions. Trust5 validates every step against the same allowlist, shows all steps to the user and sends the plan to `POST /v1/tasks/:id/action` only after explicit confirmation. The executor runs the steps in order and stops at the first failure. Longer plans and free-form desktop automation are still not built.
- The DPAPI vault protects provider API keys at rest for the current Windows user. The extension pairing token stays in Chrome as a bootstrap secret.
- The Chrome extension has no all-site host permission. It asks Chrome for one-site access when the browser agent is used. The `debugger` permission remains required for browser control and is disclosed in `WEBSTORE.md`.
- The unpacked extension can be staged by the updater, but Chrome Web Store distribution is required for Chrome-managed silent extension updates.

Do not expose port 43127 to the LAN.
