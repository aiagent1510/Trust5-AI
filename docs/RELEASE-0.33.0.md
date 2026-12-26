# Trust5 0.33.0 release set (built on Linux, 21 December 2026)

This file lists the deliverables, test report, verification matrix, install steps and open blockers for the v0.33.0 platform build. Artifacts are in `dist/release/` (build output, not committed). Build them again with:

```
node platform/scripts/build-installer.mjs
```

On Linux this needs `zip`, `unzip` and `makensis` (NSIS 3). On Windows install NSIS and pass `MAKENSIS=<path to makensis.exe>`. Internet access is used for the portable Node Windows zip and the llama.cpp Windows CPU release.

## 1. Deliverables (dist/release)

| # | Deliverable | File | Size | Notes |
|---|---|---|---|---|
| 1 | Windows installer EXE | `Trust5-Setup-0.33.0.exe` | 21.4 MB | Real NSIS 3 / MUI2 installer, PE32 GUI executable (`MZ` header). Built-in portable Node 22.14.0 win-x64. Unsigned in this local build. |
| 2 | Desktop application | `Trust5-Desktop-0.33.0.zip` + inside the EXE | 31.6 MB | Desktop server, UI, Companion, CLI, extension UI, Node runtime. |
| 3 | Companion package | `Trust5-Companion-1.0.2.zip` | 0.12 MB | Companion source, DPAPI helper, public key. |
| 4 | CLI package | `Trust5-CLI-0.33.0.zip` | 0.19 MB | `platform/` + `service/` for `node platform/bin/trust5.mjs`. |
| 5 | llama.cpp runtime package | `Trust5-llama-runtime-0.33.0.zip` | 26.5 MB | Real `llama-b13584-bin-win-cpu-x64.zip` from llama.cpp GitHub releases, digest checked when published. |
| 6 | Chrome extension package | `Trust5-Chrome-Extension-0.33.0.zip` | 0.55 MB | Unpacked source package for the Web Store listing. Chrome updates it only through the Web Store. |
| 7 | First-run setup wizard | Built into desktop app | — | 15 screens with real progress, errors, cancel/retry/resume, optional HF token. |
| 8 | GitHub release workflow | `.github/workflows/platform-release.yml` | — | Tests, `package-linux` job (EXE + packages + manifest + website artifacts), Windows build job, signing, immutable stable check, release publish. |
| 9 | Signed release manifest | `manifest.json`, `release-public-key.pem`, `SHA256SUMS.txt`, `RELEASE-NOTES-0.33.0.md` | — | Ed25519-signed, 7 components, verified with `release.mjs verify`. This local build uses an ephemeral key; production must provide `TRUST5_RELEASE_PRIVATE_KEY`. |
| 10 | Update Centre | Desktop panel + `update-centre.mjs` | — | Installed/latest versions, notes, progress, health, retry, rollback; Chrome always Web Store managed. |
| 11 | Test report | This file, section 3 | — | Commands and results below. |
| 12 | Feature verification matrix | This file, section 4 | — | Tested here vs not tested here. |
| 13 | Installation instructions | This file, section 2; `docs/PLATFORM.md`; `platform/site-source/docs.html` | — | User steps and build steps. |
| 14 | Website integration files | `platform/site-source/` and built `dist/website/` | — | Ready to upload to trustfive.co.uk. |
| 15 | Changed files | This file, section 5; `git show --stat HEAD` | — | |
| 16 | Remaining blockers | This file, section 6 | — | |

`dist/release/SHA256SUMS.txt` has the exact checksum of every file. The installer checksum is also in `Trust5-Setup-0.33.0.exe.sha256`. `dist/release-report.json` has sizes, checksums, key source and website state.

## 2. Installation instructions

For a user on Windows 10/11 x64:

1. Download `Trust5-Setup-0.33.0.exe` from the trustfive.co.uk download page (the page shows it only after the signed manifest verifies).
2. Run the EXE. Windows may show a SmartScreen prompt because this build is not code-signed yet.
3. Click Next, then Install. No administrator password is needed (per-user install to `%LOCALAPPDATA%\Trust5`).
4. The installer copies files, creates Start Menu and desktop shortcuts, registers per-user startup and Chrome Native Messaging, starts the Companion, and opens Trust5 Desktop.
5. Follow the 15-step wizard: Welcome, what Trust5 installs, permissions and privacy, hardware, recommendation, local or cloud, model download, provider discovery, Chrome pairing, Companion, network discovery, chat test, browser-tool test, health check, ready.
6. If Chrome does not have the extension, open the Trust5 listing in the Chrome Web Store, install it, then open Trust5 once in Chrome to pair.

Uninstall from Windows Settings or `%LOCALAPPDATA%\Trust5\Uninstall.exe`. It keeps settings, credentials, models and logs unless the user chooses to delete them.

## 3. Test report

Run on Linux (Node v24.22.1, Chromium via Playwright, NSIS 3.08 from Ubuntu packages):

| Check | Result |
|---|---|
| `node --test platform/tests/*.test.mjs` | 56 pass, 0 fail |
| `node platform/tests/desktop-e2e.mjs` (Chromium) | 11 checks pass, 0 page errors (includes 15 wizard steps in the UI, HF form error, local app detection) |
| Website check in Chromium (local server, `/tmp/t5-site-check.mjs`) | Built site with signed manifest shows 0.33.0, verifies the Ed25519 signature in the browser, shows the installer link and SHA-256; site without a manifest shows “Not published yet” and hides the installer button; 0 page errors |
| `node platform/scripts/release.mjs verify --manifest dist/release/manifest.json --public-key dist/release/release-public-key.pem` | `Manifest OK (7 releases, channel stable).` |
| `file dist/release/Trust5-Setup-0.33.0.exe` | `PE32 executable (GUI) Intel 80386 ..., for MS Windows, 8 sections` |
| `node platform/scripts/build-installer.mjs` | Built EXE, 7 packages, 26.5 MB llama.cpp runtime, signed manifest (verified in script), website folder. Portable Node bundled from nodejs.org. |
| Root extension tests (`npm test`) | 512 pass, 0 fail |
| Companion tests (`node --test src/*.test.cjs` in `tools/trust5-companion`) | 142 pass, 0 fail, 1 skipped (143 tests) |
| `node tools/doctor.mjs` | 8 passed, 1 warning, 0 failed |

New automated tests in v0.33.0:

- `platform/tests/installer.test.mjs`: 15 wizard steps in order, state, resume after cancel.
- `platform/tests/hf-integrations-website.test.mjs` (7 tests): Hugging Face repository parsing; Q4_K_M pick, licence, vision projector, SHA-256 required, token only in Authorization header and never in model data/URLs, gated/private/missing errors, malformed token refused; custom model persistence and runtime use; optional local app detection (Jan, LM Studio, Ollama, AnythingLLM needs key); website release gate (unsigned, wrong key, tampered, non-HTTPS URL); website build copies files, refuses secrets, publishes no manifest unless it verifies; server routes (HF add stores token securely, custom models list, download uses saved token, Jan/AnythingLLM join the central registry with no duplicate, missing AnythingLLM key disables it until a key is added, setup run stores HF token without echoing it).
- `platform/tests/installer-scripts.test.mjs`: static checks for the NSIS script (MUI2, per-user, shortcuts, HKCU Run, native host key, uninstall data choice, no HKLM/force-load) and for the build script/workflow (makensis, Node zip, llama asset, MZ header, manifest signing, website gate, no private key write, artifact uploads).

## 4. Feature verification matrix

| Area | Verified here | Not verified here |
|---|---|---|
| NSIS installer EXE | Compiled to a real PE32 GUI EXE with bundled Node, shortcuts, HKCU Run, PS1 invocation, uninstaller with data choice | Running the EXE on Windows, SmartScreen, actual shortcut/registry behaviour, PS1 execution |
| 15-step wizard | Step list, order, fresh run, failure + retry, cancel + resume in tests; 15 steps completed in Chromium UI | Real hardware, real model download and verification on Windows |
| Hugging Face support | Repo parsing, Q4_K_M pick, mmproj pick, sha256 required, token header only, gated/private errors, custom model store, server route, CLI `model add-hf/list/remove-hf` | Real HF API call with a real read-only token, real gated download |
| Optional AnythingLLM / Jan | Detection against fake endpoints, registry insert, needs-key handling, UI button exercised in Chromium | Real AnythingLLM/Jan/LM Studio/Ollama processes |
| Local AI engine | Runtime install/start/stop/restart, chat, streaming, JSON, tools, vision with fake llama-server (earlier tests); llama.cpp release lookup now walks recent releases because GitHub `latest` is tag-only | Real llama-server binary run, real Qwen3.5 4B download, CPU/GPU offload, vision projector run |
| Website gate | Node tests for missing/invalid/tampered/non-HTTPS; Chromium check of built site and site without manifest | Deployment on trustfive.co.uk, live TLS/CSP headers |
| Release manifest | Ed25519 sign + verify, 7 components now include CLI, artifact signatures, checksums, website build | Publishing on GitHub Releases, CI run, production signing key |
| Update Centre | Download, signature/checksum refusal, rollback, data preservation, Chrome never managed (earlier tests) | Real updater run on Windows, real GitHub release download |
| Chrome extension | Package zip built; Web Store-only messaging in UI/update centre/site | Chrome Web Store listing, upload, review, real Chrome update confirmation |
| Desktop UI | Chromium E2E: load, local AI start + verify, chat, wizard, providers, HF error, local detect, update error, diagnostics, settings/logs, no page errors | Visual review by a person; Windows app-mode/tray use |

## 5. Changed files for v0.33.0

New:

- `platform/src/huggingface.mjs` — Hugging Face resolve, SHA-256 requirement, token header only, custom model store.
- `platform/src/local-integrations.mjs` — optional local AI app detection.
- `platform/src/website.mjs` — website release gate (signature required), secret scanner, site builder.
- `platform/installer/Trust5-Setup.nsi` — NSIS MUI2 per-user installer.
- `platform/scripts/build-installer.mjs` — builds EXE, packages, signed manifest, checksums, website folder, report.
- `platform/site-source/` — `index.html`, `download.html`, `release-notes.html`, `docs.html`, `privacy.html`, `troubleshooting.html`, `updates.html`, `styles.css`, `site.js`.
- `platform/tests/hf-integrations-website.test.mjs`.
- `docs/RELEASE-0.33.0.md`.

Changed:

- `platform/src/download.mjs` — optional `token` bearer header for verified downloads.
- `platform/src/llama.mjs` — `lookupModel` option, `setCustomModels`, token pass-through, `fetchLlamaRelease` walks recent releases.
- `platform/src/installer.mjs` — 15 wizard screens with new ids; `context` passed to handlers.
- `platform/src/network-discovery.mjs` — ports 3001 (AnythingLLM) and 1337 (Jan), AI host classification.
- `platform/src/release-manifest.mjs` — `cli` component added.
- `platform/src/update-centre.mjs` — CLI is updatable.
- `platform/src/server.mjs` — HF model routes, custom model list, token storage, setup token context, local integration detection route, provider re-enable on key add, version fallback 0.33.0.
- `platform/bin/trust5.mjs` — new wizard handlers, optional HF token in `setup`, `model add-hf/list/remove-hf`, `integrations detect`.
- `platform/desktop/index.html`, `platform/desktop/app.js` — wizard HF token field, model download button, HF model form, optional local AI detect button.
- `platform/installer/Trust5-Setup.ps1` — skip self-copy when source equals install dir, version 0.33.0.
- `platform/installer/Trust5-Setup.iss` — default version 0.33.0.
- `platform/tests/installer.test.mjs`, `desktop-e2e.mjs`, `installer-scripts.test.mjs` — 15 steps, 11 E2E checks, NSIS/build checks.
- `.github/workflows/platform-release.yml` — llama asset lookup fix, new `package-linux` job with NSIS, manifest verify, release and website artifact uploads.
- `package.json`, `package-lock.json`, `manifest.json` — version 0.33.0.
- `README.md`, `docs/PLATFORM.md`, `docs/CHECKLIST.md`, `docs/DEVELOPMENT_BACKLOG.md` — v0.33.0 entries.

## 6. Remaining blockers

1. **Code signing certificate** — the installer EXE is real but unsigned. Windows SmartScreen will warn until the Trust5 Authenticode certificate is applied (for example with `signtool` in the CI build job).
2. **Production release signing key** — the local manifest was signed with an ephemeral key in `/tmp` (never committed). Set `TRUST5_RELEASE_PRIVATE_KEY` (and the matching public key in the desktop app, website and `installer/release-public-key.pem`) in GitHub secrets before publishing.
3. **GitHub remote and release publishing** — this workspace has no git remote and no GitHub token. Commits are local. To publish: add the remote, push, create a tag, run the release workflow with `publish=true`; it refuses to overwrite a stable release.
4. **Windows execution** — the EXE, `Trust5-Setup.ps1`, `.cmd`, `.vbs`, tray icon and Windows startup/Native Messaging registry keys were built and checked statically, not run on a real Windows PC.
5. **Chrome Web Store** — the extension package is built, but listing, upload, review and the final listing URL (`CHROME_STORE_LISTING` in `platform/site-source/site.js`) need the Trust5 Web Store account. Chrome confirms the real installed version.
6. **Live model and provider runs** — no real Hugging Face token, cloud API keys, 2.8 GB Qwen3.5 download, GPU offload or vision test was run here. Trust5 only marks a model ready after the real tests pass.
7. **Website deployment** — `dist/website/` must be uploaded to trustfive.co.uk, with `releases/manifest.json` and `releases/release-public-key.pem` from the real signed release (and the installer EXE at the URL in the manifest).
