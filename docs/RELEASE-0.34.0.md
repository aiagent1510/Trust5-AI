# Trust5 0.34.0 — live runtime verification and installer runtime wiring

Built and tested on Linux, 21 December 2026. Build output is in `dist/release/` and `dist/website/` (not committed). Rebuild with `node platform/scripts/build-installer.mjs`.

## What changed in 0.34.0

1. **Hugging Face resolver fixed for the live API.** Hugging Face now returns LFS checksums as `lfs.sha256` (older shape `lfs.oid`), and some repositories (for example `Qwen/Qwen2.5-0.5B-Instruct-GGUF`) list file names only in the model API. `platform/src/huggingface.mjs` now accepts both shapes and falls back to `/tree/main?recursive=true` when a GGUF size or SHA-256 is missing. It still refuses any file without a published SHA-256.
2. **Real llama.cpp runtime and real GGUF model verified live.** New opt-in script `platform/tests/live-llama.mjs` runs the production resolver, downloader, runtime supervisor and verifier against real binaries and a real public model. Passed on Linux: `Qwen/Qwen2.5-0.5B-Instruct-GGUF` → `qwen2.5-0.5b-instruct-q4_k_m.gguf` (491,400,032 bytes, SHA-256 verified), real llama.cpp `b13584` Linux build `llama-server`, CPU inference.
3. **Installer now ships llama.cpp and wires the CLI.**
   - `build-installer.mjs` extracts the verified Windows CPU llama.cpp zip into the installer payload at `runtime/llama/llama-server.exe` (plus its DLLs and licences). The installer EXE grew from 21.4 MB to 37.2 MB because the runtime is inside it.
   - `Trust5-Setup.ps1` seeds `desktop\platform.json` with `installDir = <install>\runtime\llama` only when that file does not exist, so the desktop app uses the bundled llama-server without a second runtime download, and upgrades never overwrite existing settings. It creates `bin\trust5.cmd` and adds `bin` to the user PATH once. Uninstall removes `bin`, the PATH entry and the seeded file, and keeps user data unless the user chooses to delete it.
   - NSIS uninstaller now also removes `$INSTDIR\bin`.
4. **Version bumped to 0.34.0** in `package.json`, `package-lock.json`, `manifest.json`, the NSIS default, the Inno script and the setup state.

## Live verification (real network, real processes)

| Check | Result |
|---|---|
| `TRUST5_LIVE=1 node --test platform/tests/hf-integrations-website.test.mjs` | Passed. Live Hugging Face metadata resolved `SoAIHQ/Qwen3.5-4B-GGUF` → `Qwen3.5-4B-Q4_K_M.gguf`, 2,783,447,136 bytes, SHA-256 `2ebe6eb6…cf219`, plus `mmproj-Qwen3.5-4B-f16.gguf`; and `Qwen/Qwen2.5-0.5B-Instruct-GGUF` → Q4_K_M, 491,400,032 bytes, SHA-256 `74a4da8c…a9db`. No model file was downloaded for this check. |
| `TRUST5_LIVE_LLAMA_DIR=/tmp/t5-real node platform/tests/live-llama.mjs` | **PASS.** Resolve (164 ms), download with size + SHA-256 verification (491 MB, 0.55–4.5 s in two runs), start real `llama-server` (1.3 s), verify chat + streaming + JSON + tool calling (4.3 s), crash recovery: killed `llama-server`, it restarted with a new PID and passed all four tests again. Report: `/tmp/t5-real/live-llama-report.json`. |
| GitHub repository reachable (read-only) | `https://github.com/aiagent1510/Trust5-AI` is public. Latest published release is `v1.0.2` with `trust5-windows-companion.zip`. This local platform work is not pushed; no remote is configured here. |
| `node platform/scripts/release.mjs verify --manifest dist/release/manifest.json --public-key dist/release/release-public-key.pem` | `Manifest OK (7 releases, channel stable).` |
| `file dist/release/Trust5-Setup-0.34.0.exe` | `PE32 executable (GUI) Intel 80386 ..., for MS Windows, 8 sections` |
| Installer payload contains `runtime/llama/llama-server.exe` and DLLs | Yes (`dist/build/payload/runtime/llama/llama-server.exe`, listed by the build log). |

## Automated test results (0.34.0)

| Check | Result |
|---|---|
| `TRUST5_LIVE=1 node --test platform/tests/*.test.mjs` | 59 pass, 0 fail, 0 skipped |
| `node platform/tests/desktop-e2e.mjs` (Chromium) | 11 checks pass, 0 page errors |
| `npm test` (root Chrome extension) | 512 pass, 0 fail |
| `node --test src/*.test.cjs` in `tools/trust5-companion` | 142 pass, 0 fail, 1 skipped (143) |
| `node tools/doctor.mjs` | 8 passed, 1 warning, 0 failed |

New tests since 0.33.0: `lfs.sha256` shape, tree API fallback, checksum still refused when neither API has one, opt-in live Hugging Face metadata test, installer `trust5.cmd` + user PATH + seeded `platform.json` + bundled llama payload checks.

## Final deliverables (dist/release)

| Deliverable | File | Size |
|---|---|---|
| Windows installer (real NSIS PE32, bundles Node 22.14.0 + llama.cpp b13584 Windows CPU runtime) | `Trust5-Setup-0.34.0.exe` | 37.2 MB |
| Desktop app package | `Trust5-Desktop-0.34.0.zip` | 31.6 MB |
| CLI package | `Trust5-CLI-0.34.0.zip` | 0.19 MB |
| Companion package | `Trust5-Companion-1.0.2.zip` | 0.13 MB |
| llama.cpp runtime package | `Trust5-llama-runtime-0.34.0.zip` | 26.5 MB |
| Chrome extension package (unpacked source for Web Store) | `Trust5-Chrome-Extension-0.34.0.zip` | 0.55 MB |
| Backend and model metadata packages | `Trust5-Backend-0.34.0.zip`, `Trust5-Models-0.34.0.zip` | 0.09 MB, 0.6 KB |
| Signed manifest, public key, checksums, notes | `manifest.json`, `release-public-key.pem`, `SHA256SUMS.txt`, `RELEASE-NOTES-0.34.0.md` | — |
| Website for trustfive.co.uk | `dist/website/` (with `releases/manifest.json` and public key from the signed build) | — |

Exact checksums: `dist/release/SHA256SUMS.txt`.

## Installation instructions

1. On Windows 10/11 x64, run `Trust5-Setup-0.34.0.exe` (from trustfive.co.uk once the release is published). Windows SmartScreen warns because this build is unsigned.
2. Click Next → Install. Install is per-user in `%LOCALAPPDATA%\Trust5`; no admin password.
3. The installer copies app, Companion, CLI, Chrome bridge and llama.cpp runtime; creates shortcuts; registers HKCU startup; seeds the runtime path; adds `trust5` to your user PATH; runs the per-user setup (Chrome Native Messaging key, pairing secret, Companion start, health check); then opens the Trust5 Setup wizard.
4. In the wizard, accept permissions, review hardware and the recommendation, choose local or cloud, download the model (size + SHA-256 + chat/streaming/JSON/tool tests), connect providers, pair Chrome (Web Store install if missing, open Trust5 once in Chrome), start Companion, optionally scan the private network, run chat and browser-tool tests, finish at Trust5 ready.
5. Uninstall from Windows Settings. Data is kept unless you tick delete; `desktop\platform.json` is always removed so a later install seeds a fresh runtime path.

## Changed files in 0.34.0

- `platform/src/huggingface.mjs` — `lfs.sha256` support and tree API fallback.
- `platform/scripts/build-installer.mjs` — extract verified Windows llama.cpp runtime into payload `runtime/llama`.
- `platform/installer/Trust5-Setup.ps1` — `bin\trust5.cmd`, user PATH registration and removal, seeded `desktop\platform.json` without overwriting, install state version 0.34.0 and `llamaBundled`.
- `platform/installer/Trust5-Setup.nsi` — default version 0.34.0, uninstall removes `bin`.
- `platform/installer/Trust5-Setup.iss`, `platform/src/server.mjs`, `package.json`, `package-lock.json`, `manifest.json` — version 0.34.0.
- `platform/tests/hf-integrations-website.test.mjs` — new HF API shape, tree fallback and opt-in live metadata tests.
- `platform/tests/installer-scripts.test.mjs` — installer runtime/CLI wiring checks.
- `platform/tests/live-llama.mjs` — new opt-in live llama.cpp + GGUF verification script (not run by the unit test glob).
- `docs/RELEASE-0.34.0.md`, `README.md`, `docs/PLATFORM.md`, `docs/CHECKLIST.md`, `docs/DEVELOPMENT_BACKLOG.md`.

## Known blockers (unchanged from 0.33.0)

1. **Code signing certificate** — the EXE is unsigned; SmartScreen will warn until the Trust5 certificate signs it.
2. **Production release signing key** — local manifest uses an ephemeral key in `/tmp`; set `TRUST5_RELEASE_PRIVATE_KEY` in GitHub secrets and ship the matching public key.
3. **Publishing** — no git remote/token here; this branch is not pushed and no GitHub release is published for 0.34.0. The remote latest release is still `v1.0.2` (Companion only). Push, tag, run `platform-release.yml` with `publish=true`; it refuses to overwrite a stable release.
4. **Windows execution** — the installer EXE, PowerShell setup, `.cmd`/`.vbs`, tray icon, PATH change, Native Messaging registry and startup were built and statically tested, not run on a real Windows PC.
5. **Chrome Web Store** — listing, upload, review and `CHROME_STORE_LISTING` in `site.js` need the Trust5 Web Store account.
6. **Full 4B model run** — live model tests used Qwen2.5-0.5B-Instruct Q4_K_M (491 MB) on CPU because this VM has 3 GB RAM. The 2,783,447,136-byte Qwen3.5-4B Q4_K_M file and its vision projector were verified by metadata/SHA-256 only, not loaded or run, and no GPU offload was tested.
7. **Website deployment** — `dist/website/` still needs uploading to trustfive.co.uk together with the signed `releases/` files and the installer EXE.
