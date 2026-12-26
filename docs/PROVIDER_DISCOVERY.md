# Provider credential discovery and inventory

Trust5 can find AI provider credentials that are already on this computer,
check whether they work, list the models each key can use, and save only the
working keys to the Key Vault.

It reads **only** these sources:

- Environment variables of the local Trust5 service process (`npm run service`)
  whose names look like API keys or tokens for known providers.
- The **Scan all PC** search: every fixed local drive plus your home folder on
  Windows, or `/` on macOS/Linux. It skips operating-system folders, program
  folders, caches and app data stores. It never reads browser profiles or
  password stores. Files are opened read-only.
- Files or folders you list in the card. Full paths work best; a short name like
  `Documents` is read inside your home folder; paths pasted with quotes work.
  A missing folder shows a warning and the rest of the scan still runs.

## How to use it

1. Open a terminal where your provider keys are set as environment variables.
   For example:

   ```bash
   # macOS / Linux
   export OPENAI_API_KEY="..."
   export GEMINI_API_KEY="..."
   npm run service
   ```

   ```powershell
   # Windows PowerShell
   $env:OPENAI_API_KEY = "..."
   $env:GEMINI_API_KEY = "..."
   npm run service
   ```

   The service listens on `http://127.0.0.1:47800`. The token is in
   `.service-data/token.txt`.

2. Open Trust5 → Settings → **Key scanner** and paste the service URL and
   token (if you have not done so already). **Providers on this PC** uses the
   same URL and token.
3. Go to **Providers on this PC**. Optionally list approved folders or files,
   one per line. Leave it empty to use environment variables only.
4. Keep **Save working keys to Key Vault** and **Auto-add working keys to
   provider cards** ticked. Press **Scan all PC** to search the whole
   computer, or **Discover providers** to check only the service environment
   and the folders/files you listed.

The service tests each key with one read-only request to the provider. It
returns an inventory table:

| Provider | Credential found | Authentication | Models discovered | Status |
| --- | --- | --- | --- | --- |
| openai | `sk-p…1234` (masked) | Bearer | `gpt-…`, `gpt-…` | works (N models) |
| groq | `gsk_…` (masked) | Bearer | — | rate limited |
| anthropic | `sk-a…` (masked) | x-api-key | — | rejected |

- Only HTTP 2xx keys are saved, with their model list, as working keys in the
  browser Key Vault.
- With auto-add on, each working key is also put on one provider card for its
  provider. A missing card is created with the catalog base URL and a model
  from the key's model list. A second working key for the same provider stacks
  in that card's key pool instead of making a new card. Trust5 switches to the
  next key automatically when one hits a rate limit or stops working (on rate
  limit, auth, timeout or server errors), and moves to another provider only
  after every key on that provider fails. The Key Vault still keeps every
  working key.
- HTTP 429 (rate limited) and 401/403 (rejected) appear as rows but are not
  saved and their key values are never sent back to the page.
- Errors are shown without any key value. Full keys are never rendered in the
  page; the table shows masked values only.
- No keys are printed in logs, files or errors.

Supported environment names (from the scanner): `OPENAI_API_KEY`,
`ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GROQ_API_KEY`,
`OPENROUTER_API_KEY`, `DEEPSEEK_API_KEY`, `MISTRAL_API_KEY`, `COHERE_API_KEY`,
`HF_TOKEN`, `HUGGINGFACE_API_KEY`, `XAI_API_KEY`, `GROK_API_KEY`,
`TOGETHER_API_KEY`, `FIREWORKS_API_KEY`, `DEEPINFRA_API_KEY`,
`CEREBRAS_API_KEY`, `NVIDIA_API_KEY`, `GITHUB_TOKEN`, `GH_TOKEN`,
`TEAMOROUTER_API_KEY`, `REQUESTY_API_KEY`, `VENICE_API_KEY`,
`PERPLEXITY_API_KEY`, `ZAI_API_KEY`, `Z_AI_API_KEY`, `GLM_API_KEY`,
`QWEN_API_KEY`, `DASHSCOPE_API_KEY`, `MOONSHOT_API_KEY`,
`CLOUDFLARE_API_TOKEN`, `NEBIUS_API_KEY`, `SAMBANOVA_API_KEY`.

## Local service route

`POST /providers/discover` with the bearer token and extension-origin CORS
preflight.

Request body:

```json
{ "includeEnv": true, "paths": ["C:\\Users\\me\\projects"], "delayMs": 150 }
```

Response:

```json
{
  "ok": true,
  "envCount": 3,
  "filesRead": 0,
  "scanned": 3,
  "summary": { "total": 3, "working": 1, "rateLimited": 1, "rejected": 1, "error": 0, "skipped": 0 },
  "inventory": [
    { "provider": "openai", "credential": "sk-p…1234", "auth": "Bearer", "status": "working", "httpStatus": 200, "latencyMs": 42, "models": ["gpt-…"], "modelCount": 1, "sources": ["env:OPENAI_API_KEY"] }
  ],
  "working": [
    { "value": "…", "providerTested": "openai", "sources": ["env:OPENAI_API_KEY"], "models": ["gpt-…"], "httpStatus": 200, "latencyMs": 42 }
  ]
}
```

`working` is the only part that contains full key values, so the extension can
save them after the user asks. Non-working key values are never returned.

## Limits and safety

- Reads only key-like environment variables of the service process, the whole
  PC when you press Scan all PC, and the paths you list. Short relative paths
  are resolved inside your home folder.
- At most 20 listed paths per run.
- A whole-PC scan stops at 15,000 files, 25,000 folders or 45 seconds and
  says the result is partial if it hits a limit. List a smaller folder to go
  deeper with no PC limit.
- Each key check is one read-only GET to the provider's model or account
  endpoint. No chat completion, no spending, no key rotation or revocation.
- A 429 result means "rate limited" and is not treated as working.
- Scanning uses the same safety rules as `docs/SCANNER.md`.
- The service token and settings stay in `chrome.storage.local` under
  `scanServiceSettings` and are not part of backups.

## Doctor check

`npm run doctor` checks the install: Node version, required files, manifest
paths, version match, syntax of key files, `logs/` write access, stale temp
files and the local service health (optional). `npm run doctor -- --fix`
creates a missing `logs/` folder and removes stale `trust5-*.tmp` files in
`logs/` only. It does not start services or change code. Use `--json`,
`--no-network`, `--root PATH` and `--service-url URL` as needed.

## Automatic scan on startup (v0.30.0)

You do not have to press a button to fill the vault and provider cards.
When Trust5 starts (install, update or browser start), the background worker
runs the same key scan through the local service: whole PC, plus network
SSH discovery when **Include network servers in the automatic scan** is on.
Working keys are merged into the Key Vault and the matching provider cards
(deduped; repeated keys change nothing) and the counts are stored in
`chrome.storage.local["trust5.autoScanState.v1"]` and shown in Settings.
Since v0.30.1 the worker first pairs with a running local helper when no
service URL or token is saved (`GET /pair`, loopback Host plus
`x-trust5-pair: 1`, no CORS). If the helper starts after Chrome, a
one-minute alarm retries, pairs and scans. A saved non-local service URL is
left alone. Manual buttons in **Key scanner**, **Providers on this PC** and
the side panel **Find API keys on PC & network** action still work the same
way.

## What was tested

- `tests/provider-discovery-service.test.mjs`: `probeKeyCandidate` fields
  (models, latency, auth, masking), service auth and preflight, env + file +
  folder discovery against a local fake provider server, only working keys
  returned, empty env, bad paths.
- `tests/inventory-e2e.mjs` (7 checks, real Chromium extension + real local
  service + local fake provider server): the Settings card ran discovery on
  three fake env keys, showed the five-column table with masked credentials
  and models, showed `works (2 models)`, `rate limited` and `rejected`, saved
  exactly one working key to the Key Vault with its models, stored settings,
  and recorded zero page or console errors. Screenshot:
  `logs/inventory-options.png`.
- `tests/provider-router.test.js` (9 tests): failure classes, failover
  decisions, cost tiers, route ordering, wider failover in `free-pool`.
- `tests/doctor.test.js` (8 tests): repo happy path, missing files/manifest
  paths, version mismatch, logs fix, stale temp cleanup, service health.
- `tests/pc-scan.test.js` (3 tests): Windows drive list parsing, PC roots for
  Windows and POSIX, whole-PC skip rules and limits, explicit `.cache` folder.
- Real Chromium `tests/oneclick-e2e.mjs` (4 checks): a fresh extension
  profile with no saved URL or token paired with a running helper on port
  47800, scanned the PC, filled the Key Vault and Google provider card, and
  showed the result in Settings; zero page errors. `tests/helper-late-e2e.mjs`
  (4 checks): Chrome and Trust5 started with no helper, the helper started
  later, and the retry alarm paired and scanned in about 59 seconds.
- Real Chromium `tests/autoscan-e2e.mjs` (5 checks): Settings saved two
extra ranges and rejected an over-large one; after a browser restart the
startup scan found one key on the PC and one on a discovered SSH server,
tested both against the fake provider, created two provider cards and put
both keys in the Key Vault; the side panel palette action ran a manual scan;
zero page errors or console errors.
- Real Chromium `tests/inventory-e2e.mjs` (9 checks): now also presses **Scan
  all PC** with no folders typed and checks the key found on disk, and checks
  that a missing listed folder shows a warning while env keys still finish.
  `tests/scanner-e2e.mjs` (10 checks) also presses **Scan all PC**.

## What was not tested here

- No live provider API keys were available. All key checks ran against a
  local fake provider server.
- The Windows drive lookup was unit-tested with a fake lister, not on a real
  Windows machine. Real whole-disk scans were tested against fixture folders
  (and the PC skip/limit rules), not a full real drive.
- No live Ollama or other local model server was probed.
- Doctor did not test a real Companion process; Companion file checks only.
