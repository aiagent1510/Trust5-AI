# Trust5 Windows Companion (foundation)

The Companion is a separate Windows process for persistent Trust5 task storage. It binds only to `127.0.0.1`; never expose port 43127 to your LAN or the public internet.

## Requirements

- Windows 10/11
- Node.js 18 or later
- PowerShell

## Run manually

From this directory in PowerShell:

```powershell
$env:TRUST5_COMPANION_TOKEN = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
node .\src\server.js
```

Keep that PowerShell window open. Health check: `http://127.0.0.1:43127/v1/health`.

In another PowerShell window:

```powershell
$headers = @{ Authorization = "Bearer $env:TRUST5_COMPANION_TOKEN" }
Invoke-RestMethod http://127.0.0.1:43127/v1/tasks -Headers $headers
```

## Install at Windows logon

Run `install-startup.ps1` from PowerShell. It creates a random 256-bit bearer token in the current Windows user's environment and registers a Task Scheduler logon task. Sign out and back in, or start **Trust5 Windows Companion** in Task Scheduler.

The extension includes a Windows Companion pairing panel. During installation, enter the 32-character extension ID shown by `chrome://extensions` so the service can allow only that exact extension origin. Copy the generated token from the Windows user environment into Trust5 Settings > Windows Companion pairing. The scheduled task reads the user environment after the next sign-in. This pairs task storage and controls only; it does not make AI tasks execute in the background. The Companion currently persists and controls queue records only. It does not run an AI model, schedule autonomous task execution, or continue AI work while Chrome is closed.

## Current capabilities

- Persistent, atomic JSON task queue in the current user's profile.
- Idempotent task submission by task ID.
- Pause, resume, cancel and stop-all queue controls.
- Bearer-token authentication for task operations.
- Exact Chrome extension-origin allowlist via `TRUST5_EXTENSION_ID` when configured; browser-origin requests are rejected if no ID is configured.
- Request size limits and regression tests for auth, CORS and route handling.

## Not implemented yet

This foundation does **not** yet execute AI tasks, connect to an AI provider while Chrome is closed, control the Windows desktop, capture the screen, or report completed results into chat. Screen access must remain explicit, visible and user-controlled when added. Do not treat the queue as an autonomous 24/7 worker until those capabilities have been implemented and tested end to end.
