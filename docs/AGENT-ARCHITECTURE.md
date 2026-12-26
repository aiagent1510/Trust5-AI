# TrustFive Agent architecture

TrustFive Agent is a Windows desktop product that bundles a Tauri v2 shell, a
pinned Node sidecar, a local key scanner, an encrypted SQLite vault and a
Chrome native-messaging bridge. The desktop app and extension never talk to
each other directly. Both use the same local vault.

## File tree

```
apps/
  desktop/
    src/                         plain HTML/CSS/JS setup UI
      index.html
      main.js
      styles.css
    scripts/
      build.mjs                  copy src + brand tokens to dist/
      dev-server.mjs             localhost:1420 static dev server
    brand/                       copies of root brand assets for tauri.conf
    package.json
    package-lock.json
    src-tauri/
      Cargo.toml                 exact Tauri 2.0.0 and Rust crate pins
      tauri.conf.json
      capabilities/default.json
      src/main.rs
      src/lib.rs                 Tauri commands, HTTP to sidecar, status
      src/sidecar.rs             Node sidecar supervisor (READY timeout 10 s)
      src/vault.rs               read-only SQLite + DPAPI + env fan-out
      windows/hooks.nsh          NSIS install/uninstall registry + manifest
      windows/remove-mcp-entries.ps1
      binaries/                  node-x86_64-pc-windows-msvc.exe (build output)
      resources/
        scanner/                 copied packages/scanner (build output)
        vault/                   copied packages/vault (build output)
        bridge/                  copied packages/bridge + manifest template
  extension/                     copy of the existing Chrome extension build
packages/
  scanner/
    src/discover.js              file filter and safe walk
    src/encoding.js              BOM / UTF-8 / UTF-16 decode
    src/patterns.js              ordered regexes, blocklist, entropy, context
    src/identify.js              optional Kunji hook + fallback warning
    src/validate.js              opt-in provider validation and rate limits
    src/consent.js               consent.json + consent table helpers
    src/log.js                   daily log with 7-day rotation and redaction
    src/scan.js                  discover -> extract -> identify -> dedupe
    src/server.js                loopback HTTP API
    src/index.js                 sidecar entry (prints READY <port>)
    fixtures/known-fakes.json
    test/                        25 tests
  vault/
    src/vault.mjs                AES-256-GCM SQLite WAL vault
    src/key-protect.mjs          DPAPI CurrentUser key protection
    src/devassets.mjs            DevAssets adapter/stub
    src/paths.mjs                %APPDATA%\TrustFive paths
    src/errors.mjs               typed user-facing errors
    src/index.mjs
    test/                        11 tests (incl. two-process concurrency)
  bridge/
    src/index.js                 stdio native messaging host
    src/config.js                caller allowlist and extension id
    src/log.mjs                  safe bridge log
    trustfive-bridge.json.template
    test/                        5 tests
brand/
  tokens.css
  icon.ico
  installer-header.bmp
scripts/
  verify-pins.mjs
  prepare-node.mjs
  prepare-resources.mjs
  build-bridge-exe.mjs
  build-installer.ps1
  build-portable-zip.ps1
  verify-env-injection.mjs
  verify-uninstall.ps1
  templates/install-bridge.cmd
  templates/uninstall-bridge.cmd
  templates/start.cmd
github/workflows/agent-release.yml
versions.lock.json
BLOCKERS.md
```

## Architecture flow

```
TrustFive Installer (per-user NSIS)
│
├── Tauri desktop shell (Rust + WebView2)
│   ├── Node sidecar ──► scanner + vault writer (loopback HTTP, port 0)
│   ├── TrustFive bridge (native messaging host exe)
│   └── UI: consent → scan → validate → add extension → done
│
├── Chrome extension (fixed dev id + manifest key)
│   └── pulls providers from bridge via connectNative
│
└── Shared vault (%APPDATA%\TrustFive\vault.db, SQLite WAL)
    ├── desktop app reads on launch for env fan-out/status
    └── extension reads through the bridge
```

### Sidecar launch contract

1. Tauri spawns `node-x86_64-pc-windows-msvc.exe --port 0 .../scanner/src/index.js --data-dir %APPDATA%\TrustFive`.
2. Vault provider keys are injected only into this child process environment.
3. Scanner prints `READY <port>` as its first stdout line.
4. Rust parses the line with a 10 s timeout. On timeout or exit, stderr is
   redacted and shown with a Retry button.
5. On app exit, Rust kills and waits for the child.

### Scanner HTTP API (127.0.0.1 only)

| Method | Path | Result |
| --- | --- | --- |
| GET | `/health` | `{ ok, service: "trustfive-scanner" }` |
| GET | `/consent` | default roots, persisted consent, file types, 2 MB cap |
| POST | `/consent` | saves per-root consent to `consent.json` and SQLite |
| POST | `/scan` | checks consent, runs pipeline, optional validation, returns masked providers |
| GET | `/providers` | masked provider metadata only |
| GET | `/status` | vault files, key state, provider count |
| POST | `/validate` | on-demand validation for selected ids/providers |
| POST | `/reset-vault` | deletes `vault.db` (keeps `key.bin` by default) |

The scanner never returns key values in `/scan`, `/providers`, `/status`,
errors or logs.

### Bridge protocol

Host name: `co.uk.trustfive.bridge`.

- Framing: 4-byte little-endian uint32 byte length + UTF-8 JSON, both ways.
- Maximum incoming frame: 1 MB. Larger frames get
  `{type:"error",message:"message_too_large"}` and exit code 1.
- Unknown type: `{type:"error",ok:false,message:"unknown_type"}`.
- `getProviders`: opens vault, returns
  `{type:"providers", data:[...], ok:true, providers:[...], count:N}`.
  Each provider includes `id`, `provider`, `name`, `baseUrl`, `apiStyle`,
  `apiKey`, `keyHash`, `validatedAt`, `lowConfidence`.
- On each successful `getProviders`, a row is inserted into
  `bridge_connections(extension_id, connected_at)`.
- Caller check: `CHROME_EXTENSION_ID` / `TRUST5_EXTENSION_ID` and any
  `chrome-extension://<id>/` argument must be in the compiled allowlist. A
  mismatch exits code 3 without a reply.
- The host exits 0 when stdin closes.

### Extension pull

`src/common/native-bridge.js` implements the specification's `syncProviders()`
with a 5 s timeout and writes `chrome.storage.local.tfProviders`. The service
worker's `syncSharedVaultFromBridge()` also merges providers into provider
cards and the Key Vault through `trustfive-bridge-client.js` and
`auto-scan.js`.

## Data schemas

### `%APPDATA%\TrustFive\vault.db` (schema_version 1)

```sql
CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE providers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,
  key_hash TEXT NOT NULL,          -- SHA-256 hex, first 16 chars
  key_ciphertext BLOB NOT NULL,    -- AES-256-GCM ciphertext || 16-byte tag
  key_nonce BLOB NOT NULL,         -- 12 bytes
  first_seen_path TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_path TEXT,
  last_seen_at TEXT NOT NULL,
  validated_at TEXT,
  validation_error TEXT,
  identity TEXT,
  low_confidence INTEGER NOT NULL DEFAULT 0,
  scopes TEXT,
  UNIQUE(provider, key_hash)
);

CREATE TABLE consent (
  root TEXT PRIMARY KEY,
  granted INTEGER NOT NULL,
  granted_at TEXT NOT NULL
);

CREATE TABLE bridge_connections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  extension_id TEXT NOT NULL,
  connected_at TEXT NOT NULL
);
```

`scopes TEXT` is an addition to store the scopes returned by validation.
Migrations run in order from `meta.schema_version`; a newer version refuses to
open with "Vault created by newer version — update TrustFive Agent."

### Vault key

`%APPDATA%\TrustFive\key.bin` holds 32 random bytes sealed with Windows DPAPI
(`CryptProtectData`, CurrentUser). On non-Windows development the raw 32 bytes
are stored with mode 0600. DPAPI decryption failure raises
`VaultKeyUnavailableError` with "Vault key unavailable — re-scan required".
Concurrent first-run key creation is first-writer-wins via hard link or
exclusive copy.

### Consent

`%APPDATA%\TrustFive\consent.json`:

```json
{
  "version": 1,
  "roots": {
    "C:\\Users\\me\\Documents": { "granted": true, "granted_at": "ISO-8601" }
  }
}
```

The same decision is stored in the SQLite `consent` table.

### Provider environment mapping

| Provider | Environment variable |
| --- | --- |
| anthropic | `ANTHROPIC_API_KEY` |
| openai | `OPENAI_API_KEY` |
| google | `GEMINI_API_KEY` |
| openrouter | `OPENROUTER_API_KEY` |
| stripe | `STRIPE_SECRET_KEY` |

Only child processes of the app receive these variables. No `setx` or global
environment writes exist.

## Error handling

| Failure | Detection | User behaviour | Recovery |
| --- | --- | --- | --- |
| Node sidecar starts slowly/fails | no `READY` in 10 s | error card with redacted stderr + Retry | Retry spawns again |
| Vault corrupt | SQLite corrupt/malformed | "Vault damaged — reset?" | Reset deletes `vault.db`, keeps valid `key.bin` |
| Vault key unavailable | DPAPI unprotect fails | "Vault key unavailable — re-scan required" | Reset option; re-scan |
| Bridge not registered | native host missing | extension sees bridge error | Install TrustFive Agent |
| Extension not installed | no `bridge_connections` row | Extension stays "Waiting" | "Add extension" button + Check again |
| Root permission denied | EACCES | root marked not found/skipped | Re-grant folder |
| Validation 429 | HTTP 429 | backoff 2/4/8 s, then `429 rate_limited` | manual re-validate |
| Validation 401 | HTTP 401 | `401 invalid_key` | user can delete |
| Disk full | SQLITE_FULL / ENOSPC | "Disk full — free space and retry" | retry |

## Logging

`%APPDATA%\TrustFive\logs\agent-YYYYMMDD.log`, daily files, 7-day rotation.
Lines are `ts=... level=... component=... event=... key=value`. Forbidden
fields (`value`, `apiKey`, `key`, `secret`, `password`, `passphrase`,
`key_ciphertext`) are replaced with `<redacted>`. Any remaining key-like
string is replaced with `<redacted:provider:hash8>`. Only SHA-256 prefixes
(first 8 hex chars) and provider names are logged.

## Decisions

- **Plain HTML/CSS/JS frontend.** No bundler and no runtime npm dependency.
  `beforeBuildCommand` copies static files to `dist/`; `devUrl` is served by a
  tiny Node static server. Justification: smaller installer, no frontend
  toolchain drift, CSP stays strict.
- **Node 24.22.1 LTS pin.** Built-in `node:sqlite` avoids `better-sqlite3`
  and a native rebuild step, satisfying the zero-new-runtime-dependency rule.
- **Fixed development extension ID.** A manifest `"key"` gives a stable ID for
  allowed_origins and hooks without a store account. Store publication must
  replace the key and ID.
- **`@yao-pkg/pkg` + esbuild for the bridge exe.** Build tools only, pinned in
  `versions.lock.json` and installed with `npx` during build. Runtime code has
  zero npm dependencies.
- **No automatic v0.49 JSON vault migration.** The new SQLite vault starts
  clean; users re-scan. This avoids importing passphrase-only vaults with a
  different encryption model.
