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
- Read-only local PC scan: CPU, memory, OS, uptime and network interfaces.
- Paired SSH Network Scan for explicitly authorised machines.
- Signed self-update with stable and beta channels, SHA-256 verification, backup, restart health check and rollback on Windows.

This foundation does not yet execute AI tasks, control the desktop, capture the screen or install itself as a Windows service. Those capabilities require an executor, explicit screen-capture permission and installer/startup integration. Do not expose this port to the LAN.

## Updates

See [UPDATE-AND-SCAN.md](UPDATE-AND-SCAN.md) for release key setup and updater details.

- Release manifests are Ed25519-signed and checked against `update-public-key.pem`.
- Releases are created by `.github/workflows/release-package.yml` from version tags such as `v1.2.0` or `v1.2.0-beta.1`.
- The release workflow stamps the tag version into the Companion and extension before packaging.
- Windows CI runs the updater success, corrupt-download, invalid-layout and health-failure rollback integration tests.
