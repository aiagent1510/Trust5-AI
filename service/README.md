# Trust5 local service (standalone branch)

This folder comes from the Freebuff branch. It is a small, dependency-free
Node service that runs on `127.0.0.1` and keeps Trust5 data outside the Chrome
extension, so a profile survives a reinstall or a move to another computer.

It is kept on its own branch. The main Trust5-AI codebase already has the
Companion in `tools/trust5-companion/`, so these two should be merged with care
before anything is shared.

## What it does

- **Encrypted vault** (`vault.mjs`): one file on disk, AES-256-GCM with a key
  from scrypt. The same passphrase opens it on any computer. API keys never
  leave the vault in plain text and are masked in every response.
- **SQLite store** (`store.mjs`): projects, memories, tasks and settings in
  `node:sqlite` (built into Node 22.5+, no npm packages). Task states:
  `queued`, `running`, `done`, `failed`, `cancelled`.
- **HTTP API** (`server.mjs`): every route except `GET /health` and `GET /pair`
  needs a bearer token. The token is made at random on first run and saved to
  `<dataDir>/token.txt` with mode 0600. `/pair` gives the local Trust5 extension
  the token when it sends `x-trust5-pair: 1` to a loopback Host; it sends no
  CORS header, so normal websites cannot read the reply.
- **Portable backup**: `POST /backup/export` encrypts the vault and the store
  into one passphrase-protected file. `POST /backup/restore` loads it into a
  fresh data folder.

## Run

```sh
node service/server.mjs
# Trust5 service v0.1.0 on http://127.0.0.1:47800
```

Environment variables:

| Name | Default | Use |
| --- | --- | --- |
| `TRUST5_PORT` | `47800` | HTTP port |
| `TRUST5_DATA_DIR` | `./.service-data` | Data folder |
| `TRUST5_SERVICE_TOKEN` | random, saved to `token.txt` | Fixed bearer token |

## Routes

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/health` | Open. Shows vault exists/locked. |
| GET | `/pair` | Local extension pairing: needs loopback Host and `x-trust5-pair: 1`; no CORS; returns the service URL and token. Saves a valid `x-trust5-extension-id` to `extension-id.txt`, and on Windows registers the per-user native host `com.trust5.helper` for that id so a Scan click can start the helper. |
| POST | `/vault/create`, `/vault/unlock`, `/vault/lock` | Passphrase is at least 8 characters. |
| GET | `/vault/status` | |
| GET/POST | `/providers` | Keys masked in output. Send `apiKey: ""` to clear. |
| DELETE | `/providers/:id` | |
| GET/PUT | `/vault/settings` | |
| GET/POST | `/projects`, `/memories` | |
| GET/POST | `/tasks` | |
| POST | `/tasks/claim` | Takes the oldest queued task. |
| POST | `/tasks/:id/progress\|complete\|fail\|cancel` | |
| POST | `/backup/export`, `/backup/restore` | Format `trust5.backup.v1`. |

Locked vault routes answer `423`. Wrong passphrase answers `401`.

## Tests

```sh
node --test tests/service.test.mjs
```

12 tests cover the vault crypto, no plaintext keys on disk, request
validation, bearer auth, locked-vault handling, the provider and project
routes, the task queue flow, and a full backup move to a fresh data folder.

## Update Manager (v0.12.0)

`service/updater/` is the permanent Trust5 Update Manager for desktop
components and the unpacked extension folder. It has no npm dependencies.

| File | Job |
| --- | --- |
| `updater/manager.mjs` | Check, download, verify, stop, swap, start, health check, rollback, history. |
| `updater/core.mjs` | Semver, channels, release-feed parsing, SHA-256 and Ed25519 checks. |
| `updater/zip.mjs` | Safe ZIP reader (no traversal, symlinks, encryption, zip64 or oversized output). |
| `updater/cli.mjs` | `status`, `check`, `update <component>`, `rollback <component>`, `channel stable|beta`. |

Example `updater.config.json`:

```json
{
  "dataDir": "C:/Users/you/AppData/Local/Trust5/Data",
  "feedUrl": "https://example.com/trust5/update-feed.json",
  "channel": "stable",
  "components": {
    "companion": {
      "kind": "desktop",
      "version": "1.0.5",
      "dir": "C:/Users/you/AppData/Local/Trust5/Companion",
      "command": "node",
      "args": ["src/server.js"],
      "pidFile": "C:/Users/you/AppData/Local/Trust5/Data/updater/run/companion.pid",
      "healthUrl": "http://127.0.0.1:47800/health"
    },
    "extension": {
      "kind": "extension",
      "version": "0.11.0",
      "dir": "C:/Users/you/AppData/Local/Trust5/Chrome-Extension"
    }
  }
}
```

Run:

```sh
node service/updater/cli.mjs check --config updater.config.json
node service/updater/cli.mjs update companion --config updater.config.json
node service/updater/cli.mjs rollback companion --config updater.config.json
```

The feed is Trust5's `trust5.update-feed.v1` JSON:

```json
{
  "schema": "trust5.update-feed.v1",
  "releases": [
    {
      "component": "companion",
      "version": "1.0.6",
      "channel": "stable",
      "url": "https://example.com/trust5/companion-1.0.6.zip",
      "sha256": "64 hex characters",
      "size": 1234567,
      "signature": "optional base64 Ed25519 signature of the ZIP bytes",
      "notes": "Release notes shown in the update screen."
    }
  ]
}
```

Checks before any file changes: HTTPS feed (HTTP only for localhost), size,
SHA-256, ZIP safety, and Ed25519 signature when `publicKey` is set. A desktop
update stops the component, backs up its folder, swaps in the new files, starts
it and waits for `healthUrl`. On a failed health check it restores the backup
and restarts the previous version. An extension update only stages files and
returns `reloadRequired: true`, because Chrome must reload from
`chrome://extensions`.

User data must not be inside a component folder. The manager refuses such
configuration and only replaces the component folder. Tests:
`node --test tests/updater.test.js` (included in `npm test`).
