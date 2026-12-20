# Trust5 automatic update and recovery system

This page explains how a finished Trust5 update reaches an installed Trust5, how
the user installs it with one click, and what happens to their data.

## 1. From merge to release

1. A change is merged into `main`.
2. `.github/workflows/release-package.yml` runs on every push to `main`.
   It signs the PowerShell scripts with Authenticode, runs the Companion and
   manifest tests, builds the Chrome extension, packages the release ZIP,
   signs it with Ed25519, builds `Trust5-Chrome-v<version>.zip`, generates
   `trust5-release-manifest.json` and publishes a GitHub Release with tag
   `v<version>`.
3. The version is chosen automatically: the workflow reads the version in
   `tools/trust5-companion/package.json` and bumps the patch number until
   `v<version>` is a tag that does not exist yet. No one edits a version file
   by hand. Tags pushed manually (`v1.2.0`, `v1.2.0-beta.1`, `v1.2.0-dev.1`)
   use that tag's version instead.
4. Pull requests still run the same tests and packaging, but produce only an
   unsigned CI artifact. Nothing is published from a pull request.
5. When the Chrome Web Store secrets exist, the workflow also uploads the new
   extension to the Chrome Web Store.

Release channels in the extension:

| Channel | Version example | Who sees it |
| --- | --- | --- |
| Stable | `1.2.0` | Everyone on Stable (default), Beta and Development. |
| Beta | `1.2.0-beta.1` | Beta and Development users. |
| Development | `1.2.0-dev.1` | Development users only. |

A stable install never jumps to a beta or development build. The Companion
accepts `stable` and `beta` for its own release check; `beta` includes
prereleases.

## 2. Release manifest

`trust5-release-manifest.json` is a public asset on each GitHub Release:

```json
{
  "schema": "trust5.release-manifest.v1",
  "version": "1.2.0",
  "channel": "stable",
  "publishedAt": "2026-12-19T00:00:00.000Z",
  "minSupportedVersion": "0.1.0",
  "extensionVersion": "1.2.0",
  "companionVersion": "1.2.0",
  "notes": "Release notes",
  "migrations": [],
  "compatibility": { "chromeManifestVersion": 3, "minimumCompanionVersion": "0.1.0", "extensionStoragePreserved": true },
  "packages": {
    "release": { "name": "Trust5-Release-v1.2.0-<sha256>.zip", "url": "https://github.com/...", "size": 0, "sha256": "<sha256>", "signatureUrl": "https://github.com/..." },
    "chrome": { "name": "Trust5-Chrome-v1.2.0.zip", "url": "https://github.com/...", "size": 0, "sha256": "<sha256>" }
  }
}
```

It holds no secrets. The extension validates the schema, channel, HTTPS URLs
and SHA-256 before it uses anything. Releases without a manifest fall back to
the Chrome ZIP asset and its GitHub digest. Packages older than, or equal to,
the installed version are never offered (no downgrade). A release whose
`minSupportedVersion` is newer than the installed version is shown as needing
a one-time manual install.

## 3. How the extension updates

The extension runs an update check on start, every 60 minutes, and when the
user asks. It uses retry with exponential backoff (5, 10, 20, 40, 60 minutes)
after failures. With no update, no banner appears.

**Chrome Web Store installs (recommended).** Chrome downloads the new version
and fires `chrome.runtime.onUpdateAvailable`. The service worker saves a
`ready` state and the Update Center banner at the top of the Trust5 Options
page shows **Update Trust5 & Restart**. The click calls
`chrome.runtime.reload()`. Chrome keeps the extension ID and its storage, so
conversations, memory, API keys, providers, MCP servers and settings stay in
place. The extension never reloads by itself.

**Unpacked installs.** Chrome cannot replace unpacked files from inside the
extension. If the Windows Companion is paired, **Update Trust5** downloads the
Chrome ZIP, checks size, ZIP header and SHA-256, then asks the Companion to
run the signed update, which replaces the Companion and the unpacked extension
folder together. Without a Companion, the verified ZIP is saved to
`Downloads/Trust5-Update/` and the banner explains the manual unpack + Reload
step. The first signed release must be installed manually once.

**Windows Companion.** The Companion keeps its own check (`GET /v1/updates/check`,
channels `stable` or `beta`). `POST /v1/updates/install` starts
`Update-Trust5.ps1` as a separate process: download HTTPS package, verify
SHA-256, verify the Ed25519 signature with the pinned public key, stage,
back up the current installation, stop the scheduled task, replace files,
restart, wait for `/v1/health`, and roll back automatically if any step fails.
`GET /v1/updates/status` reports `downloading`, `verifying`, `installing`,
`rolling-back`, `complete` or `failed`. The extension polls this and shows the
state in the banner.

## 4. What is preserved

| Data | Where it lives | On update |
| --- | --- | --- |
| Chats, memories, prompts, workflows, MCP servers, site rules | Chrome storage for the same extension ID | Preserved |
| Provider API keys (Chrome storage or DPAPI vault) | Chrome storage / `%LOCALAPPDATA%\Trust5\secrets.dpapi` | Preserved |
| Companion pairing token and settings | Chrome storage | Preserved |
| Companion task queue, logs | `~/.trust5-companion/` (`TRUST5_DATA_DIR`) | Never touched by the updater |
| Companion config and update status | `%LOCALAPPDATA%\Trust5\` (outside the install root) | Preserved |
| Application code | `%LOCALAPPDATA%\Trust5\Companion`, `%LOCALAPPDATA%\Trust5\Chrome-Extension` | Replaced |

The updater moves only the two install folders. The companion data folder,
DPAPI vault, update status and history sit outside them. A failed update
restores the previous folders and restarts the old Companion. The extension
keeps an update history (last 20 entries) in Chrome storage and shows recent
entries in the banner after an install, download or failure.

## 5. Update history and states

States shown by the banner: Available, Downloading, Verifying, Installing,
Restarting, Update ready (restart needed), Update downloaded, Complete, Failed.
Each state has a plain message and a working action (Update Trust5, Update
Trust5 & Restart, Try again, Close, Not now). History records: version,
channel, component, outcome (`available`, `ready`, `installed`, `downloaded`,
`restart`, `failed`, `check-failed`) and time.

## 6. One-time setup for automatic releases

Repository secrets (Settings → Secrets and variables → Actions):

- `TRUST5_RELEASE_PRIVATE_KEY` — Ed25519 private key matching the pinned
  `tools/trust5-companion/release-public-key.pem`.
- `TRUST5_WINDOWS_CERT_PFX_BASE64`, `TRUST5_WINDOWS_CERT_PASSWORD` —
  Authenticode certificate for the PowerShell scripts.
- Optional: `CHROME_WEBSTORE_EXTENSION_ID`, `CHROME_WEBSTORE_CLIENT_ID`,
  `CHROME_WEBSTORE_CLIENT_SECRET`, `CHROME_WEBSTORE_REFRESH_TOKEN` for the
  Chrome Web Store upload.

A push to `main` fails closed when the signing secrets are missing, so an
unsigned or unpublished build is never announced as a release. Store upload is
skipped with a warning when its secrets are absent; the signed ZIP and manifest
are still attached to the GitHub Release.

Test the whole lifecycle before relying on it: create a tag like `v0.2.0-beta.1`
on a test commit, let the workflow publish it, install the matching first
package manually, then publish `v0.2.0` and confirm the banner appears and the
one-click update restarts Trust5 with data intact.

## 7. Tests and limits

Automated here (Node): extension update logic (`extensions/chrome/tests/extensionUpdate.test.cjs`),
manifest generator (`tools/release/generate-release-manifest.test.cjs`),
Companion update manager and server routes (`tools/trust5-companion/src/*.test.cjs`),
plus the existing Windows PowerShell update, rollback and signing tests in the
`windows-companion` workflow.

External requirements that cannot be proven from this workspace: GitHub
Actions runs (needs the secrets above), Chrome Web Store review and delivery
time, and a real Windows Companion update on a Windows machine. Until the first
signed release is published and installed, the default feed has no Trust5
package, so the banner stays hidden and the extension's own check reports no
update.
