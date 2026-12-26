# Trust5 Cloud (local server)

Last updated: 20 December 2026. Version 0.3.0, source in `service/cloud-store.mjs`,
`service/cloud-server.mjs`, `service/cloud-billing.mjs`,
`service/cloud-email.mjs` and `service/cloud-worker.mjs`. Customer web UI in
`service/cloud-ui/`. Run the API with:

```
TRUST5_CLOUD_SECRET="at-least-16-characters" TRUST5_CLOUD_PORT=47810 node service/cloud-server.mjs
```

It binds to `127.0.0.1` only. Data goes to `.cloud-data/cloud.db` (Node 22.5+
`node:sqlite`, no npm dependencies). This is working code with unit/HTTP tests,
but it is **not** a production cloud service yet: there is no HTTPS, real email
account, Stripe account or hosting in this repository.

Optional environment variables:

| Variable | What it does |
| --- | --- |
| `TRUST5_CLOUD_ADMIN_TOKEN` | Allows `x-admin-token` manual plan changes |
| `TRUST5_CLOUD_WEBHOOK_SECRET` | Turns on `POST /v1/billing/webhook` (HMAC signature check) |
| `TRUST5_CLOUD_REQUIRE_VERIFY=1` | Blocks login until the email address is verified |
| `TRUST5_CLOUD_DEV_TOKENS=1` | Returns verify/reset tokens in replies (local testing only, never in production) |
| `TRUST5_CLOUD_VERIFY_URL` | Base URL used inside verification and reset links and emails |
| `TRUST5_CLOUD_EMAIL_API_KEY` | Email provider API key (Resend-compatible). When missing, delivery is skipped and logged |
| `TRUST5_CLOUD_EMAIL_FROM` | Sender address, e.g. `Trust5 Cloud <no-reply@example.com>` |
| `TRUST5_CLOUD_EMAIL_API_URL` | Email endpoint, default `https://api.resend.com/emails` |
| `TRUST5_CLOUD_CHECKOUT_URL` | Stripe Payment Link (or checkout base URL) |
| `TRUST5_CLOUD_PRICE_PRO` | Pro price label shown in the UI, default `£15/month` |
| `TRUST5_CLOUD_ALLOWED_ORIGINS` | Comma-separated browser origins allowed for CORS, e.g. `chrome-extension://<installed-id>` (never `*`) |

## Plans and entitlements

| | Free | Pro (£15/month placeholder) |
| --- | --- | --- |
| Workspaces | 1 | 5 |
| Agent tasks per month | 20 | 1,000 |
| Hosted token allowance per month | 20,000 | 1,000,000 |
| Running tasks at once | 1 | 3 |
| Free shared worker | Yes | Yes |
| BYOK (your own provider key) | Yes | Yes |
| Premium allowance / priority worker | No | Yes |

`GET /v1/workspaces/:id/entitlements` returns the plan, limits, features,
current usage, remaining tasks and remaining hosted tokens for the UTC month.

## Runner modes

- `free` — Trust5's shared free worker. If the workspace has a BYOK key, model
  calls are metered as free-worker usage and cost 0 hosted tokens. If no BYOK
  key is present, the call uses the hosted allowance.
- `hosted` — managed model allowance. Every token is charged to the hosted
  monthly allowance. Calls that would exceed it are refused (HTTP 402) and no
  usage event is recorded.
- `byok` — the customer's own key. Requires a stored BYOK key. Usage is
  recorded for reporting but charged 0 hosted tokens.

## API (summary)

Public: `GET /health`, `GET /v1/billing/config`,
`POST /v1/auth/signup`, `POST /v1/auth/login`,
`POST /v1/auth/verify-email`, `POST /v1/auth/forgot-password`,
`POST /v1/auth/reset-password`, `POST /v1/billing/webhook`.

Authenticated with `Authorization: Bearer <session token>`:

- `GET /v1/me`, `POST /v1/auth/logout`, `POST /v1/auth/resend-verification`
- `POST /v1/workspaces`, `GET /v1/workspaces/:id`
- `PUT /v1/workspaces/:id/byok`, `GET /v1/workspaces/:id/byok`
- `GET /v1/workspaces/:id/entitlements`
- `GET /v1/workspaces/:id/checkout` — returns the checkout link for the plan
- `POST /v1/workspaces/:id/tasks`, `GET /v1/workspaces/:id/tasks`
- `POST /v1/workspaces/:id/tasks/claim`
- `GET /v1/workspaces/:id/usage`
- `GET /v1/tasks/:id`, `POST /v1/tasks/:id/{progress,usage,complete,fail,cancel}`

Admin only (header `x-admin-token` matching `TRUST5_CLOUD_ADMIN_TOKEN`):
`POST /v1/admin/workspaces/:id/plan` with `{"plan":"pro"}`. Real customers
change plan through the billing webhook.

## Customer web UI

`service/cloud-ui/` is a static web app with no build step and no external
scripts. The server serves it at:

| Path | Page |
| --- | --- |
| `/`, `/app` | Sign up, log in, account overview (email, verified, plan, workspace), usage, tasks, checkout, sign out |
| `/verify-email` | Verification link landing page |
| `/reset-password` | Password reset landing page (token from URL) |
| `/checkout` | Free vs Pro plan page with the checkout button, or a clear "billing not configured" state |
| `/ui/app.js`, `/ui/app.css`, `/ui/checkout.js` | Static assets |

Details are in `service/CLOUD_UI.md`. The UI was tested over HTTP for content
and headers, but it was not clicked in a real browser here.

## Email delivery

`service/cloud-email.mjs` exports `createEmailMailer()` (and
`createEmailMailerFromEnv()`), a Resend-compatible HTTP email client using
`fetch`. It sends verify-email and reset-password messages built from
`verifyUrl`. When `TRUST5_CLOUD_EMAIL_API_KEY` is not set, the mailer logs that
delivery was skipped and returns without throwing, so local testing still
works. API errors are handled without logging the key.

## Checkout and billing

- `GET /v1/billing/config` returns `{ checkoutConfigured, proPrice }`.
- `GET /v1/workspaces/:id/checkout` (authenticated) builds the checkout link
  from `TRUST5_CLOUD_CHECKOUT_URL` and adds `client_reference_id=<workspaceId>`
  (and the account email where the link supports it). If no checkout URL is
  set, it returns a clear not-configured response instead of a broken link.
- The billing webhook reads the workspace id from `metadata.workspaceId`, then
  from checkout `client_reference_id`, then from nested metadata such as
  subscription items. Plan comes from `metadata.plan` or `pro`.

## CORS for the extension

Set `TRUST5_CLOUD_ALLOWED_ORIGINS` to the installed extension origin, for
example `chrome-extension://abcdefghijklmnopabcdefghijklmnop`. The server then
answers `OPTIONS` preflight and adds `Access-Control-Allow-Origin` only for
those origins on `/v1/*` routes. `*` is never used.

## Extension sign-in

Settings → **Trust5 Cloud** in the root extension has a server address field
(default `http://127.0.0.1:47810`), email and password fields, and Sign in /
Sign out. The background messages are `cloudSignIn`, `cloudStatus` and
`cloudSignOut` (`src/background/features.js`). The session token is stored in
`chrome.storage.local` under `cloudSession`; it is not shown in the UI, not
logged, and left out of backup exports. The password is not stored. Sign-in
uses the same `/v1/auth/login` route and then reads `GET /v1/me`.

## Auth rate limits

Auth routes are limited per client address and path (`20` per minute by
default) and per email for signup, login, forgot-password and resend (`8` per
minute by default). A blocked request gets HTTP 429, error code `rate_limited`
and a `retry-after` header. The limiter is in memory, so it covers one server
process. Several instances need a shared store (for example Redis).

## Email verification and password reset

- Signup creates a one-time verification token (24-hour expiry). Only the
  SHA-256 hash is stored. The `mailer` callback (option `mailer` on
  `createCloudService`, or the built-in email mailer from env) receives
  `{ to, subject, text, kind, token, link }`.
- `POST /v1/auth/verify-email` with `{ "token": "..." }` marks the account
  verified. The token works once. Verified accounts get HTTP 400
  `already_verified` from resend.
- With `requireEmailVerification` (or `TRUST5_CLOUD_REQUIRE_VERIFY=1`) signup
  returns no session token and login returns HTTP 403 `email_not_verified`
  until the address is verified.
- `POST /v1/auth/forgot-password` always replies 202 with `ok: true`, so it
  cannot be used to probe which emails have accounts. If the account exists and
  a mailer is set, it sends a one-hour reset token.
- `POST /v1/auth/reset-password` with `{ "token": "...", "password": "..." }`
  sets the new password (10+ characters), marks the email verified and ends
  every existing session for that account. The token works once.

## Billing webhook

`POST /v1/billing/webhook` accepts the common `stripe-signature:
t=<unix seconds>,v1=<hex>` header with a Stripe endpoint secret. The signature
is `HMAC-SHA256(secret, "<t>.<raw body>")`, checked in constant time; requests
older or newer than 5 minutes are refused. Event ids are recorded so a replay
does nothing.

| Event type | Plan change |
| --- | --- |
| `checkout.session.completed` | Workspace from `metadata.workspaceId` or `client_reference_id` becomes `metadata.plan` or `pro` |
| `customer.subscription.created` / `updated` | Active, trialing or past-due keeps `metadata.plan` or `pro`; any other status returns to `free` |
| `customer.subscription.deleted` | Returns to `free` |
| Anything else | Ignored (`{ "received": true, "ignored": true }`) |

A valid signature for an unknown workspace gets HTTP 404 and is not recorded.
When `TRUST5_CLOUD_WEBHOOK_SECRET` is not set, the route replies HTTP 503
`billing_not_configured`.

## Hosted worker

`service/cloud-worker.mjs` claims queued tasks (oldest first, respecting each
workspace plan's running-task limit), sends the prompt to an
OpenAI-compatible `/chat/completions` endpoint, records token usage, then
marks the task done or failed with a short reason.

```
TRUST5_CLOUD_SECRET=... TRUST5_CLOUD_DATA_DIR=.cloud-data \
TRUST5_CLOUD_HOSTED_BASE_URL=https://api.openai.com/v1 \
TRUST5_CLOUD_HOSTED_API_KEY=... TRUST5_CLOUD_HOSTED_MODEL=gpt-4o-mini \
npm run cloud-worker            # drains the queue once and exits
npm run cloud-worker -- --watch # keeps polling every 5 s
```

- BYOK tasks use the workspace's stored key, decrypted in server memory only.
  They work even when no hosted model is configured.
- A free or hosted task needs the hosted model settings; without them the task
  fails with "Hosted model is not configured on this worker".
- Failed model calls record no usage.
- If a response has no `usage` object, token counts are estimated (about 4
  characters per token).

## Security rules implemented

- Passwords are hashed with scrypt and a random salt; session tokens are random
  256-bit values stored only as SHA-256 hashes, with 30-day expiry.
- Email verification and reset tokens are random 256-bit values, stored only as
  SHA-256 hashes, single use, with expiry.
- Accounts can only read or change their own workspaces and tasks (404 otherwise).
- BYOK API keys are encrypted with AES-256-GCM using a key derived from the
  server secret. They are never returned by the API; only a 12-character
  fingerprint is shown. Plaintext keys are not written to the database file.
- Billing webhook signatures are checked in constant time with a time window,
  and event ids are idempotent.
- Request body limit is 64 KB; responses are `no-store` and `nosniff`.
- Auth routes are rate limited (per address, path and email).
- CORS allows only origins listed in `TRUST5_CLOUD_ALLOWED_ORIGINS`; never `*`.
- Customer UI pages set a Content-Security-Policy and contain no inline script;
  user data is written with `textContent`, not raw HTML.
- Token counts must be non-negative whole numbers within a bound; overspending
  the hosted allowance is refused atomically.

## What is real vs missing

Working and tested locally: accounts, login/logout, email verification,
password reset, auth rate limits, workspace limits, plans, BYOK encryption,
task queue, claiming with concurrency limit, progress, cancellation, metering,
usage summary, monthly quotas, entitlement checks, cross-account isolation,
signed billing webhook with plan changes, hosted worker with hosted and BYOK
model calls, email mailer with a fake endpoint, checkout link building and
webhook fallbacks, customer UI over HTTP, CORS allowlist, extension sign-in
messages.

Missing before real customers:

1. HTTPS, a domain, deployment, backups and monitoring (run behind a reverse
   proxy; the server itself speaks plain HTTP and binds to 127.0.0.1).
2. A real email provider account and verified sending domain.
3. A live Stripe Payment Link and webhook endpoint (set
   `TRUST5_CLOUD_CHECKOUT_URL`, `TRUST5_CLOUD_WEBHOOK_SECRET` and
   `client_reference_id` support is already in the webhook).
4. Browser click-through of the customer UI and the extension sign-in card,
   with `TRUST5_CLOUD_ALLOWED_ORIGINS` set to the installed extension id.
5. A shared free-worker pool and queue isolation between customers when
   several workers run at once.
6. Terms, privacy policy, VAT/tax handling and data-processing agreements.

## Companion relationship

`tools/trust5-companion/` is ported from the main branch. It provides a local
authenticated queue, PC scan, network scan, signed updater, consent-gated
desktop executor (v0.22.0) and remote device pairing. See
`tools/trust5-companion/DESKTOP-EXECUTOR.md`. Real Windows desktop control is
tested only with a fake driver on Linux; a Windows run is still needed.
