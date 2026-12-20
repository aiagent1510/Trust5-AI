# Trust5 Companion update, scan, desktop and secret controls

## Windows Companion setup

1. Extract the complete Trust5 release ZIP.
2. Run `install-startup.ps1` from the extracted `tools/trust5-companion` folder.
3. The setup copies the Companion to `%LOCALAPPDATA%\Trust5\Companion` and the extension to `%LOCALAPPDATA%\Trust5\Chrome-Extension`. When it pauses, open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, select the displayed `Chrome-Extension` folder, and copy the 32-character Trust5 extension ID.
4. Paste that ID into the setup window. The script stores the pairing token and extension ID in `companion-config.dpapi` using Windows DPAPI CurrentUser encryption, applies a current-user-only ACL, safely migrates any legacy plaintext config, registers and starts the scheduled task, and checks the local health endpoint.
5. Copy the displayed pairing token into Trust5 > Options > Privacy & keys > Local companion pairing token. Then use Test connection in Windows Companion settings.

The updater replaces the same stable Companion and Chrome extension folders used by the scheduled task and Chrome. The configuration file is read directly by the Companion, so Task Scheduler does not depend on a stale inherited environment block. The setup script uses .NET Framework-compatible random-number generation for Windows PowerShell 5.1. Keep the pairing token private.

## Authenticated local endpoints

- `GET /v1/system/scan`: read-only local CPU, memory, OS, uptime and network-interface inventory.
- `GET /v1/desktop/actions`: list the allowlisted Windows desktop actions.
- `POST /v1/desktop/actions`: run one allowlisted desktop action. Consequential actions need `confirmed: true`.
- `GET /v1/secrets`: list secret names in the Windows DPAPI vault.
- `PUT /v1/secrets/:name`: encrypt and store a secret value with Windows DPAPI (`CurrentUser`).
- `GET /v1/secrets/:name`: decrypt and return a stored secret to the authenticated extension.
- `DELETE /v1/secrets/:name`: remove a stored secret.
- `GET /v1/tasks`: list queued tasks and their results.
- `POST /v1/tasks`: queue a task. A task with a validated `action` runs through the task executor; text-only tasks stay queued until an action is attached.
- `POST /v1/tasks/:id/action`: attach one confirmed allowlisted desktop action, or an ordered plan of 1 to 3 confirmed actions as `{ "steps": [ ... ] }`, to a queued or paused task. A task can accept one action or plan, and it cannot be replaced.
- `POST /v1/tasks/:id/pause|resume|cancel`: control a task.
- `POST /v1/stop-all`: pause queued and running tasks.
- `GET /v1/updates/check?channel=stable|beta`: stable/beta release check.
- `GET /v1/updates/status`: last updater state.
- `POST /v1/updates/install?channel=stable|beta`: starts the Windows updater after checking for an available release.
- `GET /v1/network/hosts`: list explicitly paired SSH aliases.
- `POST /v1/network/hosts`: verify SSH access and pair an alias.
- `DELETE /v1/network/hosts/:alias`: unpair a host.
- `POST /v1/network/scan`: scan only paired aliases.

## Controlled Windows desktop actions

The Companion accepts only these action types:

| Action | What it does | Confirmation |
| --- | --- | --- |
| `desktop.list_windows` | Lists visible top-level window titles, processes and PIDs. | No |
| `desktop.focus_window` | Brings a window to the front by numeric PID. | Yes |
| `desktop.open_app` | Opens Notepad, Calculator, Paint or File Explorer. | Yes |
| `desktop.open_folder` | Opens the user's Documents, Downloads or Desktop folder. | Yes |
| `desktop.open_url` | Opens one credential-free HTTP or HTTPS address. | Yes |
| `desktop.lock_screen` | Locks the current Windows session. | Yes |

Each run is written to `desktop-actions.log` in the Companion data folder. The API rejects arbitrary shell commands, file URLs and unconfirmed consequential actions. Desktop control is an allowlist, not full keyboard and mouse automation.

In Trust5 settings, **Work task desktop actions** lists queued tasks. **Plan action** asks the active model to propose a plan of 1 to 3 allowlisted actions for a queued task. Trust5 discards unexpected fields, rejects unsupported types and shows every step before you approve it. **Run on PC** asks for confirmation, adds `confirmed: true` to each step and sends the plan to `POST /v1/tasks/:id/action`. The Companion runs the steps in order and stops at the first failure. If no allowlisted plan fits the task, Trust5 explains that and runs nothing.

## Windows DPAPI secret vault

When `secretVaultEnabled` is on, the extension stores provider API keys in the Companion vault through `/v1/secrets` and removes them from Chrome storage. The Companion encrypts the vault file with Windows DPAPI for the current Windows user. In Trust5 settings, use **Protect keys with DPAPI** to move saved provider keys and **Move keys back to Chrome** to reverse the move. If the Companion is offline, vault-only keys are unavailable until it restarts.

The Companion pairing token and MCP server tokens remain in Chrome as bootstrap secrets. The vault protects keys at rest; an authenticated local process can still request a decrypted key while the Companion runs. The vault file is `%LOCALAPPDATA%\Trust5\secrets.dpapi` unless `TRUST5_VAULT_FILE` is set. It is created with current-user file permissions and never stores plaintext values.

## Extension site permissions

The extension asks for access to one website at a time. It has no `<all_urls>` host permission and no static content script. When you press **Browser agent**, send a browser-agent task, or choose **Add current webpage**, Chrome may show a one-site permission prompt. Trust5 then injects its page controller into that tab. The **Site permissions** allowlist adds a second restriction on top of Chrome's site grants. You can revoke a site in Chrome's extension site-access controls. The `debugger` permission remains required for browser control and is disclosed in the Chrome Web Store listing.

## PC and network scan scope

The PC scan is local and read-only. It reports CPU, memory, OS, uptime, network interfaces, logical volumes with size/free space, physical disk model/interface/status, optional Storage module health/operational status and temperature counters, GPU model/driver information, and battery charge/status when Windows reports a battery. Raw SMART/NVMe health logs, GPU temperature/VRAM, and detailed Windows event logs are not yet included.

Network Scan visits only SSH aliases explicitly paired through the authenticated Companion API. Pairing performs a real SSH inventory request before saving the alias. It requires Windows OpenSSH, a configured alias in the current user's SSH config, key-based non-interactive authentication, and a trusted host key already present in `known_hosts`. Scans use a fixed read-only PowerShell inventory command for CPU, memory, OS, volumes, physical disk details, optional storage health/temperature counters, GPU details and battery data, with strict host-key checking, connection timeouts and a bounded output buffer; arbitrary LAN ranges and model-supplied shell commands are never scanned or executed.

## Release packaging and distribution

The `.github/workflows/release-package.yml` workflow creates a release ZIP when a version tag is pushed. Beta tags use a prerelease suffix, for example `v1.2.0-beta.1`; stable tags use plain semantic versions, for example `v1.2.0`. The workflow stamps the Companion version from the tag and keeps the Chrome extension version in Chrome's numeric version format. It validates the built extension files and the root-level ZIP layout before publishing.

The ZIP includes the Companion, the pinned `tools/trust5-companion/release-public-key.pem`, `src/verifyPackageSignature.js`, the Windows updater, `extensions/chrome/manifest.json`, and the built `extensions/chrome/dist/` folder. Branch CI creates an unsigned test artifact only. Tagged releases require:
- `TRUST5_RELEASE_PRIVATE_KEY` for the Ed25519 ZIP signature.
- `TRUST5_WINDOWS_CERT_PFX_BASE64` and `TRUST5_WINDOWS_CERT_PASSWORD` for Authenticode signing of the PowerShell scripts. See `AUTHENTICODE.md`.
- Optional `CHROME_WEBSTORE_EXTENSION_ID`, `CHROME_WEBSTORE_CLIENT_ID`, `CHROME_WEBSTORE_CLIENT_SECRET` and `CHROME_WEBSTORE_REFRESH_TOKEN` for Chrome Web Store upload. See `extensions/chrome/WEBSTORE.md`.

Tagged releases publish the signed ZIP, its detached `.sig` file and `Trust5-Chrome-vX.Y.Z.zip`. No first release tag has been published yet, so the default release feed has no Trust5 package to deliver. The first signed release must be installed manually.

## Tests

`.github/workflows/windows-companion.yml` runs on `windows-latest`:
- Companion Node tests (queue, executor, desktop validation, vault, server routes, updater, network scanner, inventory).
- PowerShell updater validation and real update/rollback tests.
- Real scheduled-task update and rollback.
- Real Windows DPAPI round trip, tamper rejection and delete.
- Self-signed Authenticode signing and tamper detection.

`windows-authenticode.ps1` and `windows-dpapi-vault.ps1` run only on Windows. Linux tests use injected protectors or refuse to claim Windows DPAPI support.
