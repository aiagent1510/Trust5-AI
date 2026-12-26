# Trust5 Cloud: email, checkout, customer UI and extension sign-in

Last updated: 20 December 2026. Cloud server v0.3.0. Files:

- `service/cloud-email.mjs` — email templates and the HTTP mailer.
- `service/cloud-billing.mjs` — webhook signatures, event-to-plan mapping, checkout links.
- `service/cloud-server.mjs` — API, static UI, CORS allowlist.
- `service/cloud-ui/` — the customer web UI (plain HTML, CSS and JavaScript, no build step).
- `tests/cloud-complete.test.js` — 14 tests for these pieces.

Run the server:

```
TRUST5_CLOUD_SECRET="at-least-16-characters" TRUST5_CLOUD_PORT=47810 node service/cloud-server.mjs
```

Then open `http://127.0.0.1:47810/app`.

## Environment variables added

| Variable | Use |
| --- | --- |
| `TRUST5_CLOUD_EMAIL_API_KEY` | Email provider key (Resend-compatible API). When unset, delivery is skipped and the server says so. |
| `TRUST5_CLOUD_EMAIL_FROM` | Sender, for example `Trust5 Cloud <no-reply@your-domain.example>` |
| `TRUST5_CLOUD_EMAIL_API_URL` | Endpoint. Default `https://api.resend.com/emails` |
| `TRUST5_CLOUD_VERIFY_URL` | Public base URL used in email links. Set it to your HTTPS address in production. |
| `TRUST5_CLOUD_CHECKOUT_URL` | Stripe Payment Link (or checkout base URL). `{WORKSPACE_ID}` in it is replaced with the workspace id. |
| `TRUST5_CLOUD_PRICE_PRO` | Price label shown in the UI. Default `£15/month`. |
| `TRUST5_CLOUD_ALLOWED_ORIGINS` | Comma-separated browser origins allowed to call `/v1/*`, for example `chrome-extension://<extension-id>`. A `*` entry is ignored. |

## Email delivery

`createEmailMailer` returns a callback for `createCloudService({ mailer })`:

- It POSTs `{ from, to, subject, html, text }` to the email API with
  `Authorization: Bearer <key>`.
- With no `TRUST5_CLOUD_EMAIL_API_KEY`, it logs `Delivery skipped …` and
  returns `{ delivered: false, skipped: true }`. The API reports
  `emailSent: false`, so the UI can tell the user. The verify/reset link is
  logged only when `TRUST5_CLOUD_DEV_TOKENS=1`.
- Provider errors become an error message with the HTTP status and the
  provider's short reason. The API key is never in the message; if the
  provider echoes it back, it is replaced with `[redacted]`.
- `GET /health` reports `email`: `configured`, `dev-logging` or
  `not-configured`.
- The server builds the mailer from the environment on startup when no
  `mailer` option is passed. Pass `mailer: false` to turn email off.

Links in emails point to `/verify-email?token=…` and `/reset-password?token=…`.
The server serves the customer UI on those paths, so the link opens a working
page.

## Checkout

`GET /v1/billing/config` (public) returns
`{ configured, plan, planName, priceLabel, webhookConfigured }`.

`GET /v1/workspaces/:id/checkout` (signed in) returns
`{ configured, url, plan, priceLabel, currentPlan }`. The URL is the configured
payment link with `client_reference_id=<workspaceId>` and
`prefilled_email=<account email>` added. It is `null` when
`TRUST5_CLOUD_CHECKOUT_URL` is not set or is not an http(s) URL.

The webhook now finds the workspace in this order:

1. `metadata.workspaceId` on the checkout session or subscription.
2. `client_reference_id` (what Stripe Payment Links send).
3. `metadata.workspaceId` on nested `subscription_details` or on subscription
   items and their prices (where newer Stripe API versions put it).

The customer page `/checkout?workspace=<id>` shows Free and Pro, the Pro price
from the server, and a checkout button. Without a configured checkout URL it
shows a clear "Billing is not configured on this server yet" state and no
broken link. The payment provider must also be set to send
`checkout.session.completed` and `customer.subscription.*` events to
`POST /v1/billing/webhook` with the endpoint secret from
`TRUST5_CLOUD_WEBHOOK_SECRET`.

## Customer UI

The single-page app is served at `/`, `/app`, `/verify-email` and
`/reset-password` from `service/cloud-ui/index.html` with `/ui/app.js` and
`/ui/app.css`. It covers:

- Sign up, sign in, sign out, forgot password, reset password (link or code).
- Email verification from the link, from a code, or by resending.
- Account overview: email, verified state, workspace picker, plan badge.
- Usage summary and task list with refresh and cancel.
- New task form (title, prompt, runner: Free worker or Hosted model).
- "Upgrade to Pro" link to the checkout page.

Security choices:

- The session token is kept in `sessionStorage` only, so it clears when the tab
  closes.
- Pages are served with `Content-Security-Policy: default-src 'self'; script-src 'self'; …`
  and `frame-ancestors 'none'`, plus `nosniff` and `no-referrer`.
- Scripts write data with DOM text nodes, not markup injection, so a prompt or
  error text cannot inject HTML.
- Static files are matched against a fixed list of names. No request path is
  ever used to build a file path.

## Extension sign-in (CORS)

The extension needs the cloud origin allowlist to call the API from its
origin:

```
TRUST5_CLOUD_ALLOWED_ORIGINS="chrome-extension://<your-extension-id>"
```

- Requests from an allowed origin get `Access-Control-Allow-Origin` set to
  that exact origin, `Access-Control-Allow-Headers: authorization, content-type, x-admin-token, stripe-signature`,
  `Access-Control-Allow-Methods: GET, POST, PUT, OPTIONS` and `Vary: Origin`.
- `OPTIONS` preflight returns `204`.
- Requests from an origin not on the list get `403 origin_not_allowed`. `*` is
  never allowed, because the API uses bearer tokens from browser storage.
- Requests with no `Origin` header (curl, server-to-server, Stripe webhooks)
  work as before.

## Still needs real accounts to verify live

- A real email provider account and a verified sending domain (Resend or
  compatible) for live delivery, SPF/DKIM and bounce handling.
- A Stripe account with a live Payment Link (or Checkout Session) and a
  webhook endpoint pointing at the deployed `/v1/billing/webhook`.
- HTTPS behind a reverse proxy, with `TRUST5_CLOUD_VERIFY_URL` set to the
  public HTTPS URL.

Not built here: extension-side sign-in screen (uses these routes through the
allowlist), customer billing portal link, VAT/tax and terms.
