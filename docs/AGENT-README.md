# TrustFive Agent — build and test

TrustFive Agent is the Windows one-installer product in the build
specification. It is separate from the v0.49 Chrome extension and Node desktop
apps; those stay in place and are copied into `apps/extension/` for the Agent.

## Layout

- `apps/desktop` — Tauri v2 shell and plain HTML setup UI.
- `packages/scanner` — Node sidecar scanner and loopback API.
- `packages/vault` — encrypted SQLite vault, DPAPI key, DevAssets adapter.
- `packages/bridge` — Chrome native-messaging host.
- `scripts/` — pin check, Node download, resource copy, bridge exe, installer,
  portable zip, env-injection and uninstall checks.
- `.github/workflows/agent-release.yml` — Windows build, sign and release.
- `docs/AGENT-ARCHITECTURE.md`, `docs/PHASE_0_DONE.md` … `PHASE_4_DONE.md`.
- `docs/AGENT-VERIFICATION.md` — what was checked here and what needs Windows.

## Checks that run on Linux/macOS

```bash
node scripts/verify-pins.mjs
node scripts/prepare-node.mjs --check
node scripts/prepare-resources.mjs
node --test packages/*/test/*.test.mjs   # 39 tests
npm test                                 # extension + Agent shell tests
npm run build --prefix apps/desktop      # plain HTML dist
node scripts/verify-env-injection.mjs OPENAI_API_KEY --data-dir <dir>
```

## Build on Windows

Requirements: Node 24.22.1, Rust stable with the MSVC toolchain, WebView2
(runtime on Windows 10/11), and `npm ci` access.

```powershell
node scripts/verify-pins.mjs --online
node scripts/prepare-node.mjs
node scripts/prepare-resources.mjs
node scripts/build-bridge-exe.mjs
npm ci --prefix apps/desktop
./scripts/build-installer.ps1 -SkipTests
```

The script runs `npx tauri build --target x86_64-pc-windows-msvc`, copies the
NSIS installer to `dist\TrustFive-Agent-0.1.0-setup.exe`, signs when
`TRUST5_WINDOWS_CERT_THUMBPRINT` is set, and builds
`dist\TrustFive-Portable-0.1.0.zip`. Without a thumbprint it prints a
SmartScreen warning. With `TRUST5_REQUIRE_SIGNING=1` it fails instead.

### Signing secrets for GitHub Actions

| Secret | Value |
| --- | --- |
| `WINDOWS_CERTIFICATE_BASE64` | base64 of the code-signing `.pfx` |
| `WINDOWS_CERTIFICATE_PASSWORD` | password for the `.pfx` |

Never commit certificate material. Tag `agent-v0.1.0` publishes the signed
installer and portable zip to GitHub Releases.

## Extension ID

The fixed development ID is `ffbhpfbnjblaomhnaokegekcbaglbolb`, derived from
the `key` field in `manifest.json`. To use a Chrome Web Store build, replace
the key and ID consistently in:

- `manifest.json` and `apps/extension/manifest.json`
- `versions.lock.json` (`extensionId`)
- `packages/bridge/src/config.js` (`DEFAULT_EXTENSION_ID`)
- `apps/desktop/src-tauri/src/lib.rs` (`EXPECTED_EXTENSION_ID`)
- `apps/desktop/src-tauri/windows/hooks.nsh` (`TF_EXT_ID`)

`node scripts/verify-pins.mjs` fails if these drift.

## Uninstall verification

After running the uninstaller on Windows:

```powershell
./scripts/verify-uninstall.ps1
```

It checks Chrome, Edge, Brave and Chromium native-host registry keys,
`HKCU\Software\TrustFive`, `%APPDATA%\TrustFive`, the install folder and
TrustFive MCP entries.

## Known limits

- The Rust/Tauri code was not compiled in the Linux build VM (no cargo,
  WebView2 or Windows SDK). It needs a Windows build to verify.
- Real Windows DPAPI, `.cmd`/`.ps1` execution, native-messaging registry
  lookup and NSIS output were not run here.
- Kunji is unavailable; the scanner is regex-only and logs
  `kunji_unavailable` once per scan.
- Signed release and SmartScreen are blocked on the code-signing certificate.
- The old v0.49 JSON vault is not imported into the new SQLite vault; re-scan.
