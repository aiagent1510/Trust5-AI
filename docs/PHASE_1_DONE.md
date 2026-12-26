# Phase 1 done — Native bridge and extension pull

## What was built

- `packages/bridge/src/index.js`: native messaging stdio host
  `co.uk.trustfive.bridge` with exact 4-byte little-endian framing, 1 MB limit,
  multiple-message support, graceful stdin-close exit and error replies.
- `packages/bridge/src/config.js`: compiled extension allowlist (fixed ID from
  `versions.lock.json`), caller verification via `CHROME_EXTENSION_ID` and
  `chrome-extension://<id>/` arguments. Mismatch exits code 3 with no reply.
- `packages/bridge/src/log.mjs`: safe bridge log, no key values.
- `getProviders` opens the shared SQLite vault, returns decrypted providers in
  both the specification shape (`{type:"providers", data:[...]}`) and the
  existing extension client shape (`ok`, `providers`, `count`), and writes a
  `bridge_connections` row for the calling extension id.
- Extension side:
  - `src/common/native-bridge.js` implements the specification `syncProviders()`
    with 5 s timeout and `chrome.storage.local.tfProviders`.
  - `src/common/trustfive-bridge-client.js` and `auto-scan.js` merge providers
    from `providers` or `data` into provider cards and the Key Vault.
  - Service worker writes `tfProviders` after a successful pull.
  - `manifest.json` includes `nativeMessaging` and `storage`; the new fixed RSA
    `key` gives the extension id `ffbhpfbnjblaomhnaokegekcbaglbolb`.
  - Options Key scanner status shows "Connected to TrustFive" when the bridge
    answers.
- Rust `get_status` polls vault and `bridge_connections` whenever the frontend
  calls it every 2 s. Extension flips to `Connected to TrustFive` when a row
  for the expected id exists.
- `apps/desktop/src-tauri/resources/bridge/trustfive-bridge.json.template` and
  `packages/bridge/trustfive-bridge.json.template`.

## How to verify

- `node --test packages/bridge/test/*.test.mjs` → 5 pass: framing, oversized
  rejection, unknown type, caller mismatch, real bridge child process writes
  `bridge_connections` and returns providers.
- `node --test tests/agent-shell.test.js` → `syncProviders` writes
  `tfProviders`, timeout and error handling pass.
- `node --test tests/auto-scan.test.js tests/bridge-client.test.js
  tests/shared-vault-sync.test.js` → existing v0.49 bridge tests still pass.
- On Windows: install, load the extension from `apps/extension` or the
  installed extension folder, open the app and confirm the Extension checklist
  turns to Connected. Use `install-bridge.cmd` for the portable layout.

## Known limitations

- Windows Chrome native-host registry lookup was not run in this VM.
- The real Chrome Web Store ID is still needed for store publication.
- Chrome native messaging is extension-initiated; no push exists. Status flips
  only after the extension calls `getProviders`.

## Next

Phase 2 adds the scanner sidecar, consent flow, encrypted SQLite vault and
UI scan results.
