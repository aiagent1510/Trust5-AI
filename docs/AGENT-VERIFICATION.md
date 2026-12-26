# TrustFive Agent verification report

Date: 2026-12-23. Environment: Linux cloud VM, Node v24.22.1. No Windows VM,
no cargo/Rust, no NSIS, no WebView2, no code-signing certificate.

## Checks run and passed

| Check | Result |
| --- | --- |
| `node scripts/verify-pins.mjs --online` | OK: Node 24.22.1 SHA-256 matches nodejs.org `SHASUMS256.txt`; Tauri 2.0.0 pins match `Cargo.toml`, `package.json` and config; extension id matches manifest key, hooks, Rust and bridge config. |
| `node scripts/prepare-node.mjs` | OK: downloaded `node-v24.22.1-win-x64.zip`, verified SHA-256 against lock and `SHASUMS256.txt`, extracted 90 MB `node.exe` into the Tauri binaries path. Output was removed after the test to keep the workspace source-only. |
| `node scripts/prepare-resources.mjs` | OK: scanner, vault, bridge and brand assets copied into the Tauri resource tree; relative runtime imports resolve. |
| `node scripts/build-bridge-exe.mjs` | OK: esbuild 0.28.2 bundled the bridge; `@yao-pkg/pkg` 6.27.0 produced `trustfive-bridge.exe` (90 MB) for `node24-win-x64`. Output removed after the test. |
| CJS bundle smoke test | Ran the esbuild CommonJS bundle with Node against a temp vault: framed `getProviders` returned `type=providers`, count 1, exit 0. |
| `node --test packages/*/test/*.test.mjs` | **39 pass, 0 fail** (vault 11, scanner 23, bridge 5). |
| `npm test` | **599 pass, 0 fail** (extension tests plus new Agent shell tests). |
| `node --test platform/tests/*.test.mjs` | **94 pass, 0 fail, 1 skipped** (existing v0.49 platform; no regressions). |
| `npm run build --prefix apps/desktop` | OK: plain HTML/CSS/JS and brand tokens copied to `apps/desktop/dist`. |
| `node scripts/verify-env-injection.mjs` | `OPENAI_API_KEY: present`, `ANTHROPIC_API_KEY: missing` using a temp vault; no key value printed. |
| Dev server / preview | Dev server served HTTP 200 on port 3000 with the preview Host header; page shown in the Browser panel. |
| Syntax checks | `node --check` passed for new scripts, frontend `main.js`, extension service worker, options page, auto-scan and native-bridge modules. |

## Not run here (cannot be verified on Linux)

- Rust/Tauri compilation (`cargo tauri build`) and WebView2 window.
- NSIS installer generation and real install/uninstall on clean Windows 10 VM.
- Windows DPAPI `CryptProtectData` / `CryptUnprotectData` on a real profile
  (the Node path is covered by a fake Windows helper test).
- Chrome/Edge/Brave native-messaging registry lookup and real Chrome
  `connectNative` against the installed host.
- `.cmd` / `.ps1` execution (portable scripts, build scripts, uninstall check).
- Signed release, `signtool`, SmartScreen and auto-update signature (blocked
  on certificate secrets).
- Live provider validation calls against real accounts (HTTP is mocked in
  tests).
- Visual review of the Tauri window; only the static page was served.

## Deliverables

- Source tree in this workspace.
- Source archive: `dist/TrustFive-Agent-0.1.0-source.zip` (no secrets, no
  binaries, no generated build output).
- Unsigned/signed installer and portable zip are produced by
  `scripts/build-installer.ps1` or the GitHub Actions workflow on Windows.
