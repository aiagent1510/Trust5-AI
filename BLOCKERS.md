# TrustFive Agent — Blockers and decisions

Status: **Phases 0–3 are built and tested in source. Phase 4 source pipeline is
built, but a signed release is blocked until a code-signing certificate is
supplied.** An unsigned development installer can be built on Windows with a
SmartScreen warning.

## Remaining blocker

| # | Prerequisite | Status | What is needed |
| --- | --- | --- | --- |
| 1 | Code signing certificate | **Missing** | Put the base64 `.pfx` in the GitHub secret `WINDOWS_CERTIFICATE_BASE64` and its password in `WINDOWS_CERTIFICATE_PASSWORD`. The workflow imports it per user and passes the thumbprint to `signtool`. Tag releases fail without these secrets. Never commit certificate material. |

SmartScreen behaviour cannot be verified until a signed installer exists.

## Prerequisites resolved for this build

| # | Prerequisite | Decision |
| --- | --- | --- |
| 1 | Chrome extension ID | Fixed development ID `ffbhpfbnjblaomhnaokegekcbaglbolb`, derived from the RSA public key added to `manifest.json` as `"key"`. The same ID is in `versions.lock.json`, `hooks.nsh`, bridge config, Rust `EXPECTED_EXTENSION_ID` and portable templates. `verify-pins.mjs` fails if any copy differs. A Chrome Web Store build must replace the key, ID and store URL together. |
| 2 | Extension GitHub repo URL | `https://github.com/aiagent1510/Trust5-AI` (from the `trust5-next` git remote). Root workspace has no remote and was not pushed. Release branch name recorded as `main` in `versions.lock.json`; confirm before publishing. |
| 3 | Desktop app identity | The new Tauri v2 shell (`apps/desktop`) is the TrustFive Agent desktop app. It replaces the old Node desktop window for this product. It does not wrap OpenSky. The existing `platform/` app stays untouched for v0.49 compatibility. |
| 4 | DevAssets interface contract | No external DevAssets binary was supplied. `packages/vault/src/devassets.mjs` is the stable adapter/stub the scanner and desktop call. It is backed by the encrypted SQLite vault with the exact specification schema. Swap this file if a real DevAssets API arrives. |
| 5 | Kunji interface contract | Kunji is unavailable. The scanner uses regex-only detection and logs `kunji_unavailable` once per scan. `packages/scanner/src/identify.js` accepts a future `{ identify(candidate) }` object. |
| 6 | Code signing certificate | Still missing. See remaining blocker above. |

## Specification conflicts resolved

1. **Node version.** The specification pins Node.js 20.11.1 LTS. Node 20 does
   not include `node:sqlite`, and the project rule is zero new runtime npm
   dependencies. The sidecar pin is **Node 24.22.1 LTS** (SHA-256 verified
   against `SHASUMS256.txt`). This is recorded in `versions.lock.json` as
   `nodePinDeviation` and checked by `scripts/verify-pins.mjs --online`.
2. **Extension link.** The fixed ID above is used in `allowed_origins`,
   `hooks.nsh`, Rust and portable `install-bridge.cmd`. The older v0.49 runtime
   pairing path still works for existing installs. Store publication still
   needs the real Chrome Web Store ID and key.
3. **Vault location and format.** The new Agent vault is SQLite WAL at
   `%APPDATA%\TrustFive\vault.db` with DPAPI-protected `key.bin`, as specified.
   The old v0.49 `.service-data/vault.json` AES-GCM vault is separate and is not
   migrated automatically. Existing users re-scan their folders into the new
   vault. `%APPDATA%\TrustFive\` is removed by uninstall.
4. **Tauri config brand paths.** Tauri resolves `../brand/...` relative to
   `apps/desktop/src-tauri`, so the build keeps copies in `apps/desktop/brand/`
   refreshed from root `brand/` by `scripts/prepare-resources.mjs`. Root
   `brand/` remains the source of truth.
5. **Extra vault resource.** `tauri.conf.json` bundles `resources/vault` in
   addition to `resources/scanner` and `resources/bridge`. Scanner and bridge
   import the vault package by relative path, so the sibling folder is
   required at runtime.

## What starts after the certificate is supplied

1. Add the two GitHub secrets.
2. Push a tag `agent-v0.1.0` (or run the workflow in signed mode).
3. Confirm the signed installer, portable zip and `SHA256SUMS.txt` on GitHub
   Releases.
4. Run the manual clean-Windows-10 VM smoke test from `PHASE_4_DONE.md`.
