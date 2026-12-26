# Phase 2 done — Scanner and encrypted vault

## What was built

### Vault (`packages/vault`)

- SQLite database at `%APPDATA%\TrustFive\vault.db` using built-in
  `node:sqlite` (Node 24.22.1 pin). WAL mode with `busy_timeout = 5000`; when
  WAL is unavailable or forced, writes use `vault.lock` with 10 s timeout.
- Exact specification schema plus `scopes TEXT` to store validation scopes.
  `meta.schema_version` migration from v0 to v1; newer versions refuse to open.
- AES-256-GCM encryption: random 12-byte nonce per key, ciphertext with
  trailing 16-byte auth tag stored in `key_ciphertext`.
- 32-byte vault key in `key.bin`, sealed with Windows DPAPI CurrentUser
  (`CryptProtectData` via .NET `ProtectedData`). Non-Windows tests use raw
  owner-only bytes. Wrong profile/DPAPI failure gives
  "Vault key unavailable — re-scan required".
- Typed errors: `vault_key_unavailable`, `vault_corrupt`,
  `vault_newer_version`, `vault_lock_timeout`, `vault_disk_full`.
- DevAssets adapter/stub in `src/devassets.mjs` (no external binary supplied).
- Dedupe by `(provider, key_hash)`, first/last seen paths and timestamps,
  validation fields, consent table and bridge connections.

### Scanner (`packages/scanner`)

- Stage 1 discover: fixed file extensions plus `.env*`, 2 MB cap, skipped
  dirs (`node_modules`, `.git`, `.venv`, `venv`, `dist`, `build`, `.next`,
  `.cache`, `AppData\Local\Temp`), symlinks skipped, EBUSY/EPERM/EACCES counted.
- Encoding: BOM UTF-8, UTF-16 LE/BE, UTF-8 replacement fallback.
- Stage 2 extract: ordered regex patterns for Anthropic, OpenRouter, Stripe,
  Google and OpenAI (OpenAI last with negative lookahead), example blocklist,
  `known-fakes.json`, Shannon entropy >= 3.5, minimum length, ±200-char context
  check that marks matches `low_confidence` when no key-like word is near.
- Stage 3 identify: optional Kunji paste-mode hook. Kunji is unavailable, so
  `kunji_unavailable` is logged once per scan and the scan continues.
- Stage 4 dedupe: SHA-256 per value, one row per `(provider, key_hash)`.
- Logging: daily `agent-YYYYMMDD.log`, 7-day rotation, forbidden fields and
  key-like strings redacted; only 8-char hash prefixes and provider names.
- Loopback HTTP API with Host check; sidecar entry prints `READY <port>` as its
  first stdout line and exits 0 when stdin closes.
- Consent per root saved in `consent.json` and SQLite; `/scan` returns 403
  `consent_required` for an ungranted root.

### Desktop UI

- Consent screen lists roots, file types, 2 MB cap and checkboxes; Continue is
  disabled until at least one root is selected.
- Scan screen runs `/scan`, shows detected providers in a masked table (name,
  first 8 hash chars, source path, validation), and keeps low-confidence
  matches in a separate `<details>` block.
- Error card shows scanner stderr redacted and Retry; vault errors offer Reset
  vault with confirmation.

## How to verify

- `node --test packages/vault/test/*.test.mjs` → 11 pass: encryption
  round-trip, ciphertext on disk, DPAPI fake round-trip/failure, v0→v1
  migration, newer-version refusal, corrupt DB, two-process WAL concurrency,
  lock-file fallback, consent/bridge/validation metadata.
- `node --test packages/scanner/test/*.test.mjs` → 23 pass: patterns, filters,
  entropy, blocklist, context, encodings, discovery, symlink/large/locked file
  handling, full scan, validation 401, Kunji success, consent refusal, HTTP
  API and sidecar READY lifecycle.
- Manual: run the sidecar `--port 0 --data-dir <dir>`, POST `/consent`, POST
  `/scan` with a fixture root, GET `/providers`; open `vault.db` in a SQLite
  browser and confirm `key_ciphertext` is binary ciphertext.

## Known limitations

- Real Windows DPAPI was not run; tests use an injected fake Windows helper.
- Scanned roots during normal use come from the user profile; tests use
  temp fixture directories.
- Kunji is not present; only regex + entropy + context detection runs.
- Low confidence is a context heuristic; docs/README examples can still be
  flagged low confidence, not failed.
- Symlink and permission-denied paths were tested with local fixtures; Windows
  ACL cases may differ.

## Next

Phase 3 adds provider env fan-out to child processes and opt-in validation
rate limiting end to end.
