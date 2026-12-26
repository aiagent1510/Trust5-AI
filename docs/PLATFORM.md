# Trust5 platform (v0.36.0)

The platform layer adds a Trust5 desktop app, a llama.cpp local AI runtime,
secure credential storage, provider and network discovery, signed updates, a
setup wizard, a Windows installer and a release pipeline. It lives in
`platform/` and adds no npm dependencies.

## What is in the box

| Part | Where | Status |
| --- | --- | --- |
| Hardware detection (Windows/Linux/macOS) | `platform/src/hardware.mjs` | Unit tested on Linux with fixtures; real Windows probe is read-only PowerShell and was not run here |
| Model catalogue, fit check and recommendation | `platform/src/models.mjs` | Unit tested. Sizes and SHA-256 come from the Hugging Face repo listing for `SoAIHQ/Qwen3.5-4B-GGUF` (21 Dec 2026) |
| Resumable, checksum-verified download | `platform/src/download.mjs` | Tested with a real local HTTP server (range resume, pause, checksum failure, size failure) |
| DPAPI credential store | `platform/src/credentials.mjs` | Encryption, masking and at-rest checks tested with a fake protector; PowerShell DPAPI call tested with a fake exec only, not run on Windows |
| llama.cpp runtime manager | `platform/src/llama.mjs` | Asset selection and tamper test unit-tested; install, start, health, config change, crash restart and stop tested with a real fake `llama-server` process. Real llama.cpp binary not downloaded here |
| Local AI tests | `platform/src/verify-runtime.mjs` | Chat, streaming, JSON, tools and vision tested against a fake OpenAI-compatible server, including failure cases |
| Provider/model registry and routing | `platform/src/registry.mjs`, `platform/src/router.mjs` | Unit tested: dedupe, capabilities, selection, health, fallback, no retry after a partial stream |
| API/provider discovery | `platform/src/api-discovery.mjs` | Unit tested with fixtures and fake provider replies; browser stores and password databases skipped; secrets masked and never returned |
| Private network discovery and authorised SSH | `platform/src/network-discovery.mjs` | Unit tested with a fake probe and fake SSH runner; real LAN scan and real SSH not run here |
| Signed release manifest | `platform/src/release-manifest.mjs` | Unit tested with real Ed25519 keys: signing, tamper refusal, channels, minimum version, immutable stable releases, checksum and signature checks |
| Update centre | `platform/src/update-centre.mjs` | Tested: update, rollback on failed health check, data preservation, bad manifest refusal, Chrome Web Store state |
| Setup wizard engine | `platform/src/installer.mjs` | Tested: 14 steps, failure + retry, cancel + resume, restart recovery |
| Desktop server and UI | `platform/src/server.mjs`, `platform/desktop/` | Server routes tested over real HTTP with auth, origin checks, streaming chat, masked keys. Real Chromium E2E clicked through the UI: sign-in, Local AI start + verify, streaming chat, 14-step wizard, providers, update centre, diagnostics, settings, logs, narrow viewport; 9 checks passed, 0 page errors |
| CLI | `platform/bin/trust5.mjs` | `hardware`, `models`, `doctor`, `serve`, `setup`, `runtime`, `chat`, `discover`, `update`, `manifest-sign` |
| Windows setup | `platform/installer/Trust5-Setup.ps1`, `Trust5-Setup.cmd` | Statically checked only; not run on Windows here |
| Tray icon and desktop shortcut | `platform/installer/Trust5-Tray.ps1`, `Trust5-Desktop.cmd`, VBS launchers | Statically checked only |
| Windows installer EXE | `platform/installer/Trust5-Setup.iss` | Inno Setup script checked statically; EXE is built by the release workflow on `windows-latest` |
| Release pipeline | `.github/workflows/platform-release.yml`, `platform/scripts/release.mjs` | Release helper commands (`keygen`, `metadata`, `manifest`, `verify`, `verify-artifacts`, `checksums`) run locally; workflow not run on GitHub here |

## Install on Windows

### Option A — one installer (recommended)

1. Get `Trust5-Setup-<version>.exe` from the Trust5 GitHub Releases page.
   (The EXE is produced by the release workflow. It is not built in this
   Linux environment because Inno Setup and the signing keys are not here.)
2. Run it. Accept the Windows prompt if one appears. Installation is per-user
   in `%LOCALAPPDATA%\Trust5`; no admin rights are needed.
3. Trust5 installs the desktop app, Companion, helper, CLI files and startup
   entries, starts the Companion, checks health and opens Trust5 Desktop.
4. In Trust5 Desktop, open **Setup wizard** and choose Local, Free cloud or
   Hybrid. The wizard downloads llama.cpp and the recommended model with
   checksum checks.
5. Chrome: install Trust5 from the official Chrome Web Store page when it is
   published, or use the starter ZIP and one-time **Load unpacked**. Chrome
   does not allow silent extension installation. After Chrome loads the
   extension, open Trust5 once; it pairs with this PC automatically.

### Option B — from a checkout or starter folder

```powershell
# No admin rights needed. Downloads portable Node.js 22.14.0 if Node 22.5+ is missing.
powershell -ExecutionPolicy Bypass -File platform\installer\Trust5-Setup.ps1
```

Uninstall (keeps your data):

```powershell
powershell -ExecutionPolicy Bypass -File "%LOCALAPPDATA%\Trust5\platform\installer\Trust5-Setup.ps1" -Uninstall
```

Add `-PurgeData` to remove local data as well.

### Run the desktop app without installing

```powershell
node platform\bin\trust5.mjs serve
```

The desktop server binds to `127.0.0.1:47810` only and prints a signed-in
link that contains a local secret. Do not share that link.

## Local AI

- Engine: `llama.cpp` `llama-server` (not Ollama; Ollama is only detected as
  an optional service during network discovery).
- Default model: `SoAIHQ/Qwen3.5-4B-GGUF`, `Qwen3.5-4B-Q4_K_M.gguf`,
  2,783,447,136 bytes, SHA-256
  `2ebe6eb67cb92adeffc7073c48dd4e3baf79465ac650793dc751cad2b29cf219`.
- Strong GPU choice: `Qwen3.5-4B-Q8_0.gguf`, 4,610,580,288 bytes, SHA-256
  `5b25856e42534b000b5e06d7cfc10c756931f4dc66a4ca6ef08d835bd233a833`.
- Vision projector (downloaded only when vision is selected):
  `mmproj-Qwen3.5-4B-f16.gguf`, 672,423,488 bytes, SHA-256
  `659b59dd44b73b1cd34af6cc424669484b06dc80f4340adf8ea84ad776eef813`.
- OpenAI-compatible API at `http://127.0.0.1:47801/v1` (port configurable).
- Checks before "ready": chat, streaming, JSON, function/tool calling, and
  vision only when a projector is selected.

## Routing and the model shown in the UI

The selected provider and model are stored in the central registry
(`platform/registry.json` in the desktop data folder). Chat uses the selected
model when it is enabled, healthy, has a key and supports the requested
capabilities. Otherwise it routes to the best valid alternative. Fallback
happens only before any text is streamed to the user; a partial stream is
never retried.

## Security rules

- All desktop API routes need the per-install token; foreign origins are
  refused; files outside the UI folder are refused.
- Secrets are encrypted with Windows DPAPI before they touch disk. Lists show
  masks and fingerprints only. Logs are redacted.
- Discovery reads only environment variables, approved folders and specific
  config file names. It never reads browser password stores or password
  databases, and it never returns a raw key.
- Network discovery only probes private RFC1918 networks on this PC, finds
  open ports without logging in, and needs explicit authorisation before an
  SSH hostname test. SSH commands are allowlisted for inventory only.
- Update downloads must be https (http only for localhost), the manifest and
  each artifact are checked against Ed25519 signatures and SHA-256, and the
  update adapter refuses folders that overlap user data.

## Updates and Chrome

- The update centre shows desktop, Companion, llama.cpp, Chrome extension,
  backend and models with installed and available versions.
- **Update all** updates every component Trust5 is authorised to update.
- The Chrome extension is never downloaded or replaced by Trust5. The
  centre shows its state, including "Chrome is waiting to update", and offers
  an Open Chrome Web Store button.
- Stable releases cannot be overwritten; beta and dev use separate channels.
- A failed update restores the backup and reports rolled back.

## Test report (run on Linux, 21 December 2026)

```
node --test platform/tests/*.test.mjs    → 47 tests, 47 pass, 0 fail
platform/tests/desktop-e2e.mjs (Chromium) → 9 checks passed, 0 page errors
npm test (root extension)                → 512 tests, 512 pass, 0 fail
Companion: node --test src/*.test.cjs    → 142 pass, 0 fail (1 skipped)
node tools/doctor.mjs                    → 8 passed, 1 warning (optional local service not running), 0 failed
```

What the platform tests really ran:

- Real HTTP server for downloads (range resume, pause, checksum/size fail).
- Real fake `llama-server` process (Node script) started, health-checked,
  stopped, restarted on a port change, and restarted after `SIGKILL`.
- Real HTTP server for the desktop API: 401/403 checks, cookie sign-in,
  provider add/test/select, masked credentials on disk, streaming and
  non-streaming chat, discovery, network authorisation, runtime verify,
  wizard, update centre routes, diagnostics, settings.
- Real Chromium browser against the running desktop server and fake
  llama-server: signed-in page, Local AI start and all four runtime tests, a
  streamed chat answer, the 14-step wizard, providers, Update centre, Chrome
  Web Store state, diagnostics, settings save, logs and a narrow viewport,
  with a strict CSP and zero page errors.
- Real Ed25519 key generation, manifest signing and verification, artifact
  checksum/signature checks, update apply, rollback, data preservation.
- Real ZIP build/extract for the runtime package and update artifacts.

What was NOT run here (see "Limitations"):

- `Trust5-Setup.exe`, the `.ps1`/`.cmd`/`.vbs`/tray scripts on Windows.
- The real llama.cpp `llama-server` binary and real model download (2.8 GB).
- Real provider API keys and live provider calls.
- A real LAN scan or real SSH login.
- Chrome Web Store install/update and extension upload.
- Real release signing keys and GitHub release publishing.

## User-facing limitations

1. **Windows installer EXE** needs the GitHub Actions workflow on a Windows
   runner (or Inno Setup 6 installed locally). This Linux workspace cannot
   compile or sign a Windows EXE.
2. **Signing keys are not included.** Add `TRUST5_RELEASE_PRIVATE_KEY`
   (Ed25519 private key PEM) as a repository secret. Until then updates
   cannot be published from CI and the update centre has no trusted manifest.
3. **Chrome extension distribution** needs a Chrome Web Store listing.
   Chrome does not allow silent install from a desktop installer. Unpacked
   installs need one Reload/Load unpacked click after an update.
4. **Node.js** is a runtime dependency. The installer downloads portable
   Node.js 22.14.0 (x64/arm64) with SHA-256 verification when Node 22.5+ is
   not present. This download was not run here.
5. **llama.cpp runtime** is downloaded from the upstream `ggml-org/llama.cpp`
   GitHub release at setup time. The CPU Windows package is used for CPU
   PCs; CUDA builds are selected when an NVIDIA GPU is detected.
6. **Model licence** for Qwen3.5 4B is set by the model publisher on Hugging
   Face. Check the model card before redistribution.
7. **Desktop shell** is a local loopback web app shown in an Edge/Chrome
   app-mode window with a Windows tray icon, not an Electron bundle.
8. **Linux/macOS** use an owner-only credentials file, not DPAPI. Windows
   uses DPAPI.

## Files changed or added in v0.32.0

- `platform/src/`: `hardware.mjs`, `models.mjs`, `download.mjs`,
  `credentials.mjs`, `llama.mjs`, `verify-runtime.mjs`, `registry.mjs`,
  `router.mjs`, `api-discovery.mjs`, `network-discovery.mjs`,
  `release-manifest.mjs`, `update-centre.mjs`, `installer.mjs`, `server.mjs`,
  `discovery-facade.mjs`
- `platform/desktop/`: `index.html`, `app.js`, `style.css`
- `platform/bin/trust5.mjs`, `platform/scripts/release.mjs`
- `platform/installer/`: `Trust5-Setup.ps1`, `Trust5-Setup.cmd`,
  `Trust5-Setup.iss`, `Trust5-Desktop.cmd`, `Run-Trust5-Desktop.vbs`,
  `Trust5-Tray.ps1`, `Run-Trust5-Tray.vbs`
- `platform/tests/`: `desktop-e2e.mjs`, `hardware-models.test.mjs`,
  `download-credentials.test.mjs`, `llama-verify.test.mjs`,
  `registry-router.test.mjs`, `api-network-discovery.test.mjs`,
  `updates.test.mjs`, `installer.test.mjs`, `server.test.mjs`,
  `installer-scripts.test.mjs`, `helpers/fixtures.mjs`
- `.github/workflows/platform-release.yml`
- `docs/PLATFORM.md`, `README.md`, `START-HERE.txt`, `docs/CHECKLIST.md`,
  `docs/DEVELOPMENT_BACKLOG.md`
- `package.json`, `package-lock.json`, `manifest.json` (version 0.32.0)


## v0.33.0 additions

- **Installer:** `platform/installer/Trust5-Setup.nsi` (NSIS 3 MUI2, `RequestExecutionLevel user`, `$LOCALAPPDATA\Trust5`, bundles portable Node, shortcuts, HKCU Run, runs `Trust5-Setup.ps1`, uninstaller asks before deleting user data). `node platform/scripts/build-installer.mjs` builds `dist/release/Trust5-Setup-0.33.0.exe` (real PE32 GUI EXE) plus all packages, a real llama.cpp Windows CPU runtime package, signed manifest, checksums and `dist/website/`. On Linux pass `MAKENSIS=/path/to/makensis`; `dist/` is not committed.
- **Wizard:** 15 screens: `welcome, installs, privacy, hardware, recommendation, mode, download, providers, chrome, companion, network, chat, browser, health, ready`. Handlers receive `context` (used for one-time HF token storage).
- **Hugging Face:** `platform/src/huggingface.mjs` resolves `owner/repo` or links, picks Q4_K_M, requires an LFS SHA-256, records licence/size/hardware, adds the vision projector only when needed, sends a token only in the `Authorization` header, never logs or stores it in files. Custom models are saved to `<dataDir>/custom-models.json` and used by the runtime (`lookupModel`, `setCustomModels`). CLI: `model add-hf <owner/repo> [--file x.gguf]`, `model list`, `model remove-hf <id>`, `integrations detect`.
- **Optional local AI apps:** `platform/src/local-integrations.mjs` probes 47801 (Trust5), 3001 (AnythingLLM, key required), 1337 (Jan), 1234 (LM Studio), 11434 (Ollama); `POST /api/integrations/local/detect` upserts detected apps into the one registry; AnythingLLM without a key is disabled with status `missing` until its key is saved.
- **Website:** `platform/src/website.mjs` (`siteReleaseState`, `buildWebsite`, `scanSiteFolder`) plus `platform/site-source/`. The built folder carries `releases/manifest.json` and `releases/release-public-key.pem` only when the manifest verifies; `site.js` verifies Ed25519 in the browser and hides versions/downloads otherwise.
- **Tests (v0.33.0):** platform 56 pass; desktop E2E 11 checks, 0 page errors; website verified in Chromium; installer EXE and manifest verified. See `docs/RELEASE-0.33.0.md` for deliverables, install steps, matrix, changed files and blockers.


## v0.34.0 additions

- Hugging Face resolver accepts `lfs.sha256` and `lfs.oid` and falls back to the tree API when sizes or checksums are missing; no file without a SHA-256 is downloaded.
- `platform/tests/live-llama.mjs` (opt-in, needs a real llama.cpp binary and internet) verifies resolve → verified download → real `llama-server` start → chat, streaming, JSON, tool calling → crash recovery. Passed live with `Qwen/Qwen2.5-0.5B-Instruct-GGUF` Q4_K_M and llama.cpp b13584 on Linux CPU.
- Installer payload now carries `runtime/llama/llama-server.exe` (Windows CPU build), seeds `desktop\platform.json` only when absent, installs `bin\trust5.cmd` and adds it to the user PATH; uninstall removes them and keeps data. Version 0.34.0. See `docs/RELEASE-0.34.0.md`.


## v0.35.0 additions

- `platform/src/recovery.mjs` — shared `SetupError` with codes, hints, `retryable` and `details.keptPartial`; `classifyFailure`, `classifyRuntimeFailure`, `checkDiskSpace`, `checkMemoryForModel`, `preflightNetwork`, `retryFileOp`, `errorToPayload`.
- `platform/src/download.mjs` — stall timeout (default 90 s) with `.part` kept and Range resume, offline/dropped/disk/lock/HTTP classification, disk preflight with injectable `statfsImpl`.
- `platform/src/llama.mjs` — disk preflight before model download, rename retry for antivirus locks, spawn error and raw log classification at start; injectable `statfsImpl`.
- `platform/src/installer.mjs` — `state.error` now carries `code`, `hint`, `retryable`, `keptPartial`; `platform/desktop/app.js` shows the hint and kept-partial note and sets `data-code`/`data-retryable`.
- `platform/bin/trust5.mjs` — `wizardHandlers` exported; offline defers the runtime, skips network for a downloaded model, keeps cloud mode working offline, checks RAM before starting `llama-server`, and passes the cancel signal to downloads. `TRUST5_OFFLINE=1` forces offline mode.
- `platform/tests/recovery.test.mjs` — 15 tests for all recovery cases; `platform/tests/desktop-e2e.mjs` checks the recovery hint and Retry in the wizard UI. Version 0.35.0. See `docs/RELEASE-0.35.0.md`.


## v0.36.0 additions

- `platform/src/desktop-work.mjs`: work store (`desktop-state.json` with workspace folder, projects, chats, library), workspace tools (`list_dir`, `read_file`, `write_file`, `run_command`, `cwd` and paths confined to the chosen folder), `FREE_KEY_PROVIDERS` sign-up guide, `fetchNewestNode` (nodejs.org LTS), `updatePortableNode` (SHA-256 verified Windows portable Node swap), `parseToolCall` and `WORK_SYSTEM_PROMPT`.
- `platform/src/server.mjs`: `/api/work/status|workspace|tool|projects|chats|library`, `/api/keys/signup`, `/api/node/status|check|update`, `work: true` chat tool loop; `/api/status` adds `llama`, `node`, `work`. Version 0.36.0.
- `platform/desktop/*`: Codex-style layout in Trust5 colours with sidebar (New chat, Chat, Library, Code Review, Plugins, Projects, Recents, tools), centred chat thread, bottom composer, `is it running • llama.cpp: …` line, free keys panel, desktop work panel, projects/recents/library panels. Existing ids kept for E2E.
- `platform/installer/Trust5-Setup.ps1` and `platform/scripts/build-installer.mjs`: newest Node.js LTS from `nodejs.org/dist/index.json` (fallback 22.14.0).
- Tests: `platform/tests/desktop-work.test.mjs` (7 tests).

## v0.35.1 additions

- `resolveLlamaAsset` excludes `cudart-...` DLL zips from main package selection and attaches the matching cudart zip as a `companions` entry with SHA-256. `installRuntime` downloads and extracts companions into the same stage.
- Runtime adopts a bundled `llama-server` in `<dataDir>/../runtime/llama` (or `installDir`) with version `bundled`, so no runtime download is needed after the Windows installer.
- Missing `llama-server` in a package throws a structured `SetupError` with a Retry hint; `Trust5-Setup.ps1` includes `runtime` in its copy list. Version 0.35.1. See `docs/RELEASE-0.35.1.md`.
