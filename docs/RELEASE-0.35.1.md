# Trust5 0.35.1 — fix CUDA runtime lookup and use the bundled llama.cpp runtime

Built and tested on Linux, 21 December 2026. Rebuild with `node platform/scripts/build-installer.mjs`.

## Problem

The Setup wizard failed at the "Local AI recommendation" step with:

`Step "recommendation" failed: The llama.cpp package did not contain llama-server.`

Cause: on a PC with an NVIDIA GPU, `resolveLlamaAsset` in `platform/src/llama.mjs` could pick the `cudart-llama-bin-win-cuda-12.4-x64.zip` asset. That zip only has CUDA runtime DLLs, not `llama-server.exe`. It matched the Windows x64 CUDA filter and came before the full `llama-...-bin-win-cuda-...` zip in the GitHub release asset list.

## What changed in 0.35.1

1. **Asset selection:** `cudart-...` zips are never selected as the main llama.cpp package. CUDA PCs select the full `llama-b<ver>-bin-win-cuda-12.4-x64.zip` package.
2. **CUDA DLL companion:** when a CUDA package is selected, `resolveLlamaAsset` also attaches the matching `cudart-llama-bin-win-cuda-<same version>-x64.zip` as a companion with its own SHA-256. `installRuntime` downloads both zips, verifies both checksums and extracts both into the staged runtime folder.
3. **Bundled runtime adoption:** `serverBinary()` now finds `llama-server` inside `installDir` or beside the desktop data folder (`<Trust5>\runtime\llama`) and adopts it with version `bundled`. The Windows installer already ships llama.cpp there, so the wizard does not download a runtime on a normal install.
4. **PS1 copy list:** `Trust5-Setup.ps1` now includes `runtime` when it copies files from a source folder, so the bundled runtime is not left behind when the script runs outside the NSIS payload.
5. **Clearer error:** a package without `llama-server` now throws a `SetupError` with code `download_failed`, a Retry hint and the option to use the bundled runtime or Cloud mode.
6. **Tests:** `platform/tests/llama-verify.test.mjs` now covers CUDA/cudart asset selection (including a cudart-only release), CUDA companion download and extraction, and bundled runtime adoption without network.

## Verification

| Check | Result |
|---|---|
| `node --test platform/tests/*.test.mjs` (live tests opt-in) | 76 tests: 75 pass, 1 skipped, 0 fail |
| Live GitHub API check of `resolveLlamaAsset` (b13584) | `win-cuda` → `llama-b13584-bin-win-cuda-12.4-x64.zip` + companion `cudart-llama-bin-win-cuda-12.4-x64.zip`; `win-cpu` → `llama-b13584-bin-win-cpu-x64.zip`, no companion |
| Manifest signature verify | OK (7 releases) |
| Installer build | `dist/release/Trust5-Setup-0.35.1.exe`, 37.23 MB, PE32, bundles llama.cpp b13584 Windows CPU runtime |
| EXE SHA-256 | `042615a4e0501e87300e46279fd8b741026fe395adad526334ac8c415df4b23a` |

## Known limits

- Not run on a real Windows PC with an NVIDIA GPU. The CUDA selection and cudart companion extraction were tested with the live GitHub asset list and fake zips.
- Linux llama.cpp releases now publish `.tar.gz` files; this build selects `.zip` assets only. Linux runtime download is not changed in this patch.
- Code signing, publishing, Chrome Web Store listing and website upload remain blocked as listed in `docs/RELEASE-0.35.0.md`.

## Changed files in 0.35.1

- `platform/src/llama.mjs` — exclude `cudart` from main assets, attach and install the cudart companion, adopt bundled `llama-server`, structured missing-server error.
- `platform/installer/Trust5-Setup.ps1` — copy `runtime` in the standalone copy list.
- `platform/tests/llama-verify.test.mjs` — cudart selection, companion extraction and bundled adoption tests.
- `package.json`, `package-lock.json`, `manifest.json`, `platform/src/server.mjs`, `platform/installer/Trust5-Setup.iss`, `platform/installer/Trust5-Setup.nsi`, `platform/installer/Trust5-Setup.ps1` — version 0.35.1.
- `docs/RELEASE-0.35.1.md`, `README.md`, `docs/PLATFORM.md`, `docs/CHECKLIST.md`, `docs/DEVELOPMENT_BACKLOG.md`.
