# Dual-mode AI: Free self-service and Trust5 Managed

Trust5 gives each user and each customer on trustfive.co.uk two choices:

- **Free mode** — the user runs Trust5 with their own free API keys, a keyless
  provider, local Ollama/LM Studio, or Chrome Built-in AI. No Trust5 bill.
- **Trust5 Managed AI** — the user signs in to Trust5 Cloud and Trust5 supplies
  the model through a metered gateway. No API keys to manage.
- **Hybrid** — Trust5 Managed first, then configured free providers as fallback.

## Where the choice lives

- **Extension Settings → AI mode** (`#sec-mode`): pick Free, Trust5 Managed or
  Hybrid. Free mode has **Start free now (no key)** (adds Pollinations and makes
  it active) and **Add Chrome Built-in AI (no key)**. Managed and Hybrid need a
  Trust5 Cloud sign-in. Optional fields override the gateway URL and model.
- **Side panel top bar**: a pill shows `Free mode`, `Trust5 Managed` or
  `Hybrid` (with `(sign in)` when managed is selected but no cloud session is
  present). Click it to open the AI mode card.
- **Website widget** (`trustfive-widget/`): a drop-in launcher for
  trustfive.co.uk with two buttons — **Start free** and **See Trust5 plans**.
  Copy `trust5-widget/trust5-ai-widget.js` to the site and set
  `window.Trust5AIWidgetConfig` with the real free and paid URLs. The defaults
  (`https://trustfive.co.uk/trust5-ai`, `https://trustfive.co.uk/app`) are
  placeholders and must be checked before launch.

## Code map

- `src/common/ai-mode.js` — mode defaults, normalisation, managed provider
  builder, labels.
- `src/common/capability-router.js` — task classification (`fast-dom`,
  `deep-reasoning`, `vision-screen`, `coding`, `creative`, `general`) and
  provider ordering. The lead agent uses the Research profile for classified
  deep-reasoning turns when that profile is set.
- `src/background/providers.js` — adds the `builtin` provider type
  (Chrome Built-in AI Prompt API). If the API is missing or not ready, the call
  fails with `unavailable: true`, so the free pool falls through to the next
  provider.
- `src/background/features.js` — `cloudAiStatus` and `cloudAiProvision`
  messages. Provisioning adds or refreshes provider `trust5-managed` with the
  cloud session token, makes it active, and saves the mode.
- `service/cloud-server.mjs` and `service/cloud-store.mjs` — managed gateway
  routes and metering.
- `src/common/trustfive-bridge.js` — 20 UK trades with indicative guide prices,
  job-brief builder, quote handoff URL, `trustfive.co.uk` URL detection and the
  optional `TRUSTFIVE_SPECIALIST` role. The default specialist list is
  unchanged so existing tests and saved lists stay stable.
- Settings → **TrustFive UK tools** (`#sec-trustfive`) — cost estimator and job
  brief builder; the handoff link opens
  `https://trustfive.co.uk/get-quotes?trade=…&postcode=…&summary=…&source=trust5-extension`.
  All prices are indicative, not quotes.

## Managed gateway on the Trust5 Cloud server

Authenticated with the normal cloud bearer session token:

- `GET /v1/ai/status` — ready flag, plan, hosted token allowance and usage.
  Never returns the upstream key.
- `GET /v1/ai/models` — OpenAI-style model list.
- `POST /v1/ai/chat/completions` — OpenAI-compatible chat, with streaming (SSE)
  passthrough and tool-call fields passed through. The server forces its own
  model and key. It checks the workspace's monthly hosted token allowance
  before calling upstream and returns `402 quota_exceeded` when it is used up.
  Gateway usage is stored in a `gateway_usage` table and counts toward hosted
  token totals.

Server environment variables (first name wins):

- `TRUST5_CLOUD_AI_BASE_URL` or `TRUST5_CLOUD_HOSTED_BASE_URL` (default
  `https://api.openai.com/v1`)
- `TRUST5_CLOUD_AI_API_KEY` or `TRUST5_CLOUD_HOSTED_API_KEY`
- `TRUST5_CLOUD_AI_MODEL` or `TRUST5_CLOUD_HOSTED_MODEL` (default
  `gpt-4o-mini`)

When the upstream is not configured, status reports `ready: false` and chat
returns `503 hosted_not_configured`. Upstream failures return a clean
`502 upstream_error` without the key.

## What was tested

- Root `npm test`: 433 pass, 0 fail, including `tests/ai-mode.test.js`,
  `tests/capability-router.test.js`, `tests/cloud-ai.test.js`,
  `tests/trustfive-bridge.test.js`.
- Real Chromium extension test `npm run test:superagent` (13 checks): default
  Free mode, free quick start adds Pollinations, Built-in AI provider add,
  signed-out Managed refusal, TrustFive estimator and job brief handoff,
  Managed provisioning from a local cloud session, a chat call through the
  provisioned settings to the local gateway, side panel pill labels and live
  updates, zero page/console errors. Screenshots in `logs/`.
- Existing `npm run test:browser`: 19 checks pass, zero page errors.
- Widget demo was clicked in headless Chromium by the build agent (open,
  links, Esc, outside click, API open), zero page errors.

## What was not tested

- No live paid/free model provider calls, no live Chrome Built-in AI / Gemini
  Nano session (only fake `LanguageModel` in Node tests), no live Ollama.
- No live HTTPS/Stripe/email cloud deployment; the managed gateway test used a
  local fake upstream.
- No test on the live trustfive.co.uk site; widget URLs are placeholders.
- Chromium here needed local copies of system libraries and fonts
  (`LD_LIBRARY_PATH`, `FONTCONFIG_FILE`); a normal desktop Chrome does not.
