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
- **HTTP API** (`server.mjs`): every route except `GET /health` needs a bearer
  token. The token is made at random on first run and saved to
  `<dataDir>/token.txt` with mode 0600.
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
