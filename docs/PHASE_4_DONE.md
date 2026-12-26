# Phase 4 done — Signing, portable zip and release pipeline (source ready; certificate needed for signed release)

## What was built

- `.github/workflows/agent-release.yml` on `windows-latest`:
  - verifies pins online (Node SHA-256 against nodejs.org `SHASUMS256.txt`)
  - runs package tests, root tests and env injection test
  - builds frontend
  - prepares Node sidecar and bundled resources
  - builds `trustfive-bridge.exe` with pinned esbuild + `@yao-pkg/pkg`
  - imports the `.pfx` certificate into the current-user store and sets
    `TRUST5_WINDOWS_CERT_THUMBPRINT`
  - runs `scripts/build-installer.ps1`
  - writes `dist/SHA256SUMS.txt`
  - uploads installer, portable zip and checksums
  - publishes a GitHub Release on tags `agent-v*`
- `scripts/build-installer.ps1`: verify pins, tests, prepare Node, prepare
  resources, build bridge exe, `npm ci` + frontend build, `npx tauri build
  --target x86_64-pc-windows-msvc`, copy NSIS installer, sign installer,
  `TrustFive.exe`, Node sidecar and bridge exe with `signtool` when thumbprint
  is present, then build portable zip. With `TRUST5_REQUIRE_SIGNING=1` it
  fails when no thumbprint exists; otherwise warns about SmartScreen.
- `scripts/build-portable-zip.ps1`: creates
  `dist/TrustFive-Portable-0.1.0.zip` with `TrustFive.exe`, `node.exe`,
  `scanner/`, `vault/`, `bridge/trustfive-bridge.exe`, `bridge` template,
  `install-bridge.cmd`, `uninstall-bridge.cmd`, `start.cmd` and
  `remove-mcp-entries.ps1`. It substitutes the extension id; it fails if the
  placeholder remains.
- Portable scripts:
  - `install-bridge.cmd` writes the manifest with an absolute path and
    registers Chrome, Edge, Brave and Chromium per user.
  - `uninstall-bridge.cmd` removes the four registry keys and keeps the vault.
  - `start.cmd` re-registers when the registry path does not match the current
    folder (portable move fix), then starts TrustFive.exe.
- `scripts/verify-uninstall.ps1` checks the four browser registry keys,
  `HKCU\Software\TrustFive`, `%APPDATA%\TrustFive`, the install folder and
  TrustFive MCP entries.
- Signing secrets documented in `BLOCKERS.md` and `docs/AGENT-README.md`.
- Auto-update channel: GitHub Releases on tags `agent-v*` is the release
  channel; installer and zip names are stable per version. Wire the Tauri
  updater signature only after the certificate and updater key exist.

## How to verify

- `node scripts/verify-pins.mjs --online` → Node sha matches SHASUMS.
- `node --test tests/agent-shell.test.js` → hooks, templates, portable script
  and workflow checks pass.
- On Windows without a certificate: run `scripts/build-installer.ps1`; it
  produces an unsigned installer and portable zip and prints the SmartScreen
  warning.
- On Windows with a certificate: set
  `TRUST5_WINDOWS_CERT_THUMBPRINT` and run the script; confirm every signed
  file with `signtool verify /pa <file>`.
- Run the workflow in signed mode or push tag `agent-v0.1.0`.

## Known limitations / blocked items

- **No signed binaries were produced here.** The certificate is not supplied,
  so the Phase 4 signing, SmartScreen and auto-update signature checks are
  blocked. This is recorded in `BLOCKERS.md`.
- Binaries, NSIS output and portable zip are not produced in this Linux VM
  (scope excludes compiled binaries; no Windows toolchain, cargo or
  `makensis`).
- Auto-update feed signature and Tauri updater plugin are not configured until
  signing keys exist.
- Tag release must not be used until the certificate secrets are saved.

## Manual clean-VM smoke test (per release)

1. Fresh Windows 10 VM with no Node installed.
2. Double-click `TrustFive-Agent-0.1.0-setup.exe`; no UAC prompt.
3. Window opens; consent screen lists roots; select roots; scan runs.
4. Detected providers show masked keys; `%APPDATA%\TrustFive\vault.db` in a
   SQLite browser shows ciphertext only.
5. Install/load the Chrome extension; confirm it shows "Connected to TrustFive"
   and the same providers.
6. Run `scripts/verify-env-injection.ps1` equivalent or use a test script that
   prints `process.env.OPENAI_API_KEY ? "present" : "missing"`.
7. Uninstall; run `scripts/verify-uninstall.ps1`; confirm all checks pass.
8. Reinstall after uninstall and repeat steps 2–5.
9. Confirm `signtool verify /pa` on installer, TrustFive.exe, Node sidecar and
   bridge exe, and SmartScreen does not warn.
