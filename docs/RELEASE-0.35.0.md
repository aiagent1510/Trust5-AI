# Trust5 0.35.0 — setup recovery for slow or dropped downloads, low disk, low memory, antivirus locks and offline use

Built and tested on Linux, 21 December 2026. Build output is in `dist/release/` and `dist/website/` (not committed). Rebuild with `node platform/scripts/build-installer.mjs`.

## What changed in 0.35.0

1. **Shared recovery layer (`platform/src/recovery.mjs`).** Every setup failure becomes a `SetupError` with a stable `code` (`offline`, `network_dropped`, `slow_download`, `disk_full`, `low_memory`, `file_locked`, `download_refused`, `server_busy`, `model_missing`, `download_failed`, `download_interrupted`, `unknown`), a plain message, a next-step `hint`, `retryable` and `details.keptPartial`. Helpers: `classifyFailure`, `classifyRuntimeFailure`, `checkDiskSpace`, `checkMemoryForModel`, `preflightNetwork`, `retryFileOp`, `errorToPayload`.
2. **Slow or stuck downloads.** `download.mjs` aborts a transfer that makes no progress for `stallTimeoutMs` (default 90 s) with `slow_download`. The `.part` file is kept and the hint tells the user to click Retry to resume from the saved part.
3. **Dropped downloads.** Mid-transfer stream errors and connection resets become `network_dropped`; the `.part` file is kept and the next attempt sends `Range: bytes=<saved>-` to resume. A completed `.part` is verified and renamed without network.
4. **Low disk space.** Before any network request, `downloadVerified` and the runtime model download read free space with `statfsSync` (injectable `statfsImpl`) and stop with `disk_full` when needed bytes plus margin (512 MB for direct downloads, 256 MB inside the runtime; a kept `.part` lowers the need). A disk that fills mid-transfer returns `disk_full` and keeps the partial file.
5. **Low memory.** `checkMemoryForModel` requires model size plus 2.5 GB RAM (or enough VRAM) before the wizard starts `llama-server`; `llama.mjs` reads the raw `llama-server` log after a failed start and turns allocation/OOM lines into `low_memory` with a hint to close apps, pick a smaller model or use Cloud mode.
6. **Antivirus file locks.** `retryFileOp` retries lock-type errors (EBUSY, EPERM, EACCES, EDEADLK, sharing violation) with growing delays, then reports `file_locked` with an antivirus allow-list hint. Write and rename of model files, runtime staging rename and `llama-server` spawn `EACCES` errors are covered; logs with access-denied / in-use text are classified too.
7. **Offline use.** `preflightNetwork` checks reachability without throwing. The wizard recommendation step defers the runtime download instead of failing; a local model that is already on disk needs no network; offline cloud mode still finishes the wizard; the download error says to reconnect and click Retry or choose Cloud mode. `TRUST5_OFFLINE=1` forces offline mode.
8. **Wizard and UI.** `state.error` now stores `code`, `hint`, `retryable` and `keptPartial`; the desktop UI shows the hint and a kept-partial note and sets `data-code` and `data-retryable` on `#setup-error`. `wizardHandlers` is exported for tests. The cancel signal is passed through to the download.
9. **Tests.** New `platform/tests/recovery.test.mjs` (15 tests) covers the classifier, slow/stalled download + Range resume, dropped connection + resume, offline download, busy/refused/missing HTTP responses, disk-full preflight and mid-transfer, low memory preflight and OOM log, antivirus lock on retry/write/spawn, offline preflight, wizard structured error persistence and Retry, wizard offline local/cloud/cached flows, and low-memory check before start. Desktop E2E now makes the download fail once with a recoverable error, checks the hint and `data-code`, then completes all 15 steps on Retry.

## Verification (Linux, this VM)

| Check | Result |
|---|---|
| `node --test platform/tests/*.test.mjs` (live tests opt-in, skipped here) | 74 tests: 73 pass, 1 skipped, 0 fail |
| `platform/tests/recovery.test.mjs` | 15 pass |
| `platform/tests/desktop-e2e.mjs` (Chromium) | 11 checks pass, 0 page errors; setup hint shown and retry completed |
| Root `npm test` | 512 pass, 0 fail |
| Manifest signature verify | OK (7 releases) |
| Installer build | OK; `Trust5-Setup-0.35.0.exe` 37.23 MB (39,036,337 bytes), PE32, bundles portable Node 22.14.0 and llama.cpp b13584 Windows CPU runtime |
| EXE SHA-256 | `2fbb10f50af263acce3e14b50dd6d72f6eafaf85893fde4ef2deba019570a3e5` |
| Website build | `dist/website/` rebuilt with the signed manifest and public key |

## Final deliverables (dist/release)

| Deliverable | File | Size |
|---|---|---|
| Windows installer (real NSIS PE32) | `Trust5-Setup-0.35.0.exe` | 37.23 MB |
| Desktop app package | `Trust5-Desktop-0.35.0.zip` | 31.57 MB |
| CLI package | `Trust5-CLI-0.35.0.zip` | 0.20 MB |
| Companion package | `Trust5-Companion-1.0.2.zip` | 0.12 MB |
| llama.cpp runtime package | `Trust5-llama-runtime-0.35.0.zip` | 26.46 MB |
| Chrome extension package | `Trust5-Chrome-Extension-0.35.0.zip` | 0.55 MB |
| Backend and model metadata | `Trust5-Backend-0.35.0.zip`, `Trust5-Models-0.35.0.zip` | 0.08 MB, 0.00 MB |
| Manifest, public key, checksums, notes | `manifest.json`, `release-public-key.pem`, `SHA256SUMS.txt`, `RELEASE-NOTES-0.35.0.md` | — |
| Website | `dist/website/` | — |

Exact checksums: `dist/release/SHA256SUMS.txt`.

## Changed files in 0.35.0

- `platform/src/recovery.mjs` — new shared recovery module.
- `platform/src/download.mjs` — stall timeout, resume-keeping failures, disk preflight, lock retry, offline/dropped/disk/HTTP classification.
- `platform/src/llama.mjs` — disk preflight before model download, rename retry for runtime files, spawn error and raw log classification at start; injectable `statfsImpl`.
- `platform/src/installer.mjs` — structured `state.error` fields.
- `platform/bin/trust5.mjs` — exported `wizardHandlers`, offline handling, memory check before start, download signal and error classification.
- `platform/desktop/app.js` — recovery hint and kept-partial note in the wizard error box.
- `platform/tests/recovery.test.mjs` — new tests for every failure case.
- `platform/tests/desktop-e2e.mjs` — download failure, hint check and Retry in the wizard UI.
- `package.json`, `package-lock.json`, `manifest.json`, `platform/src/server.mjs`, `platform/installer/Trust5-Setup.ps1`, `platform/installer/Trust5-Setup.iss`, `platform/installer/Trust5-Setup.nsi` — version 0.35.0.
- `docs/RELEASE-0.35.0.md`, `README.md`, `docs/PLATFORM.md`, `docs/CHECKLIST.md`, `docs/DEVELOPMENT_BACKLOG.md`.

## Known blockers (unchanged)

1. **Code signing certificate** — the EXE is unsigned; SmartScreen warns until the Trust5 certificate signs it.
2. **Production release signing key** — local manifest uses an ephemeral key in `/tmp`; set `TRUST5_RELEASE_PRIVATE_KEY` in CI secrets and ship the matching public key.
3. **Publishing** — no git remote/token here; this branch is not pushed and no 0.35.0 release is published. Remote latest release is still `v1.0.2`.
4. **Windows execution** — the installer, PowerShell setup, `.cmd`/`.vbs`, tray icon, PATH change, registry and startup were built and statically tested, not run on a real Windows PC.
5. **Real antivirus scanner** — antivirus locks were simulated with read-only folders, EBUSY/EPERM/EACCES errors and lock-shaped logs; no real antivirus product was run here. Windows `statfsSync` was not run on NTFS.
6. **Chrome Web Store and website deployment** — listing and upload need the Trust5 Web Store account; `dist/website/` needs uploading with the signed `releases/` files and the 0.35.0 EXE.
7. **Full 4B model load / GPU** — not run on this 3 GB RAM, 2-core VM; live runtime proof remains the 0.34.0 Qwen2.5-0.5B CPU run.
