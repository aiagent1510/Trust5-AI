# Trust5 0.39.0 — Google Colab · Muse provider and ordered failover

## Added
- **Google Colab · Muse** provider profile in the Trust5 Chrome extension (root source and `extensions/chrome`).
  - OpenAI-compatible Chat Completions.
  - Endpoint URL, model name, API key, enabled/disabled state and priority fields.
  - The HTTPS endpoint (ending in `/v1`) is typed by the user and never hard-coded.
  - API key stays in the existing protected secret storage (`apiKey`/`keys` pool in the root extension, encrypted `ApiKeys.colab_muse` in `extensions/chrome`).
- **Health Check** for Colab sends `GET {baseUrl}/models` and checks that the chosen model is listed.
- **Test** sends a minimal chat completion and shows the answer or a clear error.
- Clear errors for: invalid URL, HTTP 401/403, expired Colab runtime or offline endpoint, server unavailable, and model not found.
- **Ordered provider failover**: enabled providers/profiles are tried by priority (lower number first); disabled ones are skipped. Primary Colab endpoint fails over to the secondary endpoint automatically when unavailable.
- Upgrade persistence: the selected provider/profile is kept, old configs get `enabled`/`priority` defaults once, and existing Colab settings (`colabEndpoint`/`colab.colabSettings`, legacy `endpoint`/`modelName`/`order` fields) are imported only into empty fields. User settings are never overwritten.

## Free-LLM Router key
- `FREE_LLM_ROUTER_API_KEY` can now live in `.env`; `npm run sync-keys` copies it into the git-ignored `src/common/builtin-key.json` field `apiKey` (used by the built-in Free-LLM Router provider at `http://127.0.0.1:4000/v1`, model `auto`).
- Keys are never committed, never packaged, and never printed by the sync script.

## Versions
- Root Trust5 extension: `0.39.0`.
- `extensions/chrome` Trust5 AI Assistant: `0.1.5`.

## Tests
- Root: `tests/colab-provider.test.js` — catalog, endpoint/profile validation, error mapping, GET `/models` health check, chat completion, ordered failover, upgrade migration and Colab settings import.
- `extensions/chrome`: `tests/colabProvider.test.cjs` — profile validation, secret storage key, `/models` health check, error mapping, chat completion request, failover ordering and legacy migration.

## Not verified here
- A live Colab runtime and ngrok endpoint were not available in this Linux workspace.
- Real Chrome extension load, click-through and Windows installer run were not tested.
