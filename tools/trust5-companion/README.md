# Trust5 Windows Companion (foundation)

This is the independent Windows-side process for Trust5. It binds only to loopback and stores its queue under the current user's profile using atomic file replacement.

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

## Current scope

- Persistent queue independent of Chrome.
- Idempotent task submission by task ID.
- Pause, resume, cancel and stop-all.
- Localhost-only binding and bearer-token authentication.
- Atomic queue writes and bounded task history.

This first foundation does not yet execute AI tasks, control the desktop, capture the screen or install itself as a Windows service. Those capabilities require the executor, explicit screen-capture permission and an installer/startup integration. Do not expose this port to the LAN.
