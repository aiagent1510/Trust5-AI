# Desktop executor and remote device pairing

This document describes two features of the Trust5 Companion:

1. the consent-gated desktop executor (`src/desktopExecutor.js`,
   `src/desktopDriverWindows.js`), and
2. pairing and revocation for remote devices (`src/devicePairing.js`).

All routes use the existing Companion authentication: a bearer Companion token
and, when an `Origin` header is sent, the paired extension origin. Device
self-service routes use a **device token** instead of the Companion token.

> **Test status.** The pure executor logic, the pairing logic and the HTTP
> routes are tested in Node on Linux with a fake desktop driver
> (`tests/companion-executor.test.js`, `tests/companion-pairing.test.js`,
> 23 tests). The Windows PowerShell driver has **not** been run on Windows yet;
> it only shows an honest `UNSUPPORTED` error on other platforms. A real Windows
> test is still needed.

## 1. Desktop executor

### Safety rules

- **Consent first.** Every screen capture and every mouse/keyboard input needs an
  active screen-capture consent record. Consent is granted only by an explicit
  `consent: true` call and can be revoked at any time. `POST /v1/stop-all`
  revokes consent and cancels waiting actions.
- **Per-action approval.** A queued action waits as `pending_approval`. It runs
  only after a separate `allow_once` decision for that exact action. There is no
  blanket approval. Missing, expired, already used or mismatched approvals are
  refused by default and recorded as denied. The action stays in the queue so
  the user can still decide it later. A `deny` decision blocks it for good.
- **Approval binding.** Each approval stores a SHA-256 fingerprint of the action.
  If the action and the approval do not match, the action does not run.
- **Honest verification.** The executor takes a desktop snapshot before and
  after the action. An action that ran with no observable change (for example a
  key press that changed nothing) is reported as `unverified`, never as `done`.
  Typing is confirmed only when the active window did not change. Mouse moves
  are confirmed by the pointer position. Failures are reported as `failed`.
- **Password-field refusal.** If the focused control is a password field
  (detected with UI Automation `IsPassword`), every input action is refused and
  recorded as `refused`.
- **Caps.** Actions are capped per minute (default 20) and per task (default 50).
  Excess requests return HTTP 429 `RATE_LIMITED` with a wait time.
- **Bounded history.** The last 100 executions are kept. History stores only an
  action summary (for example `type_text` with the text length); typed text is
  never written to history or action records.
- **Extra input checks.** Text is 1–2,000 characters with no control characters;
  keys come from the approved key list in `desktopControl.js`; coordinates are
  whole numbers from 0 to 10,000; queueing accepts only `type_text`, `key`,
  `click` and `move_mouse`.
- **Persistence.** State is written atomically to
  `%USERPROFILE%\.trust5-companion\desktop-executor.json` with mode 0600.

### Routes

| Method | Route | Body | Result |
| --- | --- | --- | --- |
| GET | `/v1/desktop-executor/status` | — | consent, counts, limits, action catalogue |
| POST | `/v1/desktop-executor/consent` | `{ "consent": true, "durationMs": 300000 }` | active consent (`durationMs` optional) |
| DELETE | `/v1/desktop-executor/consent` | — | consent revoked |
| POST | `/v1/desktop-executor/capture` | — | `{ capture: { width, height, imageBase64, at } }`; needs consent |
| GET | `/v1/desktop-executor/actions?status=&limit=` | — | queued actions with status and result |
| POST | `/v1/desktop-executor/actions` | `{ "action": { "type": "type_text", "text": "hello" }, "taskId": "task_1" }` | 201 queued action |
| POST | `/v1/desktop-executor/actions/{id}/approve` | `{ "decision": "allow_once" }` or `{ "decision": "deny" }` | updated action |
| POST | `/v1/desktop-executor/actions/{id}/execute` | — | executed action (`done`, `unverified`, or an error) |
| GET | `/v1/desktop-executor/history?limit=` | — | bounded history |

Action types and their fields:

- `type_text` — `{ "type": "type_text", "text": "..." }`
- `key` — `{ "type": "key", "key": "ENTER" }` (names from `KEY_MAP`)
- `click` — `{ "type": "click", "x": 100, "y": 200 }`
- `move_mouse` — `{ "type": "move_mouse", "x": 100, "y": 200 }`

### Error statuses

| Code | HTTP | Meaning |
| --- | --- | --- |
| `CONSENT_REQUIRED` | 403 | no active screen-capture consent |
| `APPROVAL_REQUIRED` | 403 | missing, expired, used or mismatched approval |
| `APPROVAL_DENIED` | 403 | the user denied the action |
| `SENSITIVE_FIELD` | 403 | focused control is a password field |
| `RATE_LIMITED` | 429 | per-minute or per-task cap reached |
| `ACTION_FAILED` | 502 | driver failure or no desktop snapshot |
| `CONFLICT` | 409 | action already finished, cancelled or too many waiting |
| `NOT_FOUND` | 404 | unknown action ID |

### Driver interface

`createDesktopExecutor({ driver, platform, filePath, now, historyLimit,
maxPerMinute, maxPerTask, approvalTtlMs, consentTtlMs, maxPending })` takes a
driver with `snapshot()`, `captureScreen()`, `typeText(text)`, `pressKey(name)`,
`click(x, y)` and `moveMouse(x, y)`. `snapshot()` returns
`{ activeWindow: { pid, process, title }, sensitiveField, cursor: { x, y },
fingerprint }`. The Windows driver is `createWindowsDesktopDriver()` in
`src/desktopDriverWindows.js`; it reuses the approved PowerShell input code in
`desktopControl.js` and adds snapshot and capture scripts.

## 2. Remote device pairing and revocation

Capabilities (least privilege): `screen`, `mouse_keyboard`, `files`, `update`.
A pairing code must name capabilities explicitly; if the list is omitted the
device gets only `screen`.

### Rules

- Pairing codes are 12 random hex characters, expire after 5 minutes by default
  (30 seconds to 15 minutes allowed) and work once.
- Only salted SHA-256 hashes of pairing codes and device tokens are stored in
  `devices.json` (mode 0600). Plain codes and tokens are returned once and never
  written to disk.
- `revokeDevice` stops a token at once. `revokeAll` revokes every active device.
  `rotateToken` replaces a token and the old token stops working at once.
- Health status is `online` (seen within 2 minutes by default), `offline`, or
  `revoked`.
- Execution history is kept per device, last 100 entries. Refused capability
  attempts are recorded as `denied`.
- A device token can use only `/v1/devices/self*` routes. It cannot call any
  other Companion route.

### Routes

Admin routes need the Companion bearer token:

| Method | Route | Body | Result |
| --- | --- | --- | --- |
| POST | `/v1/devices/pairing-codes` | `{ "name": "Studio PC", "capabilities": ["screen", "files"], "ttlMs": 300000 }` | 201 `{ pairingCode: { id, code, name, capabilities, expiresAt } }` |
| GET | `/v1/devices/pairing-codes` | — | codes without plain text or hashes |
| POST | `/v1/devices/pair` | `{ "code": "A1B2C3D4E5F6", "name": "Studio PC" }` | 201 `{ device, token }`; token shown once |
| GET | `/v1/devices` | — | all devices with status |
| GET | `/v1/devices/{id}` | — | device and its history |
| GET | `/v1/devices/{id}/history` | — | device history |
| POST | `/v1/devices/{id}/revoke` | — | revoked device |
| POST | `/v1/devices/{id}/rotate-token` | — | `{ device, token }`; old token invalid |
| POST | `/v1/devices/revoke-all` | — | `{ revoked: count }` |

Device routes use `Authorization: Bearer <device token>`:

| Method | Route | Body | Result |
| --- | --- | --- | --- |
| GET | `/v1/devices/self` | — | device and its history |
| POST | `/v1/devices/self/heartbeat` | — | updates last seen, returns device |
| POST | `/v1/devices/self/executions` | `{ "capability": "screen", "action": "screenshot", "outcome": "done" }` | 200 with entry and recent history; 403 `FORBIDDEN` when the capability is not granted |

### Error statuses

| Code | HTTP | Meaning |
| --- | --- | --- |
| `PAIRING_INVALID` | 400 | code is unknown, expired or already used |
| `DEVICE_UNAUTHORIZED` | 401 | device token is missing, invalid or revoked |
| `FORBIDDEN` | 403 | device does not hold the requested capability |
| `NOT_FOUND` | 404 | unknown device |
| `CONFLICT` | 409 | device limit reached or revoked device asked for a new token |
