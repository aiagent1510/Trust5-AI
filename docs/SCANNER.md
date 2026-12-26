# Trust5 key scanner agent

`agent/trust5-scan.mjs` is a read-only companion script for your own PC and
the machines you own or have written permission to test. It finds API-key
candidates in documents and text files, can check which keys are live, and
saves only the working ones in a file the extension can import.

Only use it on machines and accounts you are allowed to test. It is read-only
on scanned machines. The only network requests it makes are SSH connections to
the targets you list and key-validation requests to the provider APIs (unless
you override endpoints, see below).

## What it scans

- Local folders, drives or mounted network shares.
- Other Linux/macOS machines (or Windows machines with an SSH server and
  `shell: "powershell"`) over SSH with credentials you supply.
- Text-like files up to 512 KiB: `.txt`, `.md`, `.csv`, `.log`, `.json`,
  `.yaml`, `.yml`, `.env`, `.ini`, `.cfg`, `.conf`, `.xml`, `.rst`, `.ps1`,
  `.bat`, `.cmd`, `.cjs`, `.mjs`, and all `.env*` names (`.env.local`,
  `.env.production`, `.env.development`, `.env.example`). Local scans also
  open common archives and Office files (see the script header).
- Remote SSH scans are read-only `find`/`cat` (POSIX) or
  `Get-ChildItem`/`Get-Content` (PowerShell). They do not open binary
  `.docx` files; local scans do.

## Use it inside Trust5 (Settings → Key scanner)

The scanner is part of the tool. Settings has a **Key scanner** card that runs
the scan for you through the local Trust5 service and saves working keys to
the extension Key Vault.

### Easiest setup (v0.30.2)

1. Unzip the Trust5 starter ZIP.
2. Double-click **`Install-Trust5.cmd`**. It installs Trust5 in
   `%LOCALAPPDATA%\Trust5`, starts the helper in the background, adds a helper
   shortcut to Windows startup, adds **Trust5 Scan** to the desktop and Start
   menu, and opens Chrome. Node 22.5 or newer is needed; if it is missing or
   old, the installer opens the Node download page.
3. Chrome requires one first-time confirmation: turn on **Developer mode**,
   click **Load unpacked**, and pick the `extension` folder that the installer
   opened. Chrome does not let other software skip this step.
4. When you pick the folder, Trust5 finds the running helper, connects by
   itself, scans this PC and your network, tests the keys, and fills the Key
   Vault and provider cards. No URL, token or scan button is needed.

After that, no steps are needed:

- The Trust5 startup wrapper starts the helper and the Companion when Windows
  starts, with no console window. The Companion generates its own local
  pairing secret, and Trust5 pairs with it by itself. Settings → Key scanner
  shows “Trust5 Companion is connected. The PC scanner is ready.” when the
  Companion health check passes.
- When Chrome starts, Trust5 connects and scans by itself.
- To scan again, click **Trust5 Scan** on the desktop, or click any Scan
  button inside Trust5. If the helper is stopped, the click wakes it through
  Chrome's registered native host (`com.trust5.helper`, saved by the helper
  during pairing), connects, and starts the scan. Nothing else needs pressing.
  The desktop shortcut also opens Trust5 in Chrome at
  `sidepanel.html?autoscan=1`, so the scan starts at once.

If the browser is already open when the helper starts, a one-minute retry
checks again and then scans. If the helper is already running when Trust5 is
installed or the browser starts, the scan runs right away. The helper saves
only the extension id (not a secret) in `.service-data/extension-id.txt` so
the **Trust5 Scan** shortcut can open Trust5 directly. If the extension is
not loaded yet, the shortcut opens Chrome's extensions page and the extension
folder for the one-time step.

### Manual setup

1. Start the local service on the PC (Node 22.5+, no extra packages):

   ```bash
   npm run service
   ```

   It listens on `http://127.0.0.1:47800`. On first run it writes a token to
   `.service-data/token.txt`.

2. Open Trust5 → Settings → **Key scanner**. Wait up to one minute for the
   automatic connection. To connect by hand instead, paste
   `http://127.0.0.1:47800` and the token from `.service-data/token.txt`.
3. Add local folders (one per line) and/or remote machines as a JSON array
   (use **Insert example**). The JSON has the same shape as `targets.json`.
4. Keep **Check which keys are live**, **Save working keys to Key Vault** and
   **Auto-add working keys to provider cards** ticked. Press **Run scan**, or
   **Auto scan PC + network** to also find SSH servers on your attached LANs.

The card shows files read, keys found, and counts for working, rate limited,
rejected, errors and skipped. Working keys are shown masked and saved into the
browser Key Vault with their test result. With auto-add on, each working key
is also added to one provider card for its provider, with the base URL, a
model from the tested key's model list, and the key already filled in. Several
keys for the same provider stack in its key pool. Trust5 uses the next key
automatically when one hits a rate limit or stops working; a limited key rests
and returns to the pool later. The agent moves to another provider only after
every key on that provider fails. Rate-limited and rejected keys are never
sent back to the page and are never saved. One failed SSH machine is listed
and does not stop the other machines.

**Auto scan PC + network** asks the local service to sweep the /24 subnets
this computer is attached to (plus any **Extra network ranges to scan** you
enter) for SSH port 22 only, then tries key login with your own account name
(no password guessing). Up to 25 servers are added as targets; already listed
targets are kept. Servers that do not accept your SSH key show a remote error
and the rest of the scan still runs. The result lists `networkHosts`.

## Automatic scan when Trust5 starts (v0.30.0)

The scan is built into Trust5; there is no separate scanner step. When the
extension is installed, updated or the browser starts, the service worker
reads the saved service URL and token and calls `POST /scanner/run` with
`scanPc: true`, `autoNetwork` and the saved `networkCidrs`. Working keys go
to the Key Vault and onto the correct provider cards (same rules as
auto-add above), then the result is saved under
`chrome.storage.local["trust5.autoScanState.v1"]`.

In **Settings → Key scanner**:

- **Scan this PC and network automatically when Trust5 starts** (on by
default) controls `settings.autoScanOnStart`.
- **Include network servers in the automatic scan** (on by default) controls
`settings.autoScanNetwork`.
- **Extra network ranges to scan** accepts up to 8 ranges separated by comma,
space or newline, for example `192.168.1.0/24, 10.0.0.0/24`. Each range must
be /20 or smaller (at most 4096 addresses); invalid or too-large ranges are
rejected and the saved ranges stay as they were. The same limit is enforced
by the service on `networkCidrs`.
- The card shows the last scan result and time.

Since v0.30.1, if the service URL or token is missing, the worker pairs with
a running helper on `http://127.0.0.1:47800` (`GET /pair`) before scanning.
The helper answers `/pair` only for a loopback Host with the custom
`x-trust5-pair: 1` header and sends no CORS header, so normal websites cannot
read it. If the helper is not running yet, startup skips quietly and a
one-minute alarm retries; once the helper starts, the alarm pairs and scans.
If the helper is still down or the token is wrong, the message says so.

The side panel has **Find API keys on PC & network** in the `+` menu and the
command palette (Ctrl/Cmd+K). It sends `AUTO_SCAN_NOW` to run the same scan
manually and shows a chat note with the counts.
A scan longer than 5 minutes is stopped and reported; settings are re-read
before saving so edits made during a scan are not overwritten.

The card has the same **Safety and limits** text as this guide:

- Only scan machines you own or have written permission to test.
- Scanning is read-only. Key checks are one read-only request per provider.
- Only HTTP 2xx keys are saved. 429 (rate limited) is shown but not saved.
  401/403 (rejected) is not saved.
- Remote SSH scans read text-like files under 512 KiB
  (`.txt .md .csv .log .json .yaml .yml .env .ini .cfg .conf .xml .rst` and
  `.env*`) and do not open binary `.docx` files. Local scans also open archives
  and Office files.
- Key-file login is recommended. Passwords are sent to `ssh` through a
  temporary helper, cleaned up after each machine, and never shown.
- Full keys and passwords are never printed. Results stay on this PC.
- The service token is stored in `chrome.storage.local` under
  `scanServiceSettings` and is not part of backups. Pairing only runs against
  a loopback helper; a saved non-local service URL is left alone. Delete or
  rotate `.service-data/token.txt` if it leaks.

The card also has **Copy CLI command** for running the script directly on this
or another PC, and a link to this guide (`docs/SCANNER.md`).

The local service route is `POST /scanner/run` with the bearer token. It
accepts `{ roots, targets, test, delayMs, timeoutMs, scanPc, autoNetwork,
networkCidrs }` and returns `{ ok, filesRead, scanned, tested, summary,
working, networkHosts, remoteErrors, seconds }`. `networkCidrs` is an optional
list of up to 8 IPv4 ranges; each must expand to at most 4096 addresses. Untested runs (`test: false`) return counts only and
no key values. Each `working` entry includes the tested key's `models` list,
which auto-add uses to pick a default model when the provider catalog has
none.

## Quick start

Run on the PC (Node 22.5+, no dependencies):

```bash
# Local scan only (all candidates → trust5-keys.json)
node agent/trust5-scan.mjs C:\Users\me

# Local scan, test every key, save only working keys
node agent/trust5-scan.mjs --test --out all.json --live-out live.json \
  --vault trust5-vault-backup.json C:\Users\me

# Find machines on the network first
node agent/trust5-scan.mjs --net

# Scan other machines over SSH, then test and save working keys
node agent/trust5-scan.mjs --targets targets.json --test --out all.json \
  --live-out live.json --vault trust5-vault-backup.json
```

`--delay MS` (default 150) sets the gap between key checks. `--timeout MS`
(default 12000) sets each key check timeout. `--ssh-bin PATH` lets you use a
different SSH client.

## Targets file

`targets.json` is a JSON array (or `{ "targets": [...] }`):

```json
[
  {
    "host": "192.168.1.20",
    "user": "alice",
    "port": 22,
    "keyPath": "/home/me/.ssh/id_ed25519",
    "paths": ["/home/alice/Documents", "/srv/app"]
  },
  {
    "host": "work-laptop.local",
    "user": "bob",
    "password": "your-password-here",
    "shell": "powershell",
    "paths": ["C:\\Users\\bob\\Documents"]
  }
]
```

- `host` and `user` are required. `port` defaults to 22.
- Use `keyPath` (recommended) or `password`. Passwords are passed to `ssh`
  through a temporary `SSH_ASKPASS` script with mode 700, are cleaned up after
  each target, and are never printed. This needs OpenSSH 8.4 or newer.
- `paths` defaults to `["$HOME"]` on POSIX.
- `shell` is `"posix"` (default) or `"powershell"` for Windows OpenSSH.
- If the targets file contains passwords and other users can read it, the
  script warns you to run `chmod 600 targets.json`. Keep the file private and
  delete it when done.
- Host keys use `StrictHostKeyChecking=accept-new` with a temporary
  `known_hosts` file. A connection failure is reported in `remoteErrors` and
  scanning continues with the next target.

## How keys are checked

`agent/trust5-keycheck.mjs` sends one read-only GET to each provider's model or
account endpoint with the key in the correct header or query parameter. It
covers OpenAI, Anthropic, OpenRouter, Groq, Google Gemini, Hugging Face, xAI,
NVIDIA, Together, Cerebras, Replicate, GitHub Models, DeepSeek, Mistral,
Cohere, Fireworks, DeepInfra, SambaNova, Nebius, Venice, Qwen and Moonshot.

- HTTP 2xx: `working` — saved as live.
- HTTP 429: `rate_limited` — reported, not saved (not proven live).
- HTTP 401/403: `rejected` — if the key names more than one provider, the next
  provider is tried.
- Network error, timeout or other HTTP status: `error` — not saved.
- Unknown provider: the OpenAI endpoint is tried as a fallback. `skipped` is
  reported only if no endpoint can be tried.

Only 2xx keys go into `trust5-live-keys.json` and the vault backup. Full keys
are never printed; the CLI shows provider, status and HTTP code only.

### Testing without real providers

`--endpoints FILE` replaces the probe URLs. This is for tests and self-hosted
gateways:

```json
{ "openai": { "url": "http://127.0.0.1:9999/ok" } }
```

## Import into the extension

1. Open Trust5 → Settings → Key Vault.
2. For live keys: **Import backup…** and pick `trust5-vault-backup.json`
   (the file written by `--vault`). Each key keeps its test result.
3. For all candidates: **Import agent file…** and pick `trust5-keys.json` or
   `trust5-live-keys.json`, then test or save them in the card.

Treat `trust5-keys.json`, `trust5-live-keys.json` and the vault backup like
passwords. Delete them after import if you do not need them.

## What was tested here

- `tests/agent-scan.test.js` and `tests/keycheck.test.js` (23 tests): local
  scan, archive scan, fake SSH remote scan over `--ssh-bin`, password askpass
  env check, PowerShell command encoding, marker parsing, key check against a
  local HTTP server (200/401/429/error), live-file build, vault create and
  merge, CLI end to end.
- A manual CLI run with a test folder, a fake remote machine, and a local
  check server: four candidates → two working keys saved to
  `trust5-live-keys.json` and the vault backup; the 429 and 401 keys were not
  saved; no full key appeared in stdout.
- `tests/scanner-service.test.mjs` (7 tests): service auth, CORS preflight,
  input checks, local scan with a local check server, remote merge and
  password stripping.
- `tests/scanner-e2e.mjs` (9 checks, real Chromium extension + real local
  service + local fake check server): the Settings card ran a local folder
  scan, saved exactly 1 working key to the extension Key Vault, showed 1
  working / 1 rate limited / 1 rejected, showed only the masked key, saved
  the service settings, tested the manual save button with no duplicate, and
  had zero page or console errors. Screenshot: `logs/scanner-options.png`.

## What was not tested here

- No real SSH server or Windows PowerShell host was available. The SSH
  transport was tested with a fake `ssh` binary that receives the same
  arguments and environment as the real client.
- No real provider API key was available. Key checks ran against a local
  HTTP server, not live provider APIs.
- Password login with real OpenSSH `SSH_ASKPASS` was not run against a real
  server here; key-file login is the safer path and is what the script
  recommends.

## Scan all PC button (v0.27.0)

The **Key scanner** card has a **Scan all PC** button. You do not type any
folder. The local service finds your local drives and home folder:

- Windows: all fixed drives from `Win32_LogicalDisk` where `DriveType=3`
  (PowerShell, with `wmic` fallback), plus your home folder.
- macOS / Linux: the disk root `/`.

It skips operating-system folders (`Windows`, `Program Files`, `usr`, `proc`,
`bin` and similar), caches and app data stores, and opens only key-like files
with the normal scanner rules.

A whole-PC scan is bounded: it stops at 15,000 files, 25,000 folders or
45 seconds. When it stops early the reply has `truncated: true`, a
`stopReason` (`files`, `folders` or `time`) and a warning. The page shows the
note so you know the result is partial. For a deeper scan, list a smaller
folder and press **Run scan**; listed folders have their own 20,000-file /
60-second limit. On the command line, whole-disk scans have no such limit:
`node agent/trust5-scan.mjs /` or `node agent/trust5-scan.mjs C:\ D:\`.

The same whole-PC scan is available in **Providers on this PC** as the
`scanPc: true` option on `POST /providers/discover`.

Folders you list are now absolute or relative to your home folder, and may be
pasted in quotes. A missing or unreadable folder is shown as a clear error or
warning instead of silently doing nothing.
