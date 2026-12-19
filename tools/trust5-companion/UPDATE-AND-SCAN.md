# Trust5 Companion update and PC scan

## Windows Companion setup

1. Extract the complete Trust5 release ZIP.
2. Run `install-startup.ps1` from the extracted `tools/trust5-companion` folder.
3. The setup copies the Companion to `%LOCALAPPDATA%\\Trust5\\Companion` and the extension to `%LOCALAPPDATA%\\Trust5\\Chrome-Extension`. When it pauses, open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, select the displayed `Chrome-Extension` folder, and copy the 32-character Trust5 extension ID.
4. Paste that ID into the setup window. The script stores the pairing token and extension ID in `companion-config.dpapi` using Windows native DPAPI CurrentUser encryption through `Dpapi-Config.ps1`, applies a current-user-only ACL, migrates and removes an older plaintext config only after encryption succeeds, registers and starts the scheduled task, and checks the local health endpoint.
5. Copy the displayed pairing token into Trust5 > Options > Privacy & keys > Local companion pairing token. Then use Test connection in Windows Companion settings.

The updater replaces the same stable Companion and Chrome extension folders used by the scheduled task and Chrome. The configuration file is read directly by the Companion, so Task Scheduler does not depend on a stale inherited environment block. The setup script uses .NET Framework-compatible random-number generation for Windows PowerShell 5.1. Keep the displayed pairing token private.

## Authenticated local endpoints

- `GET /v1/system/scan`: read-only local CPU, memory, OS, uptime and network-interface inventory.
- `GET /v1/secrets`: list names of secrets stored in the Windows DPAPI vault (never returns values).
- `GET /v1/secrets/:name`: retrieve one allowlisted provider, profile or MCP credential for the paired extension.
- `PUT /v1/secrets/:name`: store or replace one allowlisted credential in the DPAPI vault.
- `DELETE /v1/secrets/:name`: remove one allowlisted credential from the DPAPI vault.
- `GET /v1/updates/check?channel=stable|beta`: stable/beta release check.
- `GET /v1/updates/status`: last updater state.
- `POST /v1/updates/install?channel=stable|beta`: starts the Windows updater after checking for an available release.
- `GET /v1/network/hosts`: list explicitly paired SSH aliases.
- `POST /v1/network/hosts`: verify SSH access and pair an alias.
- `DELETE /v1/network/hosts/:alias`: unpair a host.
- `POST /v1/network/scan`: scan only paired aliases.

The Companion remains bound to loopback. Provider keys, per-profile credentials and MCP bearer tokens are encrypted at rest in `%LOCALAPPDATA%\\Trust5\\secrets.dpapi` with DPAPI CurrentUser. Secret routes require the paired bearer token and only accept fixed provider names, MCP token maps or namespaced profile credentials. The updater requires the Trust5 Windows Companion scheduled task to be installed and running. It downloads into staging, verifies SHA-256 and the detached Ed25519 publisher signature using the pinned `release-public-key.pem`, then backs up the Companion and unpacked extension, replaces files, restarts the task, and checks `/v1/health`; failure attempts rollback. Custom update feeds must provide both `packageUrl` and `signatureUrl` over HTTPS.

The release workflow signs tagged ZIPs with Ed25519 and publishes a detached `.sig` asset. It ignores unsigned releases. The private signing key must be stored as the GitHub Actions secret `TRUST5_RELEASE_PRIVATE_KEY`; never commit it. The first signed release must be installed manually so existing installations receive the signature verifier and pinned public key.

Chrome Web Store distribution is required for Chrome-managed extension updates. An unpacked extension can be staged by the updater but Chrome may require a manual Reload in `chrome://extensions`.

## PC and network scan scope

The PC scan is local and read-only. It reports CPU, memory, OS, uptime, network interfaces, logical volumes with size/free space, physical disk model/interface/status, optional Storage Reliability Counter wear, power-on hours, read/write error and temperature metrics, GPU model/driver information plus NVIDIA GPU temperature/VRAM via `nvidia-smi` when available, a seven-day bounded System event summary, and battery charge/status when Windows reports a battery. Vendor-specific raw SMART/NVMe logs and full Windows event logs are not included. Storage reliability counters, event summaries and NVIDIA telemetry are best-effort and hardware/driver dependent.

Network Scan visits only SSH aliases explicitly paired through the authenticated Companion API. Pairing performs a real SSH inventory request before saving the alias. It requires Windows OpenSSH, a configured alias in the current user's SSH config, key-based non-interactive authentication, and a trusted host key already present in `known_hosts`. Scans use a fixed read-only PowerShell inventory command for CPU, memory, OS, volumes, physical disk details, optional storage health/temperature counters, GPU details and battery data, with strict host-key checking, connection timeouts and a bounded output buffer; arbitrary LAN ranges and model-supplied shell commands are never scanned or executed.

## Release packaging

The `.github/workflows/release-package.yml` workflow creates a release ZIP when a version tag is pushed. Beta tags use a prerelease suffix, for example `v1.2.0-beta.1`; stable tags use plain semantic versions, for example `v1.2.0`. The workflow stamps the Companion version from the tag and keeps the Chrome extension version in Chrome's numeric version format. It validates the built extension files and the root-level ZIP layout before publishing.

The ZIP includes the Companion, the pinned `tools/trust5-companion/release-public-key.pem`, `src/verifyPackageSignature.js`, the Windows updater, `extensions/chrome/manifest.json`, and the built `extensions/chrome/dist/` folder. Branch CI creates an unsigned test artifact only; tagged releases require the signing secret and publish both the ZIP and detached signature. No first release tag has been published yet, so the default release feed has no Trust5 package to deliver.
