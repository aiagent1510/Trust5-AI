# Phase 3 done — Fan-out and validation

## What was built

- **Desktop env fan-out (Rust).** `apps/desktop/src-tauri/src/vault.rs`
  reads `vault.db` and `key.bin` (DPAPI CurrentUser), decrypts AES-256-GCM
  values with `aes-gcm`, maps providers to `ANTHROPIC_API_KEY`,
  `OPENAI_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`,
  `STRIPE_SECRET_KEY`, and returns `(ENV_VAR_NAME, value)` pairs.
- **Child-only injection.** `sidecar.rs` sets those variables only on the
  spawned Node child `Command`; no global environment writes exist anywhere.
- **Verification script.** `scripts/verify-env-injection.mjs` opens the vault,
  builds a child environment, runs a child that prints only `present` or
  `missing`, and never prints a key value.
- **Extension fan-out.** The bridge returns decrypted providers to the
  extension through native messaging; the extension merges them into provider
  cards/key vault and `tfProviders`. `bridge_connections` records the pull.
- **Validation on demand (Node).**
  - Default off; the desktop UI has a checkbox per provider.
  - Endpoints are read-only "who am I" endpoints: OpenAI `/v1/models`,
    Anthropic `/v1/models` (`x-api-key` + `anthropic-version`), Google
    `/v1beta/models`, OpenRouter `/api/v1/key`, Stripe `/v1/account`.
  - Rate limit: one request per provider every 2 s, max 10 per provider per
    scan.
  - HTTP 429 backs off 2 s, 4 s, 8 s and stops after 3 retries.
  - Success writes `validated_at`, `identity`, `scopes`; failure writes
    `validation_error` (for example `401 invalid_key`, `429 rate_limited`) and
    does not retry.
  - `POST /validate` supports manual re-validation for selected ids/providers.
- **Status.** `get_status` reports Node, Bridge, Vault and Extension readiness;
  provider count and bridge connection row drive the UI.

## How to verify

- Env injection:
  ```bash
  DATA_DIR=$(mktemp -d)
  node --input-type=module -e "import { openVault } from './packages/vault/src/index.mjs'; const v = openVault({ dataDir: process.argv[1] }); v.saveProvider({ provider: 'openai', value: 'sk-proj-7fK2mQ9xR4tV8wZ1nB6cH3jL' }); v.close();" "$DATA_DIR"
  node scripts/verify-env-injection.mjs OPENAI_API_KEY --data-dir "$DATA_DIR"
  # => OPENAI_API_KEY: present
  node scripts/verify-env-injection.mjs ANTHROPIC_API_KEY --data-dir "$DATA_DIR"
  # => ANTHROPIC_API_KEY: missing
  ```
- `node --test packages/scanner/test/validate.test.mjs` → endpoints, 401,
  429 2/4/8 backoff and stop after 3 retries, 2 s spacing, max 10 per scan.
- `node --test packages/scanner/test/scan.test.mjs` → full scan validation
  writes `validated_at`/`identity` or `validation_error`; response has no keys.
- `node --test packages/bridge/test/*.test.mjs` → extension receives providers
  and `bridge_connections` row appears.

## Known limitations

- Rust `load_providers` and the Tauri command build were not compiled in this
  Linux VM. The equivalent Node path is tested by `verify-env-injection.mjs`.
- Real provider validation calls were not run against live accounts; tests use
  injected HTTP responses.
- The extension still receives provider keys, because it needs them to call
  models; they are kept in extension storage on the local profile.
- A provider key that validates as 401 stays in the vault with
  `validation_error: "401 invalid_key"` until the user deletes it.

## Next

Phase 4 adds signing, portable zip, release workflow and checksums.
