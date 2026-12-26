# Trust5 v0.49.0 — Shared vault and Trust5 bridge

This build adds the middle layer between the Chrome extension, the PC scanner and Trust5 Desktop: one shared encrypted vault and a native messaging bridge that connects them.

## What is new

- **Shared encrypted vault.** The local helper owns one vault for provider keys. On first start it creates the vault with a random passphrase. On Windows the passphrase is sealed with Windows DPAPI (current user) in `vault.key`; other systems use an owner-only key file for local development. API keys stay inside `vault.json`, encrypted with AES-256-GCM. Existing passphrase-only vaults are left locked and untouched.
- **Trust5 bridge native host.** New host name `co.uk.trustfive.bridge`, launcher `Trust5-Bridge-Host.cmd`, code `service/trustfive-bridge.mjs`. It speaks Chrome native messaging stdio frames and forwards requests to the loopback helper with its bearer token. Requests: `ping`, `status`, `vaultStatus`, `getProviders`, `saveProvider`, `removeProvider`, `scan`, `unlockVault`, `lockVault`. Secrets are never logged or repeated in replies.
- **Both native hosts registered per user.** `/pair` and helper start register `com.trust5.helper` and `co.uk.trustfive.bridge` for the paired extension id in Chrome, Edge and Chromium (HKCU only, exact extension id, no admin). Uninstall removes both.
- **Scanner writes to the shared vault.** `POST /scanner/run` accepts `saveToVault: true`. Working keys are saved with their provider endpoint and models. The extension auto-scan sends this flag, so keys found on the PC are available to Desktop too.
- **Extension pulls from the shared vault.** New `src/common/trustfive-bridge-client.js` and `syncSharedVaultJob`. On startup and when the helper connects, the service worker asks the bridge for providers and merges them into provider cards and the Key Vault. A missing bridge is a quiet no-op.
- **Trust5 Desktop shares the same vault.** New `platform/src/shared-vault.mjs` client. Desktop imports vault providers on launch and when the Providers panel opens. Their keys are read from the vault on demand (`credentialRef: "shared:<id>"`) and are not copied into desktop credential files. Providers added in Desktop are written back to the shared vault so the extension sees them.
- **Installer and portable support.** Installers copy the bridge launcher, brand tokens and new service files. `install-bridge.cmd` and `service/register-native-hosts.mjs` register both hosts from the portable zip after pairing.
- **TrustFive brand tokens.** `brand/tokens.css` adds the trustfive.co.uk colours and Arial font stack; Trust5 Desktop uses them.

## Architecture

```
Chrome extension ──native messaging──► Trust5 bridge (co.uk.trustfive.bridge)
                                            │ loopback HTTP + bearer token
                                            ▼
Trust5 Desktop ◄──shared vault read/write── Local helper (service/server.mjs)
                                            │
                                            └── shared encrypted vault (vault.json + sealed vault.key)
```

## Checks run here (Linux VM)

- Root `npm test`: **591 pass, 0 fail** (includes new vault-key, native-bridge, bridge-client, shared-vault-sync tests).
- Platform tests: **94 pass, 0 fail, 1 skipped** (includes new shared-vault tests).
- Real bridged native-messaging test: framed stdio bridge against the real helper service, save + get provider, machine vault auto-unlock.
- Syntax checks passed for changed Node modules.

## Not verified here

- Windows execution of `.cmd`/`.ps1`/`.vbs`, real Chrome native-messaging registry lookup, and Windows DPAPI were not run on Windows; the DPAPI path is covered with a fake exec test.
- The NSIS installer EXE was not rebuilt here (no `makensis` in this VM).
- No new Tauri shell was added. Trust5 Desktop keeps its existing local Node server and browser app-window shell.
- The Desktop UI changes were not viewed in a browser here.
- Browser E2E tests were not re-run here (Playwright/browser libraries were not installed in this VM).
