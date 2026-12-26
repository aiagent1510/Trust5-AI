# Trust5 browser extension

Trust5 is a bring-your-own-LLM browser agent: it reads and acts on web pages
using any model you choose, and your keys stay in your browser.

Built on the open-source OpenSidekick project (MIT), rebranded for Trust5
with the Trust5 logo and colour scheme. Upstream source and releases:
https://github.com/esterhuizen/opensidekick

Brand: https://trustfive.co.uk

## TrustFive Agent (new Windows product, v0.1.0)

A one-installer TrustFive Agent desktop build lives alongside the extension in
this repository:

- `apps/desktop` — Tauri v2 shell and setup UI (consent → scan → validate →
  add extension → done).
- `packages/scanner`, `packages/vault`, `packages/bridge` — Node sidecar,
  encrypted SQLite vault with DPAPI key and Chrome native-messaging bridge.
- `scripts/` and `.github/workflows/agent-release.yml` — pin checks, build,
  signing, portable zip and release pipeline.

Start with [docs/AGENT-README.md](docs/AGENT-README.md) and
[docs/AGENT-ARCHITECTURE.md](docs/AGENT-ARCHITECTURE.md). Phase notes are in
`docs/PHASE_0_DONE.md` to `docs/PHASE_4_DONE.md`. Blockers and resolved
prerequisites are in [BLOCKERS.md](BLOCKERS.md).

Quick checks: `node scripts/verify-pins.mjs`,
`node --test packages/*/test/*.test.mjs`, `npm test`, and
`npm run build --prefix apps/desktop`.

## v0.36.0 — Codex-style desktop shell, desktop work, free keys and newest Node.js

- New Codex-style layout in Trust5 colours: dark teal sidebar (New chat, Chat, Library, Code Review, Plugins, Projects, Recents, tools), centred chat thread, bottom composer with Desktop work, model picker (default Qwen3.5 4B Q4_K_M), +, voice and Send. "is it running • llama.cpp: …" shows in the sidebar and chat header.
- Desktop work with full access in a chosen folder: list/read/write files and run commands inside that folder only; chat can call the tools when Desktop work is on.
- Get free keys panel with sign-up links and steps for Google AI Studio, Groq, OpenRouter, Mistral, Cerebras and Hugging Face; keys save to the encrypted store.
- Newest Node.js: installer and build pick the newest LTS from nodejs.org; the app checks for updates and can update its portable Windows Node.js after a SHA-256 check.
- See `docs/RELEASE-0.36.0.md`.

## v0.35.1 — Fix CUDA runtime download and use the bundled llama.cpp runtime

- **Fix "The llama.cpp package did not contain llama-server":** on PCs with an NVIDIA GPU, the runtime lookup could pick the `cudart-...` zip (CUDA DLLs only) instead of the full `llama-...-win-cuda-...` zip. It now never selects `cudart` as the main package, and it downloads the matching `cudart` DLL zip together with the CUDA package and verifies both SHA-256 checksums.
- **Bundled runtime:** `llama.mjs` now finds an existing `llama-server` next to the desktop data folder (`<Trust5>\runtime\llama`) and adopts it, so the Setup wizard does not download a runtime that the installer already shipped. `Trust5-Setup.ps1` copies `runtime` when run from a folder.
- **Clearer failure:** if a package still has no `llama-server`, the wizard shows a structured error with a Retry hint.
- **Tests:** added CUDA/cudart asset selection and companion extraction tests plus a bundled-runtime adoption test; platform suite 75 pass, 1 skipped (live-only).

## v0.35.0 — Setup recovery for slow or dropped downloads, low disk, low memory, antivirus locks and offline use

- **One recovery layer:** new `platform/src/recovery.mjs` gives every setup failure a stable code (`offline`, `network_dropped`, `slow_download`, `disk_full`, `low_memory`, `file_locked`, `download_refused`, `server_busy`, `model_missing`, `download_failed`, `unknown`), a plain message, a next-step hint and a retry flag. The wizard saves these fields in `state.error` and the UI shows the message, the hint and a kept-partial note.
- **Downloads:** `download.mjs` stops a stalled transfer after `stallTimeoutMs` (default 90 s), keeps the `.part` file and resumes with HTTP Range on Retry. Dropped connections keep the part too. Low disk stops the download before any network request; disk filling mid-transfer reports `disk_full`; antivirus locks on write or rename report `file_locked` with an allow-list hint. HTTP 401/403, 429/5xx and 404 have their own messages.
- **Runtime:** `llama.mjs` checks free disk space before a model download, retries runtime file renames through short antivirus locks, and turns spawn `EACCES` errors and out-of-memory / access-denied lines in the `llama-server` log into `file_locked` / `low_memory` with clear hints.
- **Offline:** the recommendation step defers the runtime download instead of failing; a local model that is already downloaded needs no network; offline cloud mode still finishes the wizard; the download error tells the user to reconnect and Retry or choose Cloud mode. Set `TRUST5_OFFLINE=1` to test offline mode.
- **Tests:** new `platform/tests/recovery.test.mjs` (15 tests) covers every case: classifier, slow/stuck download resume, dropped connection resume, offline start, disk-full preflight and mid-transfer, low memory preflight and OOM log, antivirus lock retry/write/spawn, offline preflight and wizard offline local/cloud/cached flows, and structured wizard errors with Retry. Desktop E2E now fails the download once and checks the hint then completes on Retry (11 checks, 0 page errors). Platform suite 73 pass, 1 skipped (live-only).

## v0.34.0 — Live llama.cpp + real GGUF verification, Hugging Face API fix, installer bundles llama.cpp and the trust5 command

- **Live runtime proof:** `TRUST5_LIVE_LLAMA_DIR=/tmp/t5-real node platform/tests/live-llama.mjs` passed with real llama.cpp b13584 and real `Qwen/Qwen2.5-0.5B-Instruct-GGUF` Q4_K_M (491 MB): HF resolve, download with SHA-256 verification, real `llama-server` start, chat, streaming, JSON and tool calling all pass, and a killed `llama-server` restarted and passed again.
- **Hugging Face fix:** live API returns `lfs.sha256` and some repos list only names in the model API; `huggingface.mjs` accepts both and falls back to `/tree/main?recursive=true`, still refusing files without a SHA-256. Opt-in live test verifies the default Qwen3.5-4B-GGUF metadata.
- **Installer:** now contains the verified Windows CPU `llama.cpp` runtime (`runtime/llama/llama-server.exe`), seeds `desktop\platform.json` once so local AI starts without a runtime download, creates `bin\trust5.cmd` and adds it to the user PATH, and removes all of it on uninstall while keeping user data (EXE now 37.2 MB).
- **Tests:** platform 59 pass (with `TRUST5_LIVE=1`), desktop Chromium E2E 11 checks 0 page errors, root 512 pass, Companion 142 pass (1 skipped), doctor 8 pass 1 warning; manifest verify OK. Report and blockers: `docs/RELEASE-0.34.0.md`. Still not tested: Windows EXE run, code signing, GitHub publish, Chrome Web Store, full 4B model load/vision/GPU.

## v0.33.0 — Real Windows installer EXE, 15-step wizard, Hugging Face GGUF models, optional AnythingLLM/Jan, trustfive.co.uk website files

- **Real installer EXE:** `platform/installer/Trust5-Setup.nsi` (NSIS 3 / MUI2, per-user, no admin) and `platform/scripts/build-installer.mjs` build `dist/release/Trust5-Setup-0.33.0.exe` (PE32 GUI executable, portable Node bundled) plus Desktop, CLI, Companion, Backend, Models, real llama.cpp Windows CPU runtime and Chrome extension packages. Uninstall keeps user data unless the user chooses to delete it.
- **15-step wizard:** Welcome, What Trust5 installs, Permissions and privacy, Hardware detection, Local AI recommendation, Local model or cloud choice, Model download, API/provider discovery, Chrome extension pairing, Companion startup, Network discovery, Chat test, Browser-tool test, Final system health check, Trust5 ready. Each screen shows real progress and real errors; cancel, retry and resume still work.
- **Hugging Face:** optional read-only token field in the wizard and Local AI panel (stored with DPAPI, never logged or echoed); custom GGUF models from any Hugging Face repo with licence, size, hardware needs, SHA-256 required, vision projector when available, and tool calling tested after download instead of promised. Download supports progress, cancel, retry and resume.
- **Optional local AI apps:** Providers panel button detects AnythingLLM Desktop (port 3001, key required), Jan (1337), LM Studio (1234) and Ollama (11434). Detected apps join the same central provider registry and never replace Trust5.
- **trustfive.co.uk website files:** `platform/site-source/` (home, download, release notes, setup docs, privacy, troubleshooting, update status) built to `dist/website/` by `buildWebsite`. The site shows a version, installer link or checksum only after the signed release manifest verifies in the browser; a site without a manifest shows “Not published yet” and hides the download button. No tokens, keys or private credentials in the site.
- **Release pipeline:** `.github/workflows/platform-release.yml` gets a `package-linux` job (NSIS + zip + signed manifest + website artifacts) and the llama.cpp lookup now walks recent releases because GitHub `latest` can be tag-only; manifest components now include `cli`.
- **Tests:** platform `node --test platform/tests/*.test.mjs` 56 pass; desktop Chromium E2E 11 checks, 0 page errors; website checked in Chromium (verified site shows 0.33.0 and installer, unverified site hides it); manifest verify OK with 7 releases. Full report, matrix and blockers: `docs/RELEASE-0.33.0.md`. Not tested here: running the EXE on Windows, real signing certificate, GitHub publishing, Chrome Web Store listing, real HF token/model download.

## v0.32.0 — Trust5 platform: desktop app, llama.cpp local AI, signed updates, one Windows setup

- **Trust5 Desktop app.** New `platform/` package, zero new npm dependencies.
  `node platform/bin/trust5.mjs serve` starts a loopback-only desktop server
  (`127.0.0.1:47810`) and opens a branded Trust5 window with Chat, Setup
  wizard, Local AI, Providers, Discovery (API + private network), Update
  centre, Diagnostics, Logs and Settings. Every API route needs the
  per-install token; secrets are never returned, and logs are redacted.
- **Local AI with llama.cpp.** `platform/src/llama.mjs` resolves the right
  llama.cpp release for Windows CUDA/CPU/Vulkan, Linux or macOS, verifies the
  SHA-256, installs `llama-server`, starts/stops/restarts it, restarts after a
  crash (with a 5-crash limit), writes logs, and lets the user change model,
  port, context size and vision projector. Default model: Qwen3.5 4B
  Q4_K_M from `SoAIHQ/Qwen3.5-4B-GGUF` (2,783,447,136 bytes, SHA-256
  `2ebe6eb6…`); Q8_0 is the strong-GPU choice; the vision projector
  `mmproj-Qwen3.5-4B-f16.gguf` is downloaded only when vision is selected.
  Ollama is not required.
- **Runtime tests before "ready".** Chat, streaming, JSON and function/tool
  calling tests run against the local OpenAI-compatible endpoint, plus vision
  only when a projector is selected. A model is never shown as ready until
  all required tests pass.
- **Hardware-aware model choice.** Detects Windows/Linux/macOS hardware (CPU,
  RAM, GPU, VRAM, disk, CUDA/AMD). A weak PC is sent to free cloud mode; a
  model that does not fit RAM, VRAM or disk is never recommended.
- **Secure credentials.** Windows DPAPI (current user) encrypts each stored
  key before it touches disk. Non-Windows development uses an owner-only file
  and reports that scheme. Lists show only masks and fingerprints.
- **Central provider/model registry and routing.** One registry file for
  providers, models, credentials status, health, capabilities, latency and
  selection. Routing prefers the selected model, filters by tools/vision,
  health and key status, and falls back only before any text is streamed.
- **API discovery.** Scans environment variables and approved folders for
  `.env*`, JSON, YAML and TOML keys for OpenAI, Anthropic, Gemini, Groq,
  OpenRouter, Together, Fireworks, DeepSeek, Mistral, Cohere, Hugging Face,
  Perplexity, Cerebras, SambaNova, xAI, Azure OpenAI and custom endpoints.
  Masks keys, validates against the provider, saves valid keys, keeps invalid
  and duplicate keys inactive, and skips browser password stores and password
  databases.
- **Private network discovery.** Probes only private RFC1918 networks found
  on this PC for Ollama 11434, LM Studio 1234, llama-server 47801,
  OpenAI-compatible 8000/8080, Trust5 helper 47800 and SSH 22, labels likely
  device types, and requires explicit authorisation before an SSH hostname
  test. No brute force, no public scanning.
- **Signed updates with rollback.** Ed25519-signed release manifest for
  desktop, Companion, llama.cpp, Chrome extension, backend and models, with
  version, channel, minimum version, compatibility, notes, URL, size,
  SHA-256, artifact signature and publish date. Update centre shows installed
  and available versions, verifies checksum and signature, stages, backs up,
  swaps files, health-checks, restores the backup on failure, preserves user
  data, and has Update All. Chrome extension updates stay with the Chrome Web
  Store and are reported honestly ("Chrome is waiting to update").
- **One Windows setup.** `platform/installer/Trust5-Setup.cmd`/`.ps1` installs
  per-user to `%LOCALAPPDATA%\Trust5`, downloads portable Node.js 22.14.0
  only if needed (SHA-256 checked), registers startup and tray, starts helper
  + Companion, creates Start menu/desktop/tray entry points, and opens the
  desktop app. `Trust5-Setup.iss` builds `Trust5-Setup-<ver>.exe` with Inno
  Setup in CI. Chrome still needs the Chrome Web Store or one-time Load
  unpacked: the installer never bypasses Chrome.
- **Release pipeline.** `.github/workflows/platform-release.yml` runs tests,
  builds the extension, Companion, llama.cpp runtime and installer packages,
  signs artifacts and the manifest, refuses to overwrite a stable release,
  publishes GitHub Release and stages the Chrome Web Store package.
- **Tests.** Platform suite: 47 tests pass (hardware/models, downloads,
  credentials/DPAPI wiring, llama.cpp install + real fake llama-server
  start/stop/crash restart, runtime tests, registry/routing, API and network
  discovery, signed updates/rollback, wizard, desktop server, static
  installer checks). Real Chromium desktop E2E: 9 checks pass, 0 page errors
  (sign-in, Local AI start + verify, streamed chat, 14-step wizard,
  providers, update centre, diagnostics, settings, logs). Root `npm test`:
  512 pass. Companion: 142 pass. Not tested here: real Windows
  installer/tray/startup, real llama.cpp binary and 2.8 GB model download,
  real provider keys, real Chrome Web Store install, and real code signing.
  See `docs/PLATFORM.md`.

## v0.31.1 — Version badge and the helper connects when Settings opens

- **Settings shows the loaded version.** The Settings header now shows the
  extension version (for example `v0.31.1`). An old unpacked copy loaded in
  Chrome stays old until it is reloaded, and the old page still asks for a
  manual service token. The version badge makes that easy to see.
- **Settings connects to the helper by itself.** Opening Settings now calls
  `ENSURE_HELPER` right away, fills the Service token box from the saved
  pairing, and shows “Trust5 local helper is connected. The PC scanner is
  ready.” (or the Companion line when the Companion is connected). No Scan
  click is needed to connect.
- **Installer handles updates.** `Install-Trust5.ps1` now stops the helper,
  startup wrapper and Companion that run from `%LOCALAPPDATA%\Trust5`, and
  after copying updated files it opens `chrome://extensions` and the extension
  folder with clear Reload / Load unpacked steps. It no longer opens an old
  paired extension directly after an update.
- **Tests.** Root `npm test`: 511 pass, 0 fail. Windows scripts checked
  statically only; the real Windows update/reload path was not run here.

## v0.31.0 — Trust5 startup wrapper, automatic Companion pairing and connected scanner

- **Trust5 startup wrapper.** New `service/startup-wrapper.mjs` (run by
  `Trust5-Startup.cmd`, the hidden Windows startup launcher, and all existing
  shortcuts) starts the helper and the Windows Companion, generates or reuses
  the Companion pairing secret in `.companion-data/pairing-secret.txt`, passes
  it through the child environment only, and waits for both health checks.
  It verifies the helper's scanner flag and the Companion's
  `scanner.connected` flag, then reports success without printing either
  secret. Logs go to `.service-data/startup.log`. A failed check exits with a
  clear error and log path; a visible run can use `Trust5-Startup.cmd`.
- **Companion starts with no token setup or prompts.** The Companion server
  now generates a 32-byte local pairing secret itself when
  `TRUST5_COMPANION_TOKEN` is absent, saves it to `pairing-secret.txt` with
  owner-only permissions, and starts normally. It learns and saves the Chrome
  extension id automatically through a loopback-only `GET /v1/pair` route
  (custom `x-trust5-pair: 1` header, no CORS reply; wildcard origins are not
  used). The saved id is reused at the next start.
- **Scanner shown as a connected part of the app.** `/v1/health` now includes
  `scanner: { connected: true, endpoint: "/v1/system/scan", capabilities: [...] }`.
  Trust5 auto-pairs with the local Companion on install, startup, retry alarm
  and scan actions (`src/common/companion-pair.js`, settings stored in
  `trust5.companionSettings.v1`). Settings → Key scanner shows
  “Trust5 Companion is connected. The PC scanner is ready.” when the health
  check passes. No token is shown on the page.
- **Tests.** Root `npm test`: 511 pass, 0 fail, including 4 new tests in
  `tests/companion-startup.test.js` (pairing helper, secret generation, real
  Companion server with no token env, real startup wrapper starting helper and
  Companion and checking both health endpoints and the scanner). Companion
  server/scan tests: 31 pass. Real Chromium `test:companion`: 4 checks (no
  token env, automatic pairing, saved extension id, Settings shows the
  Companion scanner ready, zero page errors). Real Chromium `test:oneclick`
  and `test:helper-late` still pass. Windows `.cmd`, `.ps1` and `.vbs` files
  and the real Windows startup path were not run on a real Windows PC here;
  they are checked statically only. The wrapper and Companion startup/health
  were run for real on Linux.

## v0.30.3 — Scan starts the helper by itself

- **No more "Double-click Start-Trust5.cmd".** A Scan click now wakes a
  stopped local helper through Chrome native messaging, then connects and
  scans. This covers the side panel Scan action, the side panel auto-scan,
  startup scans, and every Scan button on Settings → Key scanner
  (`Run scan`, `Scan all PC`, `Auto scan PC + network`).
- **How Chrome can start the helper.** The helper registers a per-user Chrome
  native messaging host named `com.trust5.helper` for the exact extension id
  it receives during pairing (`service/native-host-register.mjs`). Chrome
  requires a fixed id list (no wildcards), so the helper writes the manifest
  and registry entries under `HKCU` after `/pair` and at startup when
  `.service-data/extension-id.txt` exists. No admin rights are used. The host
  is `Trust5-Native-Host.cmd` → `service/native-helper.mjs`; it can only start
  the Trust5 helper and reply to Chrome, and never writes logs to stdout.
- **Extension side.** `nativeMessaging` is now a normal permission (it was
  optional for the local-agent bridge). `src/common/native-helper.js` checks
  `/health`, calls `connectNative` only for a loopback helper, waits for the
  host reply and confirms health. A saved non-local service URL is never
  auto-started, and the old "could not reach" text now says to click Scan
  again or run `Install-Trust5.cmd` once, not to double-click
  `Start-Trust5.cmd`. The local-agent toggle still controls that bridge.
- **Tests.** Root `npm test`: 507 pass, 0 fail, including 5 new tests in
  `tests/native-helper.test.js` (manifest, Windows registry writes with a
  fake runner, extension wake logic, and the real native helper script
  starting `service/server.mjs` on a test port and sending a valid framed
  reply). Service tests plus keycheck: 42 pass, 0 fail. Doctor: 8 pass.
  Chromium `test:oneclick`: 5 checks, zero page errors. Windows `.cmd`,
  `.ps1` and `.vbs` files and the real Chrome native-host registry lookup
  were not run on a real Windows PC here; they are checked statically and
  with fakes only. On Linux the helper start script itself was run for real.

## v0.30.2 — Trust5 Scan shortcut, background helper and immediate scan

- **Install once, then nothing.** New `Install-Trust5.cmd` (backed by
  `Install-Trust5.ps1`) copies Trust5 to `%LOCALAPPDATA%\Trust5`, adds the
  helper to Windows startup with no console window, adds a **Trust5 Scan**
  shortcut to the desktop and Start menu, starts the helper, and opens Chrome.
  Chrome still requires one first-time **Load unpacked** confirmation because
  Trust5 is not installed from the Chrome Web Store. Picking the folder makes
  Trust5 pair and scan with no other action. The installer does not use admin
  rights or Chrome policies and does not bypass browser security.
- **Click Trust5 Scan and the scan starts.** The helper remembers the Chrome
  extension id during pairing (not a secret, saved in
  `.service-data/extension-id.txt`). The new shortcut runs `Scan-Trust5.cmd`
  hidden, starts the helper in the background if needed, opens
  `sidepanel.html?autoscan=1` in Chrome, and the panel sends `AUTO_SCAN_NOW` at
  once. No terminal window stays open and no button needs pressing. If the
  extension was not loaded yet, the launcher opens Chrome's extensions page
  and the extension folder for that one-time step.
- **Background helper.** `Run-Helper-Hidden.vbs` runs the helper with no
  visible window and writes startup errors to `.service-data/helper.log`.
  `Run-Scan-Hidden.vbs` launches the scan shortcut with no window.
  `Start-Trust5.cmd` now delegates to `Scan-Trust5.cmd` for the same behavior.
- **Startup remains automatic.** With the helper running at Windows login,
  opening Chrome triggers the existing startup scan. If the helper starts
  after Chrome, the one-minute alarm still pairs and scans by itself.
- **Tests.** Root `npm test`: 502 pass, 0 fail (new
  `tests/launcher-scripts.test.js` 4 static checks plus one new pairing test).
  Service tests plus keycheck: 42 pass, 0 fail (pairing now also checks the
  saved extension id and rejects a bad id). Real Chromium `test:oneclick`:
  5 checks (fresh profile pairs, scans, fills vault and card; helper saves the
  extension id; opening `sidepanel.html?autoscan=1` starts a scan by itself and
  shows the result note; zero page errors). Existing `test:helper-late`
  (4 checks), `test:autoscan` (5) and `test:autokeys` (6) still pass.
  Not tested here: Windows `.cmd`, `.ps1` and `.vbs` files on a real Windows
  PC (this environment is Linux), or the Chrome extension `Load unpacked`
  picker. All Windows scripts were checked statically only.

## v0.30.1 — one-click helper start and automatic connection

- **No more copying the token.** The local helper now has a pairing route
  (`GET /pair`). When no service URL or token is saved, Trust5 asks the
  helper on `http://127.0.0.1:47800` for its token and saves it under
  `chrome.storage.local["scanServiceSettings"]` by itself. You do not open
  `.service-data/token.txt` or paste anything.
- **Windows starter.** New `Start-Trust5.cmd` starts the helper. It checks
  for Node.js 22.5 or newer (opens the download page if missing or old),
  stops cleanly if the helper is already running, then runs the helper in a
  window you keep open. New `START-HERE.txt` has five short steps for first
  use. New `trust5-starter-v0.30.1.zip` packs the extension, helper, scanner
  agent and both files so one unzip and one double-click are enough.
- **Works in either order.** If the helper is already running, Trust5 pairs
  and scans at install/update or browser start. If Chrome is open first, a
  one-minute alarm retries, pairs, scans this PC, tests keys, and fills the
  Key Vault and provider cards without a browser restart.
- **Pairing stays local and closed to websites.** `/pair` answers only for a
  loopback Host (`127.0.0.1`, `localhost` or `[::1]`) with the custom
  `x-trust5-pair: 1` header. It sends no CORS header, so a normal website
  cannot read the reply. A saved non-local service URL is never replaced or
  sent the pairing header. The token remains local in extension storage.
- **Tests.** Root `npm test`: 497 pass, 0 fail (new `tests/service-pair.test.js`,
  4 tests). Service tests plus keycheck: 42 pass, 0 fail (new `/pair` test).
  Real Chromium `npm run test:oneclick` (4 checks): fresh profile with no URL
  or token pairs with a running helper, scans, fills the vault and provider
  card, and shows the result in Settings. Real Chromium
  `npm run test:helper-late` (4 checks): Chrome starts with no helper, the
  helper starts later, and the retry alarm pairs and scans in about 59
  seconds. Existing Chromium `test:autoscan` and `test:autokeys` still pass.
  `node tools/doctor.mjs --no-network`: 8 pass. Not tested here: the `.cmd`
  file on a real Windows PC (all browser tests ran on Linux) and live
  provider keys or a real LAN.

## v0.30.0 — Trust5 finds and fills your API keys by itself on startup

- **Scanning is part of Trust5.** When Trust5 starts, it now asks the local
  Trust5 service (`npm run service`) to scan this PC and your network, test
  every key, put the working ones in the Key Vault and fill the right
  provider cards. No separate scanner tool and no button press are needed.
  It runs on install/update and every browser start when the new **Scan this
  PC and network automatically when Trust5 starts** setting is on (on by
  default). Turn it off in Settings → Key scanner, or turn off only the
  network part with **Include network servers in the automatic scan**.
- **Fill the vault and the correct providers.** Each working key goes into
  the Key Vault and onto one provider card for its provider. A missing card
  is created with the catalog base URL and a model from the tested key's
  model list; several keys for one provider stack in its key pool. Running
  again does not duplicate keys, cards or vault entries.
- **Bigger network scans.** New **Extra network ranges to scan** box accepts
  up to 8 ranges (comma, space or line separated) such as
  `192.168.1.0/24, 10.0.0.0/24`. Each range must be /20 or smaller (at most
  4096 addresses); `POST /scanner/run` accepts `networkCidrs` and checks them
  before any network work. Network discovery now finds up to 25 SSH hosts
  per run (was 10), combines them with your own attached LANs, and still
  tries only SSH key login on port 22 with your account name.
- **Manual controls stay.** The **Auto scan PC + network** button and the
  other scan buttons still work. The side panel + menu and the command
  palette now have **Find API keys on PC & network** for a one-click manual
  scan. Settings shows the last automatic scan result (files read, working
  keys, what was added, network servers). A full key never appears in the
  status, notes or page; only counts and masked keys are shown.
- **Works without setup safely.** If the service URL or token is not set,
  startup skips quietly; the manual scan says what to do. A missing service
  or wrong token shows a clear message in Settings and never blocks Trust5.
  A long scan re-reads the settings before saving so it does not overwrite
  changes made while it ran.
- **Tests.** Root `npm test`: 493 pass, 0 fail (new `tests/auto-scan.test.js`,
  13 tests). Service tests plus keycheck: 41 pass, 0 fail (new
  `networkCidrs` and 25-host tests). New real Chromium E2E
  `npm run test:autoscan` (5 checks): Settings saves extra ranges and rejects
  a too-large range, a real browser restart auto-scans PC + network and fills
  the vault and provider cards, the side panel palette runs a manual scan,
  and zero page errors. Existing Chromium `test:autokeys` still passes (6
  checks). Not tested here: real Windows laptop, real LAN servers or live
  provider keys (all used local test servers).

## v0.29.0 — Auto-find, auto-test, auto-add keys and switch keys on limits

- **Working keys now auto-add to the right provider card.** Settings → Key
  scanner and Providers on this PC have a new **Auto-add working keys to
  provider cards** tick box (on by default). After a scan finds and tests
  keys, each working key goes onto one provider card for its provider. A
  missing card is created with the catalog base URL, a model from the tested
  key's model list and the key already filled in. A card that already exists
  takes the key too. The key is still saved to the Key Vault as before.
- **Keys stack in a per-provider key pool.** Adding another key for the same
  provider no longer replaces the first one. Extra keys sit in the card's key
  pool (shown masked, with a remove × on each extra key). **Add as provider**
  in the vault and **Test, save & add to providers in one click** stack keys
  the same way. New `src/common/key-pool.js`.
- **Automatic switching when a key hits a limit.** On HTTP 429/402 (rate
  limit or quota), auth, timeout or server errors, the next call uses the next
  healthy key on the same provider. A limited key rests (1 minute doubling up
  to 15 minutes; auth 10 minutes) and returns to the pool later. The agent
  moves to another provider only after every key on that provider fails. No
  switch happens after text has streamed. Wired into `free-pool.js`, so the
  agent and chat use it.
- **One-press auto scan of the PC and network servers.** New **Auto scan PC +
  network** button in the Key scanner card. The local service finds machines
  on your attached LANs that accept SSH (port 22 only, no password guessing),
  adds them as targets using your own account name and SSH key login, scans
  this PC and those servers, tests the keys and auto-adds the working ones.
  Up to 10 network hosts per run; existing targets are kept and not scanned
  twice. `POST /scanner/run` accepts `autoNetwork: true` and returns
  `networkHosts`. Scanner results now carry model ids so a new provider card
  gets a usable model.
- **Tests.** Root `npm test`: 480 pass, 0 fail (new `tests/key-pool.test.js`,
  11 tests).   Service tests plus keycheck: 39 pass, 0 fail (new network
  discovery and autoNetwork tests). Real Chromium E2E: scanner 10 checks,
  inventory 9 checks, new `npm run test:autokeys` 6 checks — all passed with
  zero page errors. Not tested here: real Windows laptop, real servers on a
  real LAN, or live provider API keys (all used local test servers).

## v0.28.1 — Key scans now find keys in `.env.local` and large folders

- **`.env.*` files are now scanned.** `.env.local`, `.env.production`,
  `.env.development`, `.env.example` and full paths ending in them were
  skipped before, in both the Settings folder scan and the local scanner
  agent. They are now read like plain `.env`. Added `.ps1`, `.bat`, `.cmd`,
  `.cjs`, `.mjs` as text file types. Common key names like `OPENAI_KEY`,
  `ANTHROPIC_KEY`, `GROQ_KEY`, `GEMINI_KEY` are now recognised.
- **Folder scan no longer wastes its file limit.** The Settings **Scan a
  folder on this PC** button counted every file (photos, binaries) toward its
  2000-file limit and walked `AppData` before `Documents`, so picking a home
  folder could finish with 0 files scanned. It now counts only key-like files
  (limit 5000), skips `AppData`, `Library`, caches and dependency folders,
  reads loose files first, and says when it stopped at the limit. If the
  native folder picker is blocked, it falls back to the folder input instead
  of doing nothing.
- **Whole-PC scan finds user keys first.** The scanner agent now visits loose
  files before folders and heavy app-data folders (`AppData`, `Library`,
  caches) last, so a small file or time limit no longer stops inside `AppData`
  before `Documents` is read. The service `Scan all PC` run scans the home
  folder before drive roots.
- **Cleaner results.** Obvious placeholder values (`your_api_key_here`,
  `replace_me...`, `example_key`, `xxxxxx`) are ignored instead of being
  checked as real keys.
- **Tests.** Root `npm test`: 469 pass, 0 fail (new `.env.local` folder-scan
  and placeholder tests). Service tests plus keycheck: 45 pass, 0 fail.
  Not tested here: a real Windows home folder scan or live provider keys.

## v0.28.0 — PC / Laptop System Scanner from GitHub Trust5-AI

- **New Settings card: PC scanner.** Adds the read-only **PC / Laptop System
  Scanner** from the GitHub `aiagent1510/Trust5-AI` project (commit `9d9a878`,
  `tools/trust5-companion/src/systemScan.js` + `systemInventory.js`) to the
  root Trust5 extension. Press **Scan this PC / Laptop** to inventory this
  computer: hostname, OS, architecture and uptime; CPU, memory, GPU and GPU
  telemetry; volumes, physical disks, storage health, temperature and battery;
  Windows event health; local AI services and their models (Ollama, LM Studio,
  LocalAI, llama.cpp); installed AI/developer apps; developer tools; and
  network interfaces on this PC.
- **Local service route.** New `GET`/`POST /system/scan` on the local Trust5
  service with bearer auth and extension-origin CORS. `service/system-scan.mjs`
  wraps the GitHub/Companion scanner code. It does not read keys, passwords,
  cookies, environment values or documents, and it is not a network scan.
- **Tests.** Service tests plus keycheck: **37 pass, 0 fail** (3 new PC scanner
  tests: auth, CORS, GET/POST, clean 500, wrapper with the real scanner code).
  Root `npm test`: **467 pass, 0 fail**. Real Chromium `npm run test:pcscan`:
  **8 checks passed** — card safety text, missing-settings message, scan
  through the real local service, all result sections, wrong-token message,
  zero page errors. Screenshot: `logs/pc-scanner-options.png`. The real
  scanner also ran on this machine and returned host, CPU, 4 GB RAM, runtimes
  and network interfaces. Not tested on a real Windows machine; Windows GPU,
  disk, battery and event-log details were checked with fixtures and the
  Companion's own tests, not real Windows hardware.

## v0.27.0 — Scan all PC button, folders that work

- **Scan all PC is now a real button.** Both Settings cards (Key scanner and
  Providers on this PC) have a **Scan all PC** button. One click scans your
  whole computer: on Windows every fixed local drive (DriveType=3) plus your
  home folder; on macOS/Linux the disk root `/`. No folder typing is needed.
  The service skips operating-system folders, program folders, caches and app
  data, stops at a safe limit (15,000 files / 45 seconds) and says when the
  result is partial.
- **Folders now work.** Absolute paths are no longer joined to your home folder
  (that bug broke listed folders and files in v0.26.0). Short names like
  `Documents` are read inside your home folder. Paths pasted with quotes work.
  A missing or unreadable folder is a warning that shows on the page; the rest
  of the scan still runs and env keys still come back.
- **New files:** `service/pc-roots.mjs` (drive/home discovery), `tests/pc-scan.test.js`.
  `agent/trust5-scan.mjs` `scanRoots` now takes `{ maxFiles, maxDirs, maxMs, skipSystem }`
  and returns `dirsScanned`, `truncated`, `stopReason`.
- **Tests.** Root `npm test`: 467 pass, 0 fail. Service tests plus keycheck:
  34 pass, 0 fail. Real Chromium: scanner E2E 10 checks (new Scan all PC step),
  inventory E2E 9 checks (new Scan all PC step and missing-folder warning step),
  dual-mode 13 checks — all passed with zero page errors. Not tested here: a
  real Windows drive list (the PowerShell drive lookup is unit-tested with a
  fake lister), live provider keys.

## v0.26.0 — Provider inventory on this PC, smarter failover, doctor tool

- **Providers on this PC.** New Settings card (under Key scanner) discovers AI
  credentials already on the computer through the local Trust5 service. It
  reads only key-like environment variables of the `npm run service` process
  and approved folders/files you list. It checks each key with one read-only
  request, lists the models each key can use, and shows a secure table:
  Provider | Credential found (masked) | Authentication | Models discovered |
  Status. Only HTTP 2xx keys are saved to the Key Vault; 429 and 401/403 are
  shown as counts/rows but never saved, and their values never reach the page.
  New service route `POST /providers/discover` and `service/provider-discovery.mjs`.
  Full guide: `docs/PROVIDER_DISCOVERY.md`.
- **Smarter provider failover and routing.** New `src/common/provider-router.js`
  classifies failures (quota, auth, timeout, server, bad request, abort) and
  plans provider order by capability, health and cost tier (local/free before
  paid). The lead agent now fails over on quota, auth, timeout and server
  failures, and still refuses to retry a bad model/request or after text has
  streamed. Default fallback stays quota-only for old callers.
- **Doctor and safe repairs.** `npm run doctor` checks Node version, required
  files, Manifest V3 paths, version match, syntax of key files, `logs/` write
  access, stale temp files and optional local service health. `--fix` only
  creates a missing `logs/` folder and removes stale `trust5-*.tmp` files in
  `logs/`; `--json` and `--no-network` are supported. It does not start
  services or change code.
- **Tests.** Root `npm test` and service tests include new provider router,
  discovery and doctor tests. `node --test tests/service.test.mjs tests/scanner-service.test.mjs
  tests/provider-discovery-service.test.mjs tests/keycheck.test.js`: 31 pass, 0 fail
  (23 service tests plus 8 keycheck tests). Real Chromium `npm run test:inventory`: 7 checks passed
  against the real local service and a local fake provider server — one
  working key saved with its models, masked table, no full keys in the page,
  zero page/console errors. Screenshot: `logs/inventory-options.png`. Not
  tested here: live provider keys, live Ollama, real Companion process or real
  Windows machine.

## v0.25.0 — Key scanner inside Trust5 Settings

- **Scanner in the tool.** Settings → **Key scanner** runs the key scan through
  the local Trust5 service (`npm run service`, token in
  `.service-data/token.txt`). Paste the service URL and token, add local
  folders and/or remote machines as JSON (with an **Insert example** button),
  tick live checks and save, then press **Run scan**.
- **Safety and limits are in the card.** Authorised machines only, read-only
  scan, only HTTP 2xx keys saved, 429 and 401/403 shown as counts but not
  saved, remote SSH reads text-like files under 512 KiB (no binary `.docx`
  remotely), key-file login recommended, no passwords or full keys printed.
  The card links to `docs/SCANNER.md` and copies a CLI command for running
  the script directly.
- **Local service endpoint.** `POST /scanner/run` (bearer token, extension
  CORS preflight) validates input, scans local folders and SSH targets, checks
  keys, and returns only working keys plus counts and `remoteErrors`. Untested
  runs return counts only and no key values. Passwords are stripped from
  error text. New `service/scanner.mjs`; existing service routes are unchanged.
- **Tests.** Root `npm test`: 447 pass, 0 fail. Service tests
  (`node --test tests/service.test.mjs tests/scanner-service.test.mjs`): 19 pass,
  0 fail (7 are scanner service tests). Real Chromium `npm run test:scanner`: 9 checks passed against the
  real local service and a local fake check server — one working key saved to
  the extension Key Vault, masked results, no full keys in the page, zero page
  or console errors. Screenshot: `logs/scanner-options.png`. Not tested here:
  a real SSH host, real Windows target, or live provider API keys.

## v0.24.0 — Key scanner agent: SSH network scan, live key checks, save working keys

- **Scan your PC and other machines over SSH.** `agent/trust5-scan.mjs`
  already scoured local drives, archives and mounted shares. It now takes
  `--targets targets.json` with machines, users, key files or passwords, and
  read-only paths. POSIX and Windows PowerShell targets are supported. A failed
  host is reported and skipped; it never stops the other targets. Passwords
  use a temporary `SSH_ASKPASS` helper, are cleaned up after each target, and
  never appear in logs or output.
- **Check keys and save only the live ones.** `--test` probes each candidate
  against its provider's read-only endpoint through the new
  `agent/trust5-keycheck.mjs`. HTTP 2xx is saved; 429 is reported but not
  saved; 401/403 is rejected; errors are not saved. `--live-out` writes the
  live-only scan file and `--vault PATH` creates or merges a Trust5 vault
  backup with the working keys and their test result. Import that backup in
  Settings → Key Vault → **Import backup…**.
- **No new dependencies.** Node 18+, plain modules. Full keys are never
  printed. See `docs/SCANNER.md`.
- **Tests.** `npm test`: 447 pass, 0 fail, including 23 scanner/key-check
  tests. A manual CLI run scanned a local test folder plus a fake remote
  machine, checked four test keys against a local HTTP check server, saved the
  two working keys, and printed no full keys. Not tested here: a real SSH
  server, a real Windows host, or live provider API keys (all key checks used
  the local server; remote transport used a fake `ssh` binary).

## v0.23.0 — Dual-mode AI: Free self-service + Trust5 Managed, TrustFive UK tools, website widget

- **Choose how Trust5 runs.** Settings now opens with **AI mode**: Free mode
  (your own free keys, keyless Pollinations, local models, or Chrome Built-in
  AI), **Trust5 Managed AI** (sign in to Trust5 Cloud; no keys to manage), or
  **Hybrid** (Managed first, free providers as fallback). The side panel top
  bar shows a pill with the current mode and opens the AI mode card when
  clicked. Managed/paid selection is refused while signed out, with a clear
  "sign in" message. See `docs/DUAL_MODE.md`.
- **Free quick start.** One button adds keyless Pollinations and makes it
  active. A second button adds the Chrome Built-in AI provider (`type:
  "builtin"`, Prompt API / Gemini Nano); if the browser does not offer it, the
  call fails with `unavailable: true` and the existing free pool falls back to
  the next provider.
- **Smart capability routing.** `src/common/capability-router.js` classifies a
  turn (`fast-dom`, `deep-reasoning`, `vision-screen`, `coding`, `creative`,
  `general`) and orders providers/profiles. The lead agent uses the Research
  profile for deep-reasoning turns when that profile is set.
- **Trust5 Managed AI gateway (local cloud server).** New authenticated routes
  `GET /v1/ai/status`, `GET /v1/ai/models` and `POST /v1/ai/chat/completions`
  with streaming passthrough, forced server model/key, monthly hosted-token
  quota check (`402 quota_exceeded`) and usage metering in `gateway_usage`.
  Extension messages `cloudAiStatus` and `cloudAiProvision` check the account
  and add/activate provider `trust5-managed`. Upstream config uses
  `TRUST5_CLOUD_AI_*` (or older `TRUST5_CLOUD_HOSTED_*`) env vars. No live
  provider, HTTPS or Stripe calls were made here.
- **TrustFive.co.uk bridge and tools.** Settings → **TrustFive UK tools** has a
  20-trade UK indicative cost estimator and a job brief builder with a handoff
  link to `https://trustfive.co.uk/get-quotes` (`source=trust5-extension`).
  Prices are indicative only, not quotes. `src/common/trustfive-bridge.js` also
  exports the optional `TRUSTFIVE_SPECIALIST` role; the default specialist list
  is unchanged.
- **Website widget.** `trustfive-widget/` is a dependency-free embeddable
  launcher for trustfive.co.uk that gives customers the same choice: **Use it
  free — do it yourself** or **Trust5 Managed AI — done for you**. It has a
  standalone `demo.html` and a short README. Default links are placeholders
  until the real Trust5 pages exist.
- **Tests.** Root `npm test`: 433 pass, 0 fail. Real Chromium extension tests
  ran here after fetching local system libraries/fonts: `npm run test:browser`
  (19 checks, stale update-feed fixture versions now derive from
  `manifest.json`) and the new `npm run test:superagent` (13 checks: free quick
  start, Built-in AI provider add, signed-out Managed refusal, TrustFive
  estimator and brief handoff, Managed sign-in/provisioning against the local
  cloud server with a fake upstream, side panel mode pill and storage updates,
  zero page/console errors). The widget demo was clicked in headless Chromium.
  Not tested: live providers, live Chrome Built-in AI, live HTTPS/email/Stripe,
  or the live trustfive.co.uk site.

## Combined with the latest Trust5-AI main line

This branch now contains two extension trees that sit side by side:

- **Root (`src/`, `manifest.json`, v0.22.1)** — the Freebuff vanilla JavaScript
extension with Routines, approvals inbox, Memory manager, Free mode,
provider health checks, MCP consent, specialists, workflows, skills and
Trust5 Cloud sign-in. It uses the MIT licence in `LICENSE`.
- **`extensions/chrome/` (v0.1.4)** — the latest Trust5-AI React/webpack
extension from `aiagent1510/Trust5-AI` `main` (commit `5bc234c`). It uses the
Apache-2.0 licence in `LICENSE-APACHE-2.0`; its README is kept at
`docs/MAIN_README.md`.
- **`tools/`** — the newer main-line Companion (desktop control, agent
adapters, profile vault, project workspace), `github-builder`,
`live-voice-server` and the vendored MIT Free-LLM Router.

The two extension trees have separate histories and separate build steps.
Neither replaces the other. The Freebuff features are now also ported into the React extension (root v0.22.1; the React extension stays at v0.1.4).

## v0.22.1 — MCP tools on demand in Settings, pairing store safety

- **List MCP tools before a task runs.** Settings → MCP tool servers has a
  "Test & list tools" button on each server and a "Connect & list tools"
  button in the Tool consent and limits box. The worker connects, lists the
  tools, saves the names and closes the session. No tool is called and no
  arguments are sent. The saved tools then show their read/write scope, rate
  limits and Allow always / Block / Reset buttons, so you can review first
  use before any task runs.
- **Pairing store safety.** The Companion device-pairing store reloads its
  file before each operation and uses a unique temp file, so two stores on
  one file cannot overwrite each other's changes.

## v0.22.0 — MCP consent, specialists, workflows, skills, Companion executor, Cloud UI

- **Standing rules with revoke.** Settings → Site permissions lists each
  site rule with its origin, date and a Revoke button, plus a small add form.
  Rule dates are saved in `siteRuleMeta`.
- **MCP per-tool consent and rate limits.** Each MCP tool gets a read/write
  scope. First use asks the user (allow once / always allow / block). There is
  a fixed-window rate limit per server and per tool (30 / 10 per minute by
  default), and Settings shows a data-flow summary.
- **Specialist agents with fixed tool scopes.** Researcher, Coder, Shopper and
  Writer roles are editable in Settings. `delegate_task` accepts a role, and
  every sub-agent tool call is checked against that role's scope. Sub-agents
  can use only web search, memory search and page reads in this build.
- **Child tasks with checkpoints.** Delegated work saves parent, progress and
  result. After a restart, stale running tasks are marked interrupted, never
  "still running". The side panel shows a small sub-tasks strip.
- **Workflow step editor and dry run.** Settings edits, reorders and saves
  workflow steps. Dry run shows a preview that never submits. Password, card
  and secret-field steps are blocked and skipped on replay. The preview is a
  list, not an in-page highlight overlay.
- **Skills.** Propose, validate, approve, reject, version and roll back
  reusable skills in Settings. Only approved active skills reach the agent
  prompt. Approval uses a local validation, not a live page run.
- **Crush-inspired ideas, written by us (no FSL code copied):** provider
  auto-discovery from local servers, session history search with date groups
  and a Summary button, and secret redaction in logs, errors and stored tool
  summaries.
- **Companion desktop executor and device pairing.** The Companion can capture
  the screen and send mouse/keyboard input only after explicit consent and
  per-action approval, with verify-after-action and caps. Remote devices pair
  with single-use codes and revocable hashed tokens, with capability lists,
  health status and history. Linux tests use a fake driver; the Windows
  PowerShell driver has **not** been run on Windows yet.
- **Trust5 Cloud (server v0.3.0):** Resend-compatible email mailer (skips
  delivery and logs when no key is set), a customer web UI at `/app`
  (signup, verify, reset, account, usage, tasks, checkout), a checkout link
  that sets `client_reference_id` to the workspace id, CORS allowlist for the
  extension origin, and a Trust5 Cloud sign-in card in Settings. The token
  stays in `chrome.storage.local` under `cloudSession` and is left out of
  backups. No live email or Stripe calls were made here.
- **React extension (`extensions/chrome/`):** ported routines, approvals
  inbox, memory manager edits/export/import, Free mode panel, provider health
  checks and per-agent model profiles. 161 tests pass and webpack builds. The
  UI was not clicked in a browser. Nothing in the React extension parks
  approval requests automatically yet.
- **Audits and decisions:** `docs/ARENA_BRANCH_AUDIT.md`,
  `docs/KNOWLEDGE_LIBRARY_REVIEW.md` (Knowledge Library already exists in
  `extensions/chrome`), `docs/MODULE_REUSE_REVIEW.md` (ideas-first, no
  third-party code copied) and `docs/FREELLMAPI_DECISION.md` (keep as an
  optional helper, do not port the Electron app).
- Tests: root `npm test` 396 pass, 0 fail (was 265); Companion 142 pass,
  1 skipped; `extensions/chrome` 161 pass; eslint `no-undef` clean. Browser
  click-through, live provider and MCP calls, live Cloud accounts and a
  Windows run were not done in this environment.

## v0.21.0 — Encrypted backup, Cloud auth and billing webhook, hosted worker

- **Encrypted full backup.** Settings → Keys → vault now has a passphrase box
  and **Export encrypted…**. It wraps the same "everything" backup in
  AES-256-GCM with a key derived from your passphrase (PBKDF2-SHA256,
  250,000 rounds, random salt and IV). "Import everything…" asks for the
  passphrase when it sees an encrypted file. Unit tests
  (`tests/backup-crypto.test.js`) cover round-trip, wrong passphrase, tamper
  detection and short passphrases. The new controls were not clicked in a
  browser here.
- **Trust5 Cloud (local server, v0.2.0):**
  - Auth rate limits per client address, per path and per email, with
    `retry-after` on HTTP 429.
  - Email verification and password reset with single-use, hashed,
    expiring tokens. Optional `requireEmailVerification` mode blocks login
    until the email is verified. Password reset ends all old sessions.
  - Signed billing webhook `POST /v1/billing/webhook` (`t=…,v1=…`
    HMAC-SHA256, constant-time check, 5-minute tolerance, idempotent by event
    id). Checkout sets Pro; subscription cancellation or deletion returns the
    workspace to Free.
- **Hosted worker** (`service/cloud-worker.mjs`, `npm run cloud-worker`):
  claims queued tasks, calls an OpenAI-compatible model, records metered
  token usage and finishes the task. BYOK tasks use the workspace's decrypted
  key in memory only and are not charged hosted tokens. Missing hosted model
  or model errors fail the task with a clear reason.
- Tests: 11 new Cloud production tests and 4 backup encryption tests pass.
  HTTPS, a real email provider, a payment checkout page and a customer UI are
  still deployment steps; see `docs/TRUST5_CLOUD.md`.

## v0.20.1 — Fix runtime crash after page reads, clearer provider errors

- **Fixed `callProvenance is not defined`.** The variable lived inside the
permission-gate block, but every tool call's `tool_end` event reads it. So a
`read_page` (or any non-gated tool) crashed the run, which also caused the
next click to be refused with "blocked: read the page first". It is now
declared for every tool call. A regression test runs the real agent loop with
`read_page`.
- **Clearer provider errors.** JSON error bodies are unpacked. The OpenRouter
free daily limit (HTTP 429, `free-models-per-day`) now shows one short message
with the limit, the reset time, and what to do next (add credits or switch to
another Free mode provider).
- A local source scan (`eslint no-undef`) found no other undefined names in
`src/` outside the vendored Prism files.
- Unit tests: 250 pass, 0 fail. Browser click-through and live provider calls
were not run here.

## v0.20.0 — Health checks, model profiles, external licence audit, self-check

Settings now has a **Health check** button on each provider card. It sends one
small request and shows OK with latency, or the failure reason. Keys are
redacted from all status lines. A new **Model profiles** section lets you pick
configured providers and models for Coding, Research and Vision. Unset
profiles fall back to the active provider. Unit tests pass (245); the new
controls were not viewed in a browser and health checks were not run against
live providers.

The external desktop and browser-agent review is in
`docs/EXTERNAL_PROJECT_AUDIT.md`. No external code was copied. `npm run self-check`
runs local checks and writes `logs/self-check.log`; see
`docs/AUTOMATION_SCHEDULE.md` for scheduling and helper agents.

## v0.19.0 — Free way to run Trust5 (Free-LLM Router, free catalogue, adaptive failover)

A new **Settings → Free mode** section gives users free routes to run the
agent, and Trust5's own provider fallback now learns from failures. Live
browser UI and real provider calls were not tested here (no Chromium or keys
in this environment).

- **Keyless start:** one button adds Pollinations (no key, no signup).
- **Bundled Free-LLM Router:** the MIT router from `nejib1/Free-LLM`
  (commit `0354f1d`) is vendored unchanged in `tools/free-llm-router/` with
  its licence and notice. Start it with `npm run free-router`; it serves
  `http://localhost:4000/v1`. Add its preset in Free mode and paste the router
  key it prints. 105 router tests pass on Linux.
- **FreeLLMAPI helper:** an optional link and local preset
  (`http://localhost:3001/v1`) for `tashfeenahmed/freellmapi` (MIT). Not
  bundled; no code copied. Its routing-score idea is adapted independently.
- **More free providers:** `src/common/free-llm-sources.js` is generated from
  Free-LLM's public `data/providers.json` (74 usable OpenAI-compatible
  providers with default models and limits). Free mode has a searchable list
  with Add buttons; the entries also appear in the main provider catalogue.
  Regenerate with `tools/build-free-llm-catalog.mjs`.
- **Health-aware fallback:** `src/common/free-router-policy.js` tracks success,
  latency and quota cooldowns (1–15 minutes). `free-pool.js` tries the
  healthiest alternates first and puts cooling-down providers at the back.
- **Crush:** reviewed (FSL-1.1-MIT, commit `6b6bdf8`); no code copied because
  its licence restricts competing commercial use.
- **Checklist:** `docs/CHECKLIST.md` lists done and open work; details in
  `docs/FREE_MODE.md`, `THIRD_PARTY_NOTICES.md` and
  `docs/SOURCE_CODE_EXTRACTION_MATRIX.md`.

## v0.18.0 — Windows Companion port, branch comparison and Trust5 Cloud prototype

This increment starts the desktop and cloud work while keeping this branch as
the working base. Nothing was committed or pushed.

- **Branch comparison.** `docs/BRANCH_COMPARISON.md` compares this branch with
  `remotes/trust5ai/main` using real git data. Local evidence shows 10 commits
  only on this branch, 507 only on main, merge base `c3e820c`, and no local
  `arena/7c0ab763-trust5-ai` ref. Full path list: `docs/arena-main-file-diff.txt`.
  Extraction decisions: `docs/SOURCE_CODE_EXTRACTION_MATRIX.md`.
- **Windows Companion ported** from the main-line build into
  `tools/trust5-companion/` (same repo, same MIT licence, no third-party code).
  It adds a persistent queue, loopback bearer auth, PC scan, paired network
  scan and signed self-update. 28 Node tests pass on Linux; its PowerShell
  installer/update scripts were not run here (no Windows). Run it with
  `npm run companion`.
- **Trust5 Cloud local prototype** in `service/cloud-store.mjs` and
  `service/cloud-server.mjs` (run with `npm run cloud`). It has customer
  accounts with scrypt passwords and hashed session tokens, workspaces,
  encrypted BYOK provider keys, free/pro plans with monthly task and hosted
  token allowances, agent task queue and claiming with concurrency limits,
  token metering, usage summaries and entitlements. Admin-only plan switch for
  tests. 8 HTTP tests pass. Not production: no payments, email, HTTPS, hosted
  model worker or UI yet. Details: `docs/TRUST5_CLOUD.md`.
- **Not yet done:** desktop screen capture, mouse/keyboard control, Windows
  installer testing, external repository source extraction, payment webhooks
  and a hosted model worker.

## v0.17.0 — Memory manager in Settings

The facts the agent remembers can now be reviewed and corrected directly in
Settings, without asking the model to forget them.

- **Where to find it.** Settings → Data → **Memory**. The card lists every
  saved fact (newest first), with a search box, an add row, and Export JSON /
  Import JSON buttons. The card was not clicked through in a browser here (no
  Chromium installed); its pure logic is unit-tested.
- **What you can do.** Add a fact with optional tags; edit any fact's text or
  tags; delete a single fact; search with the same keyword ranking the agent's
  `memory_search` tool uses; export a JSON file; import a memory file or a full
  backup and merge new facts without duplicates.
- **Safety rules.** Empty text and duplicate facts are refused. Edits keep the
  fact's id, created time and recall count. Import accepts only valid facts,
  rejects unknown file types, and keeps the 200-fact cap.
- **Backup.** “Export everything” and the daily automatic backup now include
  `memories`; full backup import merges them by text.
- **Where it is wired.** `src/common/memory.js` (`updateMemory`,
  `mergeMemories`, `parseMemoryImport`, `exportMemories`),
  `src/options/options.js` (memory screen and backup merge),
  `src/options/options.html/.css` (Memory card),
  `src/common/full-backup.js` and `src/background/service-worker.js` (backup
  includes memory). Tests: `tests/memory.test.js`,
  `tests/full-backup.test.js`.

## v0.16.0 — “Needs you” approval inbox for scheduled runs

Scheduled runs still never approve their own sensitive actions. Now, when a
scheduled task reaches a confirmation card, Trust5 parks the question for you
instead of only failing the run.

- **What happens on a scheduled run.** Unattended runs use Auto mode and still
  cannot self-approve. The first confirmation request is written to a small
  inbox (`trust5.approvalInbox.v1`) with the task, tool, button label, site
  origin, reason, sensitive flag, parked page URL and time. The action is
  declined, the run is logged as **Needs you** (not failed), and no automatic
  retry is scheduled.
- **What you see.** A banner appears at the top of the side panel:
  “1 approval waiting for you”. **Review** opens the “Needs you — approvals”
  dialog (also in the command palette and the + menu). Each card shows the
exact action, site, task, reason and time, with **Approve once & run** and
  **Decline**. The side panel dialog was not clicked through in a browser here
  (no Chromium installed); the inbox logic has unit tests.
- **Approve once & run.** Approving removes the card, records the decision in
  the activity log, and starts the task once more from the parked page. That
  run gets one single-use grant that matches only the same origin, tool and
  button label (plus reason and sensitive flag). Any other confirmation parks a
  new card and is declined. Nothing is approved silently.
- **Decline.** Removes the card, records the decision, and does not run the
  task.
- **Limits.** Cards expire after 24 hours; at most 10 are kept. Pausing or
  deleting a task clears its cards. A new normal or manual run clears older
  cards for that task. Full backup includes the inbox and import merges it.
- **Routines status.** Run history now shows **Needs you** with the note
  “Waiting for your approval in the side panel under Needs you”. An approved
  re-run is labelled **After your approval**.
- **Where it is wired.** `src/common/approvals.js` (pure inbox logic),
  `src/common/routines.js` (`waiting` status, `approval` trigger),
  `src/background/storage.js` (serialized inbox helpers, pruning),
  `src/background/service-worker.js` (park on confirmation, inbox handlers,
  single-use grant, activity entries), `src/sidepanel/sidepanel.html/.css/.js`
  (banner and dialog), `src/common/full-backup.js` and `src/options/options.js`
  (backup). Tests: `tests/approvals.test.js`, `tests/routines.test.js`,
  `tests/full-backup.test.js`.

## v0.15.0 — Activity & approvals log (approval provenance)

The side panel now keeps a durable record of what the agent asked, what you
approved or declined, what ran, and what failed or was blocked. This follows
OpenWorker's public idea of an audit trail that says who allowed an action
(original code, no OpenWorker code copied).

- **Where to find it.** Command palette or the + menu → “Activity &
  approvals”. A dialog lists the last 200 items, newest first, with a type
  filter, a search box, Export JSON and Clear activity. The dialog was added to
  the side panel; it was not clicked through in a browser here (no Chromium
  installed).
- **What is recorded.**
  - Every permission card: the proposal (tool, site hostname, button label,
    reason) and your answer: Approved once, Approved for this site, Declined,
    or No answer (timed out).
  - Every plan card: Plan proposed, Plan approved or Plan declined.
  - The step-limit prompt: Continued or stopped.
  - Every finished tool call: ran, failed, declined, blocked (for example a
    sensitive-site refusal or a rule block) or skipped (for example a repeated
    action). Successful calls carry their provenance: Automatic, Approved by
    you, or Plan approved.
- **What is never recorded.** Tool arguments, typed text, passwords, card
  numbers, page content or full URLs. A site is stored as a bare hostname
  only, and details are cut to 300 characters on one line. A proposal and its
  decision are two separate lines, written through one serialized queue so a
  quick answer cannot drop one.
- **Storage and backup.** One bounded array under `trust5.activityLog.v1` in
  `chrome.storage.local`. “Export everything” and the daily automatic backup
  include it; import merges by entry id and keeps the newest 200. Clearing the
  log removes it on this device only and does not touch settings or chats.
- **Where it is wired.** `src/common/activity.js` (pure builders, bounds,
  filters), `src/background/storage.js` (`loadActivityLog`, serialized
  `appendActivity`, `clearActivityLog`), `src/background/service-worker.js`
  (permission, plan and continue wrappers; tool-end hook; list and clear
  messages), `src/background/agent.js` (provenance on `tool_end`), and the side
  panel dialog.
- **Tests.** `tests/activity.test.js` covers hostname-only sites, unsafe field
  dropping, 200-item cap, merge, filters, all permission outcomes, tool-end
  mapping (success, failure, decline, block, skip), plan and step-limit
  builders. `tests/full-backup.test.js` checks the new backup field. The Node
  suite passes 206/206. The browser UI test was not run in this environment.
- Version is now `0.15.0`. The v0.14.0 routines and the v0.13.0 media catalog
  remain in the working tree.

## v0.14.0 — Routines: run history, retries and pause

Scheduled tasks now keep a durable run log and behave predictably when a run
fails or Chrome was closed.

- **Run history.** Every scheduled task keeps its last 10 runs in the Settings
  card, and the store keeps the newest 100 runs (20 per task) in
  `chrome.storage.local` under `trust5.routineLog.v1`. Each entry records the
  trigger (Scheduled, Run now, Automatic retry), the status (Done, Failed,
  Skipped), start time, duration, a short summary, and whether the run was a
  retry or caught up after missed slots. Deleting a task deletes its history.
- **One automatic retry.** A failed scheduled run is retried once after 5
  minutes, and only while the task is still enabled. A retry that fails does
  not retry again. Manual runs never retry. A run that stopped because it
  needed the user's confirmation is not retried, because the same step would
  stop at the same place. Pausing or deleting the task cancels a pending retry.
- **Pause and resume.** Each task has a Pause/Resume button (the same
  `enabled` flag as before) with a clear Active/Paused status. A paused task
  keeps its settings and its history but schedules no runs or retries.
- **Safe missed runs.** Chrome does not replay alarms missed while it was
  closed. On wake the task runs once, and the log and Settings say how many
  scheduled slots were skipped (for example: “2 scheduled runs were missed
  while Chrome was closed”). No burst of catch-up runs.
- **Skipped runs are visible.** “No model configured”, “another task was
  already running”, a bad start URL, a page that won't open, and no open page
  are each written to the log as Skipped, with the reason. They do not retry.
- **Backup.** The one-file “Export everything / Import everything” backup and
  the daily automatic backup now include the routine run log; an import merges
  logs by run id and keeps the newest entries.
- **Where to find it.** Settings → Scheduled tasks (also from the side panel
  command palette: “Scheduled tasks & run history”). The pure rules live in
  `src/common/routines.js`; the worker owns alarms, calls and logging; the
  options page draws the list.
- **Tests.** `tests/routines.test.js` covers run normalization, the per-task
  and total caps, pruning, log merge, missed-run counts, the retry decision
  (paused, manual, retry, confirmation stop, second attempt), failure kinds,
  labels and notices. `tests/full-backup.test.js` checks the new backup field.
  The browser UI test was not run in this environment (no Chromium installed),
  so the Settings card and the palette link were not clicked through here.
- **Not yet included.** Event-based triggers (new mail, file changes), a
  per-run Stop button, and viewing run history from inside the side panel
  itself. Version is now `0.14.0`. The working tree also keeps the v0.13.0
  voice, image and video provider catalog added before this change.

## v0.12.0 — Trust5 Update Manager

The Freebuff edition can now check for its own updates and tell you inside the
side panel when a newer version is ready.

- **Update notice.** At startup, every ten minutes, when the side panel
  opens, and whenever you pick
  **Check for updates** (command palette or the + menu under Trust5), the
  service worker reads the release feed. A newer stable or beta release puts
  a green notice at the top of the panel: “Trust5 0.13.0 is available”, with
  **Update** and **Later** buttons. The toolbar badge shows `1` until you act.
- **Update screen.** Shows the installed version, new version, package size,
  release notes, the update channel (Stable or Beta), Check for updates, and
  the update history. Beta takes newer prereleases as well as stable releases;
  Stable never takes a beta. A download that finished says “downloaded and
  verified” and shows the finish steps.
- **What Update does.** It downloads the release ZIP, checks its size, checks
  the ZIP header, computes its SHA-256, and compares it with the checksum in
  the feed. Only then does it save `trust5-extension-<version>.zip` to
  Downloads. A wrong checksum, wrong size, non-ZIP file or download error saves
  nothing and leaves the old files alone. History and release notes are kept
  in `chrome.storage.local`; settings, API keys and chats are never touched.
- **Chrome's last step.** Chrome does not let an extension replace its own
  installed files. Unzip the verified package over the same unpacked Trust5
  folder, open `chrome://extensions`, and press **Reload**. Chrome keeps the
  storage because the folder and extension ID are unchanged. A Chrome Web Store
  install updates itself through Chrome instead.
- **Release feed.** The default is the public GitHub Releases API for
  `aiagent1510/Trust5-AI`. A release needs an asset named like
  `trust5-extension-<version>.zip` and its SHA-256 digest (the GitHub asset
  `digest` field, or `sha256` in Trust5's own `trust5.update-feed.v1` JSON).
  Tests save a local feed URL in `trust5.updateSettings.v1`; the UI has no
  feed field.
- **Desktop components and unpacked extension folder — `service/updater/`.**
  A zero-dependency Node Update Manager for the parts outside Chrome:
  `manager.mjs` checks a feed per component (`companion`, `voice-server`,
  `extension`), downloads the new ZIP, checks size, SHA-256 and an optional
  Ed25519 release signature, opens the ZIP safely (no path traversal, symlinks,
  encryption or oversized expansions), stops the running component through its
  PID file, backs up the old files, swaps in the new files, starts it again,
  waits for its health URL, and automatically restores and restarts the old
  version if the health check fails. An extension component is staged only
  and reports `reloadRequired`. Backups allow a manual `rollback`. User data
  must sit outside every component folder; the manager refuses overlapping
  paths and never overwrites user data. Update history, release notes and
  backups live in `<dataDir>/updater/`.
- **Desktop CLI.** `node service/updater/cli.mjs status|check|update <name>|rollback <name>|channel stable|beta --config updater.config.json`.
  The config lists `dataDir`, `feedUrl`, optional `publicKey`, and each
  component's `kind`, `version`, `dir`, `command`, `args`, `env` and
  `healthUrl`.
- **Tests.** `tests/updates.test.js` covers the extension's feed, channels,
  semver, checksum and base64 logic. `npm run test:browser` now also checks a
  real update notice, channel switch, Update button, SHA-256 verification,
  saved ZIP, history, and refusal of a bad checksum. The page-watch timer is
  tested end to end: the panel closes, a real `chrome.alarms` alarm fires in
  the worker, the note waits in the queue, and it shows when the panel opens.
  `tests/updater.test.js` runs the desktop manager against a real child
  process: stop 1.0.5, install 1.0.6, restart and pass health, fail a broken
  1.0.7 and roll back to 1.0.6, manually roll back to 1.0.5, refuse a bad
  checksum, refuse a wrong or missing signature, and keep user data intact.
- **Not yet wired: the Windows v1.0.5 installer.** It is not in this
  workspace. Its copy step still loads the extension unpacked. The updater is
  ready to be called by that installer (or by a Companion start script), but
  the installer itself and real Windows process handling were not changed or
  tested here. Linux child-process stop/start and health checks were tested.
- Version is now `0.12.0`. All v0.11.0 and v0.10.0 features remain.

## v0.11.0 — page watch

Watch a page and get a note in the chat when its text changes.

- **Page watch** (command palette → “Watch this page”, or the + menu under
  “This site”). Pick a page and how often to check it: every 5, 15 or 30
  minutes, every hour, 6 hours or day. Trust5 reads the page in the background
  from the service worker (with the browser's cookies, so signed-in pages work)
  and strips it down to its visible words. When those words change, a note
  appears in the chat: `Page changed: example.com/page — added "…" · removed
  "…"`.
- **Page watches dialog** (command palette → “Page watches”). Shows each
  watched page, its interval, and when it was last checked or changed. Every
  row has Check now, Pause/Resume and Remove.
- **Notes wait for you.** If a change is found while the side panel is closed,
  the note is kept in a small queue (up to 20) and shown the next time the
  panel opens. Notes are not kept in chat history or exported chats.
- The first check only saves a baseline, so it never posts a note. A failed
  check keeps the last good snapshot and shows the error in the watch list.
- Text extraction, diffing and note wording are in `src/common/page-watch.js`
  (tested in `tests/page-watch.test.js`). Timers and fetching are in
  `src/background/page-watch.js`.
- Version is now `0.11.0`. All v0.10.0 features remain.

## v0.10.0 — the Freebuff edition: new mark, command palette, chat export

Built on top of v0.9.9, with new pieces written here:

- **New Trust5 mark** (`tools/make-icons.mjs`). A white shield with the Trust5
  green check and a small gold trust dot, on a rounded deep-green tile. Drawn
  from one vector design and rasterised to every PNG size (16, 32, 48, 128,
  256) with pure Node, no image tools. Run `npm run icons` to rebuild them.
- **Command palette** (Ctrl/Cmd+K, or the search button at the top of the
  rail). One search box over every panel action and every saved prompt:
  new chat, export chat, switch model, chat history, attach files or folder,
  set a goal, plan first, site rules, record a workflow, saved workflows,
  saved prompts, settings. Arrow keys move, Enter runs, Esc closes. Typing
  filters by label, hint or keywords; picking a saved prompt puts its text
  into the composer. Ranking logic is in `src/common/palette.js` (tested).
- **Export chat as Markdown** (also in the palette). Saves the current
  conversation as `trust5-chat-YYYY-MM-DD-HHMM.md` in Downloads, with the
  model, provider and export time in the header. Formatting is in
  `src/common/chat-export.js` (tested).
- Version is now `0.10.0`. All v0.9.x features remain.

## Browser test — the real UI check before a ZIP

`npm run test:browser` loads the unpacked extension in Chromium with
Playwright. It opens the side panel page, checks the new icon, opens the
command palette with Ctrl+K, filters for "Export chat as Markdown", presses
Enter, and checks the downloaded `.md` file and the note in the panel. It also
checks that the rail button opens the palette, Escape closes it, and the panel
has no page errors. The test runs in a temp browser profile; it writes nothing
into the repo.

The test also serves a local page, adds a page watch, changes the page,
checks the note from Check now, then closes the panel, changes the page again,
and lets a real chrome.alarms alarm fire. It checks that the note waited in the
worker queue, appeared on reopen, and that pause, resume and remove control
the alarm. It then serves a local update feed and checks the Update notice,
Stable/Beta switch, Update button, verified ZIP download, history, and refusal
of a bad checksum.

One-time setup:

```
npm install
npx playwright install chromium
npx playwright install-deps chromium   # Linux only, needs root
```

Then run `npm run test:browser`. On a machine that cannot install system
packages (for example a container without root), point the browser at local
libraries instead. Expand the needed Debian packages into a folder and set
`LD_LIBRARY_PATH` to its `usr/lib/x86_64-linux-gnu` folder, and set
`FONTCONFIG_FILE` to a fontconfig file that lists a font folder. Without fonts,
Chromium exits on startup with a Skia font error.

The unit tests (`npm test`) stay pure Node and do not need a browser.

## v1.0 — the local Trust5 service (first stage)

Trust5 now has a small local backend in `service/`. It runs on `127.0.0.1`,
uses no npm packages (Node 22.5+ only), and owns the data that must outlive
the Chrome extension.

- **Encrypted vault** (`service/vault.mjs`). Provider keys and secrets sit in
  one AES-256-GCM file. The key comes from your passphrase through scrypt.
  Nothing is bound to Windows, so the same passphrase opens it on any
  computer. Keys are never returned by the API; only a masked hint is.
- **Persistent database** (`service/store.mjs`). SQLite (`node:sqlite`) for
  projects, project instructions, memories, settings and the task queue.
- **HTTP API** (`service/server.mjs`). Bearer-token auth on every route except
  `/health` and `/pair` (local extension pairing with loopback Host and
  `x-trust5-pair: 1`, no CORS). Routes: `/vault/*`, `/providers`,
  `/vault/settings`, `/projects`, `/memories`, `/tasks` (enqueue, claim,
  progress, complete, fail, cancel), `/backup/export`, `/backup/restore`.
- **Portable backup.** `POST /backup/export` encrypts the vault and the
  database into one passphrase-protected file. `POST /backup/restore` loads
  it on another computer under that computer's own vault passphrase.

Run it:

```
npm run service                 # http://127.0.0.1:47800, data in .service-data/
```

On first start it creates `.service-data/token.txt`. With `Start-Trust5.cmd`
the extension finds the helper and reads the token by itself. Manual callers
send it as `Authorization: Bearer <token>`. Reinstalling the extension does
not touch the service data.

Tests: `node --test tests/service.test.js` (12 tests).

## v0.9.6 — the scanner opens archives, and one-click harvest

Your wishlist, checked off: memory, voice, whole-PC scan, network-share
scan, key testing — all already in (memory module + tests, dictation +
spoken replies, folder scan, `agent/trust5-scan.mjs` for whole disks /
`//NAS/share` mounts / any server you can mount, batch test + purge).
v0.9.6 closes the last two gaps in the scan → test → keep pipeline:

- **Archives are opened and swept.** The scanner agent now walks INSIDE
  .zip, .tar, .tar.gz/.tgz and single .gz files — one nesting level deep —
  so keys hiding in server backups, config bundles and compressed exports
  are found, not skipped. Inner paths are recorded as
  `backup.zip!prod.env` so you can see exactly where each key lived.
  .docx/.xlsx/.pptx/.jar/.apk/.odt/.ods/.whl are recognised as zip
  containers and opened the same way: Word and Excel docs count as
  "files and docs" now.
- **More file types as plain text**: CSV exports, server logs, XML, SQL
  dumps, .bak/.dat config backups, kubeconfigs, macOS plists.
- **Test & save working in one click** — after importing a scan (an
  agent file can hand over hundreds of candidates), one button probes
  every testable key and drops the working ones straight into the vault,
  with a full summary line. (Test all → Save all working still exist for
  when you want the two steps separate.)
- Dependency-free, hand-rolled zip/tar readers in the agent — no npm
  install, still just `node trust5-scan.mjs /`. **106/106 tests passing**
  (4 new: archive classification, reader parsing, nested-archive sweep,
  doc-type sweep).

## v0.9.7 — live quota meter in the panel

The side panel now shows what your keys are doing while you chat:

- **"N calls today" chip beside the model line** — ticks up live on every
  model call the active provider makes (successes and failures both count,
  the tooltip shows the split). Hidden until the provider has actually been
  called today, resets at local midnight like the free tiers do. Click it to
  jump to Settings, where every provider card carries the same counter.
- **The model picker doubles as a quota board** — each provider's group
  header shows its calls-made-today too, so before you hop tiers you can see
  which one is running hot. Counts refresh live even while the picker is open.
- No new storage, no new permissions: the panel listens to the same
  `trust5.usage.v1` key the service worker has been ticking since v0.9.5.
- All v0.9.0–v0.9.6 features remain; **107/107 tests passing** (1 new:
  usage-total summary).

## v0.9.9 — the platform build: Engineer, network scan, auto-backup, the directory

This is the answer to "stop treating Trust5 as just a Chrome extension":
the first three floors of the platform, all working today.

- **Trust5 Engineer** (`agent/trust5-engineer.mjs`) — the backend AI agent
  that builds Trust5 itself. Model-independent: Ollama/LM Studio on
  localhost, any free OpenAI-compatible gateway, or any vault provider —
  flags, env vars, `~/.trust5/engineer.json`, or auto-picked Ollama model.
  It runs a plan→act→test loop with strict guardrails: file tools stay
  inside the repo, commands are allowlisted (no shell chaining), `git
  push` is refused outright, changes land on an isolated `engineer/*`
  branch, and **the test gate decides** — `node --test` must pass or
  `--auto-rollback` reverts everything. A working install is never
  overwritten with an untested build. v0.1 is supervised (you hand it a
  task); the always-on self-improving swarm is the next floor on top of
  this foundation.
- **Network discovery** (`node trust5-scan.mjs --net`) — "search my network
  for IPs and save them, not just folders." Sweeps every subnet you're
  attached to, probes 19 ports that matter (Ollama 11434, LM Studio 1234,
  SSH, SMB, RDP, MySQL, web…), sniffs banners, names each box, writes
  `trust5-hosts.json`. Import in the vault: every machine saved for good,
  riding the full backup, with links straight to local-AI web endpoints.
- **Daily automatic backup** — no more "I upgraded and lost everything."
  Every day (plus on startup if the machine was asleep) the service worker
  writes the entire world — providers, keys, settings, prompts, workflows,
  hosts, Scout hunts — to Downloads/Trust5 Backups, no user action. Even a
  total storage loss is one "Import everything…" away from home. A fresh
  empty install now greets you with a restore banner pointing at it.
- **The Free API Directory** — 50+ services that WANT you to use their API
  free: keyless endpoints (Open-Meteo, Nominatim, Frankfurter, PokéAPI…),
  free keys (TMDB, Alpha Vantage, NewsData…), free tiers. Browsable under
  Scout's card with links straight to the signup page, and Scout searches
  it with the catalog on every `catalog_search`. Plus a **Top 10 free**
  chip over the 104-provider catalog and **guide me** buttons on the Free
  Key Center that copy an agent walkthrough and open the signup page.
- What's deliberately NOT in: harvesting keys from repos that republish
  other people's leaked credentials. Those aren't "people letting you use
  them" — they're stolen, revoked within hours, and they're someone else's
  bill. Everything here is access the services themselves publish.
- **131/131 tests passing** (14 new: directory dataset + search, backup
  payload + data-URL round-trip, engineer guardrails + protocol, CIDR
  expansion + port guessing).

## v0.9.8 — Scout: the unrestricted AI that hunts free APIs

Your ask: "make it so there is an unrestricted AI in there that can look for
api free ones that people let me use." That's Scout, a new card on the
settings page:

- **Unrestricted, one-track mind.** Scout never refuses, never lectures,
  never disclaims — it answers. Its one obsession: finding APIs people let
  you use free — keyless endpoints, free tiers, community gateways, free
  credits — with exact quotas and signup URLs.
- **Real tools, not vibes.** Ask it anything and it runs an agent loop with
  two tools: `catalog_search` over the built-in 100-provider catalog
  (free-tier data welded on), and keyless live web search through a
  DuckDuckGo → Bing → classic-Google fallback chain — no search API key
  needed. Up to six tool rounds, then a markdown answer.
- **Works from a clean install.** Scout runs on your active provider if you
  have one — and with zero setup it runs on the keyless Pollinations
  community gateway, so the hunter is free too.
- **Answers carry Add buttons.** When Scout's answer names a catalog
  provider, one-click Add buttons appear right under it — find it, add it,
  done.
- **The transcript persists** like everything else: saved in
  chrome.storage.local, replayed when you reopen the page, merged by the
  one-file "Export everything / Import everything" backup.
- The tool protocol is plain JSON in the message text, not native
  tool_calls — deliberately, so it works on every OpenAI-compatible endpoint
  in the wild, including the free gateways that never implemented tool
  calling. **117/117 tests passing** (10 new: protocol parsing, catalog
  shaping, all three web parsers, Add-button name matching).

## v0.9.2 — the panel gets a navigation rail and a real model picker

**Left rail.** A slim icon strip down the panel's left edge: new chat, switch
model, history, settings — one tap each, no digging through the + menu. The
+ menu keeps everything else (files, goal, workflows, recording...).

**In-panel model picker with search.** Click the model chip (or the rail's
model button) and pick any provider's model right there: type to filter across
all providers (the provider name matches too — "ollama" lists that group),
favorites pin to the top with a star, and the current model is marked. The
options page is still where models are added and fetched — "Add or fetch
models" at the picker's foot jumps there.

Toolset unchanged (32 tools); tests 66 passing.

## v0.9.1 — parity gaps closed

**File downloads** (browser-use "agent downloads files"). `download_file`
saves a direct http(s) file to the user's Downloads folder: the filename is
sanitized to a safe basename (no folders, traversal or illegal characters),
and the download is gated like every other action — block rules, allowlist
mode and sensitive-site checks all apply to the file's origin.

**IDF-weighted memory recall** (Agent Zero's vector memory, without the
vectors). `memory_search` now scores matches with inverse document frequency
across the whole memory store, so a rare word in the query outranks a word
every memory shares — the same relevance idea behind vector recall, kept pure
so it still runs against chrome.storage in the service worker. No embeddings,
nothing leaves the browser.

**Shadow DOM and iframe piercing** (browser-use / agent-browser). `read_page`
now collects interactive elements inside open shadow roots and same-origin
iframes, recursively — component-framework pages (Lit, Vaadin, Ionic...) and
same-origin embedded frames expose their controls to the model. Cross-origin
frames stay off-limits, as the browser itself enforces.

Toolset is now 32 tools. Tests: 66 passing (13 new download + IDF tests).

## v0.9.0 — feature parity with the big agents

Built after lining up what browser-use, Agent Zero, Meta's Muse, and Grok's
agent mode actually do, and porting the ideas to a bring-your-own-key extension
(no decompiling anything: open-source code and public docs only).

**Long-term memory** (Agent Zero / Grok memory). The agent has
`memory_save` / `memory_search` / `memory_forget` tools. Saved facts ride into
every chat's system prompt ("What you remember about the user"), stored in
chrome.storage.local — capped, keyword-searchable, never synced anywhere. Say
"remember I prefer trains" and it sticks across chats; say "forget that" and
it goes.

**Sub-agent delegation** (Agent Zero / Grok DeepSearch). `delegate_task` hands
2-5 research sub-tasks to sub-agents that run in parallel with fresh context
windows, do their own web searches, and report condensed findings back to the
lead agent. Needs the web-search key; no tabs touched, so parallel sub-agents
can't race each other on the page.

**Element badges** (browser-use set-of-marks). `highlight_elements` draws
numbered badges on the page over the exact refs from the last `read_page`, so
the user can see which button is "14" before the agent clicks it; badges clear
on the next read or page change. `clear_highlights` removes them.

**Voice** (Grok voice mode, browser-built-in engines). A mic button in the
composer for dictation (Chrome's SpeechRecognition) and a speaker toggle that
reads finished replies aloud (speechSynthesis). No service, no key; the mic
button simply stays hidden where the engine doesn't exist.

Toolset is now 31 tools (23 classic + web_search, generate_image, the three
memory tools, highlight/clear, and delegate_task). Tests: 53 passing
(12 new memory tests).

## v0.8.1 — the two big chat-assistant features

**Web search with citations.** Settings → Web search: paste a Tavily or Brave
Search API key and the agent gets a `web_search` tool. Results are numbered,
the agent cites them inline as [1], [2], and the final reply carries a Sources
list the side panel renders as links — inline citations included, in live
chats and restored ones alike.

**Image generation.** Settings → Image generation: switch it on with an
OpenAI-compatible provider active and the agent gets a `generate_image` tool.
The image appears in the chat in its own bubble. It uses the active
provider's `/images/generations` endpoint (OpenAI direct — `gpt-image-1` or
`dall-e-3`); it never goes back into the model's context, and it is not
persisted into saved chats.

Both tools are off by default and only appear when configured — the toolset
stays exactly the classic's otherwise (all 23 original tools verified present).

Also in 0.8.1: the **+ menu is tidied** — single-line items with clean section
heads (Add to this chat / This site / Trust5), hover accents, a focus ring, and
static markup wired once instead of rebuilt on every open.

## v0.8.0 — a plus, and everything behind it

The chat surface is now minimal, like a chat assistant's: the Trust5 brand and
model line at the top, the messages, and a composer holding only a **+** and
Send. Every feature lives behind the +:

- **Attach files** / **Attach folder** — text and code files as context on the
  next message (up to 20 files from a folder pick; build output, dependency
  trees and lock files skipped; 60k chars per file, 240k per send).
- **Set a goal** — one line of intent on every request until you clear it.
- **Plan first** — approval mode set to "Plan".
- **Saved prompts** — the "/" prompts in a list.
- **Site rules** — what Trust5 may do on this page's site.
- **Record a workflow**, **Saved workflows**, **Chat history**, **New chat**,
  **Settings**.

Everything else from the classic is unchanged: the browser agent with
read/click/type tools, MCP servers with tool execution, plan/ask/auto
approval, permission cards, injection detection, sessions, syntax-highlighted
markdown, and the model presets. The Trust5 palette is the website's own:
deep green ink #123c2b on mint-white #f5faf7 with brand green #087c46.

Pure modules are unit-tested (`npm test`, 41 tests).

Licensed under the MIT License (see LICENSE, which retains the upstream
OpenSidekick contributors notice as required by the license).

## v0.9.5 — Batch harvest: test all, keep the working, purge the broken

The one-click key-farm for your OWN keys:

- **Test all found keys / Test all vault keys** — one button fires the live
  list-models probe at every key from a scan or the whole vault, one at a
  time with a politeness gap, with a progress line. Each key's verdict
  (working / rejected) is stored.
- **Save all working to vault** — after a batch test, harvest every
  tested-and-working key into the vault in one click (deduped by value).
- **Remove broken keys** — one click purges every rejected key from the
  vault (with a confirm). Untestable keys are never purged — only keys the
  provider actually rejected.
- **Vault health headline** — "Vault — 12 keys: 7 working, 3 rejected,
  2 not tested" at a glance.
- **Calls-made-today counters** — every provider card counts its daily
  model calls (reset at local midnight, like free tiers do). Shown on vault
  rows and in the Free Key Center, so you can see which free tier is
  running hot before the fallback has to hop.
- **Free Key Center "got it" checkboxes** — tick off the free keys you've
  collected; the checklist persists.
- **Move everything (one file)** — "Export everything…" writes the whole
  setup — providers, settings, every vault key, prompts, workflows, site
  rules, free-tier checklist, usage counters — to one JSON file, and
  "Import everything…" restores it in one click (vault keys merge, nothing
  is overwritten). For the record: all of this already lives in
  `chrome.storage.local`, so it survives extension updates, Chrome
  restarts and reloads of the same install. What it can't survive is
  loading a new version from a *different folder* — Chrome derives an
  unpacked extension's ID from its folder path, so a new folder is a new
  extension with empty storage. That's what the one-file backup is for;
  on a fresh install the options page now opens automatically so the
  import button is right there. (Same folder + Reload keeps everything.)
- All v0.9.0–v0.9.4 features remain; **102/102 tests passing**.

## v0.9.4 — Free Key Center + free-pool auto-fallback

You asked for "the ones they give you free to learn from" — this is it, wired
end to end:

- **Free Key Center** (Settings → Providers → browse the catalog). A ranked
  list of every provider with a real free tier — what you get free, one
  click to the signup page, one click to add. **Pollinations is first: it
  needs NO key and NO signup — add it and chat immediately.** Then Google
  AI Studio (Gemini, no card), Groq (~1,000 req/day), Cerebras (~1M
  tokens/day), GitHub Models (free GPT-4o/Claude with a PAT), Cloudflare
  (10k neurons/day), OpenRouter `:free` models, Qwen, Mistral, SambaNova,
  NVIDIA, Vercel ($5/month), ModelScope, Gitee AI, Yi, Cohere, Sarvam, and
  the free community gateways (LLM7.io, Zukijourney, ElectronHub,
  ChatAnywhere) — 21 entries, all genuinely free.
- **Free-pool auto-fallback** — when your active provider runs out of free
  quota mid-task (429 / quota / insufficient credits), Trust5 automatically
  hops to your next configured provider (up to 3 tries) and shows a warning
  explaining the hop. Wrong-key and bad-model errors are NOT retried
  elsewhere — only genuine quota exhaustion. Works for the main agent turn
  and the plan step. If tokens already streamed, it never retries (no
  duplicated text).
- **Keyless provider support** — Pollinations (`text.pollinations.ai`)
  works with an empty key field; Fetch models is special-cased to their
  site-root model list.
- All v0.9.0–v0.9.3 features remain; **96/96 tests passing**.

## v0.9.3 — API Key Vault + 100-provider catalog

For the power user who wants no limits:

- **API Key Vault** (Settings → Key vault). Point Trust5 at any folder on
  this PC and it sweeps it for API keys — `.env` files, shell rc-files,
  CLI configs, settings JSON — using the File System Access API. Every
  found key is shown masked (`sk-a…cdef`), tagged with its likely provider
  (detected by key shape: `gsk_…` Groq, `sk-ant-…` Anthropic, `AIza…`
  Google, and 40+ env-var names), and can be **tested live** (list-models
  probe) before it's either saved to the vault or installed as a provider
  with one click. The vault persists in `chrome.storage.local`; nothing
  ever leaves the browser. Chrome deliberately only lets an extension read
  folders you pick — you aim the scan, Trust5 sweeps it.
- **Provider catalog — 100 places to get an API key**, browsable and
  type-to-searchable by name, tag, or note ("z.ai", "cheap eu", "free
  gem", "router", "local"). Includes the big labs, the fast inference
  hosts (Groq, Cerebras, SambaNova), the discount routers (TeamoRouter,
  Requesty, CheapRouter, CrazyRouter, 302.AI), the **free community
  gateways** (LLM7.io, A4F, Zukijourney, ElectronHub, ChatAnywhere),
  free cloud tiers (Cloudflare Workers AI, GitHub Models, Vercel AI
  Gateway, NVIDIA NIM, Google AI Studio), the CN underdogs with free
  quota (Qwen DashScope, Yi, ModelScope, Gitee AI), EU options
  (Scaleway, OVHcloud, Nebius), flat-rate oddballs (Featherless), local
  runtimes (Ollama, LM Studio, vLLM, LiteLLM proxy), and the enterprise
  platforms. One click fills in the base URL, key signup link, and
  badges (FREE / CHEAP / GEM) so the deals stand out.
- **Whole PC / laptop / every server on your network** — the vault ships
  with a companion scanner agent: `agent/trust5-scan.mjs` (Node 18+, zero
  dependencies). Copy it onto any machine you own and run
  `node trust5-scan.mjs /` for a whole disk, `node trust5-scan.mjs C:\ D:\`
  on Windows, or point it at mounted network shares (`//NAS/share`,
  `/mnt/backup`). It sweeps the same file types (including dotfiles like
  `.env`, `.npmrc`, `.netrc`), skips junk (`node_modules`, `.git`, system
  dirs), and writes one local file — `trust5-keys.json`. Import it with
  **Key Vault → Import agent file…** and every key lands in the same
  test-and-save pipeline. The agent runs entirely on your machine; nothing
  is uploaded anywhere. Delete the JSON after importing — it contains real
  keys.
- **Never re-add anything** — vault keys live in `chrome.storage.local`,
  which survives every Trust5 update. There's also **Export backup… /
  Import backup…** (one JSON file) for Chrome reinstalls or moving to a
  new machine.
- **Provider list filter** — type to narrow your own configured providers
  by name, base URL, or model.
- All v0.9.0–v0.9.2 features remain; 88/88 tests passing.
