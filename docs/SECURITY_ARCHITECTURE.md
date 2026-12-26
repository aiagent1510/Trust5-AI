# Security architecture

Last updated: 20 December 2026. Describes controls that exist in this
repository. It does not claim a formal audit.

## Trust boundaries

1. **Model output** is untrusted text. It can request tools, but cannot grant
   itself permission, change site rules or approve its own plan.
2. **Page content** is untrusted input. Prompt-injection heuristics warn on
   suspicious text; they do not replace the permission checks below.
3. **The service worker** is the enforcement point. Permission evaluation,
   plan prompts, sensitive-site checks and the approval inbox live outside the
   model loop's instructions, in `src/background/`.
4. **The user** is the only source of approval. There is no self-approval
   path for unattended runs.

## Enforcement controls

- **Permission cards.** Clicking, typing, navigating and other consequential
  tools call `requestPermission` in the service worker. Options are once,
  always for this site, or decline.
- **Site rules and lists.** Settings allow/block lists, `allowlist` mode,
  sensitive-site patterns (banking, payment, crypto), payment-form detection,
  high-consequence button labels (buy, pay, delete, transfer, send, publish
  where configured) and typing into password/card/one-time-code fields.
- **Plan approval.** Plan-first mode shows the plan and asks before acting.
- **Unattended scheduled runs (v0.16.0).** Auto mode, small step cap (25),
  custom `requestPermission`:
  - It never returns approval on its own.
  - The first confirmation request is parked in the "needs you" inbox with
    origin (http/https only), tool name, safe card label, reason, sensitive
    flag, task id/name, parked page URL (http/https, no query in display) and
    time. The tool call is declined, the run is logged as `waiting`, and no
    automatic retry is scheduled.
  - Approving in the side panel removes the parked item, logs the decision to
    the activity log, and starts one new run with a **single-use grant**.
    The grant is consumed on the first permission request of that run. It
    matches only when origin, tool name and card label are all equal (reason
    and sensitive flag too). Any other request parks a new item and is
    declined. Waived cards (sensitive sites, blocked rules) never reach the
    grant path.
  - Declining removes the item, logs the decline, and does not run the task.
  - Parked items expire after 24 hours; at most 10 are kept. Pausing or
    deleting a task removes its parked items.
  - A new normal or manual run clears older parked items for that task.
- **Activity log.** Appends proposals, decisions and tool outcomes with
  provenance. It stores hostnames only, cuts details to 300 characters on one
  line, and never records tool arguments, page text, secrets or full URLs with
  query strings.
- **MCP consent and rate limits (v0.22.0).** Each MCP tool has a read/write
  scope (`src/common/mcp-consent.js`). First use asks the user: allow once,
  always allow or block. A saved block wins over every other rule. "Once"
  grants last for the current run only. Fixed-window limits (30 calls per
  minute per server, 10 per tool by default) refuse excess calls with a retry
  time. Settings shows a data-flow summary (tools, scopes, rate limit, server
  host). `trustAllTools` is an explicit server-level switch controlled by the
  user.
- **Specialists and child tasks (v0.22.0).** Sub-agent tool calls are checked
  against the role scope (`validateSubAgent`) and the tool list is filtered
  to that role. `ask_user` and `delegate_task` are never allowed to a
  sub-agent; MCP tools need an exact name or prefix. Child tasks keep
  progress and result; restart recovery marks stale running tasks as
  interrupted.
- **Workflow steps (v0.22.0).** `validateWorkflow` checks edits. Dry run
  lists targets and never submits. Password, card and secret-field steps are
  blocked and left out of replay; replay fails closed if no allowed steps
  remain.
- **Skills (v0.22.0).** Approval needs a passed local validation (non-empty
  text, no secret-looking values). Only approved active versions are added to
  the agent prompt. Editing a skill creates a new proposed version while the
  old approved version stays active.
- **Secret redaction (v0.22.0).** `src/common/secret-redaction.js` masks
  known key shapes, Bearer/Basic auth heads, JWTs, PEM private keys, URL
  credentials, key=value secret pairs and Luhn-valid card-like numbers. It
  runs on service-worker events (`emit`), agent error text and stored tool
  summaries. It is a safety net: it does not change provider keys, the user's
  prompt or live page text sent to the model.
- **Secret-field guard.** `looksSecretField` and `SECRET_FIELD_SELECTORS`
  flag password and secret fields for the workflow guard.
- **Trust5 Cloud sign-in (v0.22.0).** The session token is stored in
  `chrome.storage.local` under `cloudSession`; it is not shown in Settings, not
  logged, and excluded from backup exports (the export uses a fixed key list).
  The password is never stored. Sign-out clears the token.

## Data at rest

- Config, keys, chats, routine log, activity log and inbox stay in
  `chrome.storage.local` in the browser profile. Storage keys:
  `trust5.activityLog.v1`, `trust5.approvalInbox.v1`, `trust5.memory.v1`, and
  the existing routine and config keys. The Settings → Memory screen edits the
  same memory store as the agent tools, keeps the 200-fact cap, rejects empty
  or duplicate facts, and exports/imports only validated entries.
- Inbox writes and activity writes each use a serialized promise queue so
  concurrent park/decision writes cannot drop each other.
- Full backup export includes these logs for the user's own backup. Import
  merges activity by id and inbox by id, drops expired items and keeps items
  only for tasks that exist in the imported config and are enabled.
- The optional local service keeps its vault encryption and bearer token; this
  document does not change that design.

## Windows Companion (ported v0.18.0, executor v0.22.0)

`tools/trust5-companion/` binds to loopback only, needs a bearer token of at
least 32 characters for every route except health, checks extension origin for
CORS, validates task IDs/instructions, writes its queue atomically, and
verifies signed update manifests. Do not expose it to the LAN.

Desktop executor (`src/desktopExecutor.js`):

- Screen capture and mouse/keyboard input need an active, explicit
  screen-capture consent record. Consent can be revoked at any time and
  `POST /v1/stop-all` revokes it and cancels waiting actions.
- Every action needs its own `allow_once` approval bound to a SHA-256
  fingerprint of the action. Missing, expired, already used or mismatched
  approvals are refused and recorded as denied; there is no blanket approval.
- If the focused control is a password field (`IsPassword`), every input action
  is refused.
- Each action is checked before and after with a desktop snapshot. An action
  with no observable change is reported as `unverified`, never as `done`.
- Caps: default 20 actions per minute and 50 per task. History keeps the last
  100 entries and stores no typed text. State file is written atomically with
  mode 0600.
- The Windows PowerShell driver is untested on Windows; tests on Linux use a
  fake driver.

Device pairing and revocation (`src/devicePairing.js`):

- Pairing codes are single use and short lived (5 minutes by default). Only
  salted SHA-256 hashes of pairing codes and device tokens are stored; plain
  codes and tokens are shown once.
- Each device has an explicit least-privilege capability list (`screen`,
  `mouse_keyboard`, `files`, `update`; default `screen`), health status from
  last seen, and bounded per-device history (last 100 entries).
- Revoke stops a token at once; rotate-token replaces it; a device token can
  use only `/v1/devices/self*` routes. Refused capability attempts are
  recorded as denied.

## Trust5 Cloud (v0.18.0 prototype, v0.22.0 local server 0.3.0)

- Passwords use scrypt with per-account salt; session tokens are random and
  stored only as SHA-256 hashes with 30-day expiry.
- Every workspace/task route checks account ownership and returns 404 to other
  accounts.
- BYOK keys are encrypted with AES-256-GCM using a key derived from the server
  secret; only a short fingerprint is returned to the client.
- Quotas and hosted token allowances are checked before writes; overspending
  is refused atomically.
- Email verification and reset tokens are single use, hashed and expiring.
  Password reset ends every session for the account. Forgot-password always
  replies 202 so it cannot probe for accounts.
- Auth routes are rate limited per address, path and email. The limiter is in
  memory for one process; several instances need a shared store.
- Billing webhook signatures are checked in constant time with a 5-minute
  window; event ids are idempotent. A workspace id in
  `client_reference_id` is accepted as a fallback for checkout events.
- CORS for `/v1/*` allows only the origins listed in
  `TRUST5_CLOUD_ALLOWED_ORIGINS` (for example the installed extension origin);
  `*` is never used.
- Customer UI pages set a Content-Security-Policy, load no external scripts and
  write user data with `textContent`.
- Email delivery uses a Resend-compatible HTTP API. When no API key is set,
  delivery is skipped and logged (no token is logged unless dev-token mode is
  on, which is for local testing only).
- Still open before real customers: HTTPS behind a reverse proxy, real email
  and Stripe accounts, and live click-through. The server binds to 127.0.0.1
  and must not be described as a production cloud service.

## Known limitations

- Browser-level UI and end-to-end tests were not run in this environment (no
  Chromium installed). Service-worker and Settings logic was verified by unit
  and integration tests and code inspection only.
- Standing site rules can now be listed and revoked in Settings → Site
  permissions; older rules without a stored date show no date until they are
  set again.
- Secret redaction is a pattern-based safety net. It does not catch every
  possible secret format.
- Live provider, MCP server, Cloud email, Stripe and extension sign-in calls
  were not made here. The Companion Windows driver was not run on Windows.
- No formal accessibility or penetration audit has been done.
- No remote or hosted execution exists for the extension itself; the
  Companion and local bridge are optional and local.
