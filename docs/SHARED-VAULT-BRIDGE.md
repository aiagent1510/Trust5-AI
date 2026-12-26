# Trust5 shared vault and bridge

One local vault holds provider keys for the Chrome extension, the PC scanner and Trust5 Desktop. The Chrome extension cannot read files, and Chrome extensions cannot be pushed to from a native host, so the extension pulls through a native messaging bridge.

## Parts

| Part | File | Job |
| --- | --- | --- |
| Shared vault | `service/vault.mjs` | AES-256-GCM encrypted provider store in `vault.json`. |
| Machine key | `service/vault-key.mjs` | Creates a random passphrase and seals it with Windows DPAPI (current user) in `vault.key`. Non-Windows uses an owner-only key file for tests and local development. |
| Local helper | `service/server.mjs` | Owns the vault. New routes: `GET /bridge/providers` (full records, bearer token required) and `saveToVault` support in `POST /scanner/run`. |
| Bridge | `service/trustfive-bridge.mjs` | Chrome native messaging host `co.uk.trustfive.bridge`. Reads frames on stdin and writes frames on stdout. Logs only to `.service-data/bridge.log`. |
| Bridge launcher | `Trust5-Bridge-Host.cmd` | Starts the bridge with the installed Node runtime or `node` on PATH. |
| Host registration | `service/native-host-register.mjs` | Registers both `com.trust5.helper` and `co.uk.trustfive.bridge` under HKCU for Chrome, Edge and Chromium, with exact extension ids only. |
| Extension client | `src/common/trustfive-bridge-client.js` | Connects to the bridge, sends one request and disconnects. |
| Extension sync | `src/common/auto-scan.js` | `mergeSharedVaultProviders` and `syncSharedVaultJob` add vault providers to extension cards and Key Vault. |
| Desktop client | `platform/src/shared-vault.mjs` | Loopback-only helper client. Desktop keeps keys in the vault and reads them on demand. |
| Brand tokens | `brand/tokens.css` | TrustFive colours and Arial font stack. |

## Bridge request types

All requests go over Chrome native messaging and are handled by the loopback helper. The extension id must be listed in the host manifest. Tokens and provider keys are never written to logs.

| Type | Input | Result |
| --- | --- | --- |
| `ping` | none | Bridge alive and helper health. |
| `status` / `vaultStatus` | none | Helper and vault state (no token, no keys). |
| `getProviders` | none | Providers with keys from the unlocked shared vault. |
| `saveProvider` | `provider` | Saves or updates a provider in the vault. Reply is masked. |
| `removeProvider` | `providerId` | Removes one provider. |
| `scan` | `input` | Runs the scanner and saves working keys (`saveToVault: true` by default). |
| `unlockVault` | `passphrase` | Unlocks a user-created passphrase vault. |
| `lockVault` | none | Locks the vault. |

## Setup

- **Windows installer / Install-Trust5:** the extension pairs through `GET /pair`. The helper saves the extension id and registers both native hosts. No manual step is needed.
- **Portable zip:** after the extension has paired and opened once, run `install-bridge.cmd` in the Trust5 folder. It reads `.service-data/extension-id.txt` and registers both hosts, or accepts the extension id as its first argument.

## Safety rules

- The bridge accepts only the extension ids from its host manifest (Chrome rule: exact ids, no wildcards).
- The helper token and vault passphrase are never returned by the bridge, never printed and never put in logs.
- Keys are stored only inside the encrypted vault. `GET /providers` and desktop API replies are masked.
- The desktop shared-vault client accepts loopback helper URLs only and never sends the bearer token off the computer.
- No machine-wide registry writes (HKCU only) and no admin rights are used.
- The scanner still tests a key only against the provider it belongs to.
