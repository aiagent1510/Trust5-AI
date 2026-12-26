## Portable full-profile backup

The Companion supports a portable encrypted backup of the Trust5 v0.9.9 full-backup format. After unlocking the portable vault, the paired extension can send its in-memory backup to `POST /v1/profile-backup/portable/export`; the Companion validates the payload and encrypts it with AES-256-GCM using the portable vault's scrypt-derived key. The endpoint returns only the encrypted envelope. On another authorised PC, unlock with the same passphrase and send that envelope to `PUT /v1/profile-backup/portable/import`; the Companion decrypts and validates it before returning the backup to the extension's existing restore flow.

The portable profile vault is stored separately as `profile.portable.vault.json`, does not depend on Windows DPAPI, and is transferable between PCs. The encrypted file contains provider keys after decryption, so keep it private and store the passphrase separately. Losing the passphrase makes the backup unrecoverable. This format currently covers the v0.9.9 browser-side full-backup payload; it does not package workspace directories, Companion task queue/checkpoints or staged workspace proposal backups.

# Trust5 Windows Companion

The Companion is a local Windows process for persistent Trust5 task storage and a tool-enabled OpenAI-compatible AI task worker. It binds only to `127.0.0.1`; never expose port 43127 to your LAN or the public internet.

## Automatic startup and pairing (v0.31.0)

The Trust5 startup wrapper (`service/startup-wrapper.mjs`, run hidden at Windows login by the Trust5 installer) starts both the helper and the Companion. The Companion generates its own local pairing secret in `.companion-data/pairing-secret.txt` when `TRUST5_COMPANION_TOKEN` is not set, and Trust5 pairs with it automatically through loopback `GET /v1/pair` (custom `x-trust5-pair: 1` header, no CORS reply). The pairing also saves the Chrome extension id for the origin allowlist. No token copy or manual start command is needed. `GET /v1/health` reports `scanner: { connected: true, endpoint: "/v1/system/scan" }`, and Settings → Key scanner shows when the Companion scanner is ready. The legacy `install-startup.ps1` interactive installer is still present for the standalone task worker; the main Trust5 installer uses the startup wrapper.

## Requirements
- Windows 10/11
- Node.js 18 or later
- PowerShell

## Run manually
```powershell
$env:TRUST5_COMPANION_TOKEN = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
$env:TRUST5_AI_MODEL = "your-installed-ollama-model"
node .\src\server.js
```
For Ollama, the default endpoint is `http://127.0.0.1:11434/v1`. For another OpenAI-compatible endpoint set `TRUST5_AI_BASE_URL` and, if required, `TRUST5_AI_API_KEY` before starting the Companion.

## Authenticated API
- `GET /v1/health` reports service, queue and worker configuration status.
- `GET /v1/tasks` and `POST /v1/tasks` list and add tasks.
- `GET /v1/worker/status`, `POST /v1/worker/start`, `POST /v1/worker/stop` control the worker.
- `POST /v1/stop-all` stops the worker and pauses queued/running tasks.

The worker processes one queued task at a time, stores results in the task record and retries failed tasks within the retry limit. It supports text, Build and Swarm task modes. Build mode inspects the approved project, stages replacement previews, and can run the fixed project checks; it never applies changes without the user. Standard tasks can use tool calls for configured workspace listing/reading, staged edit proposals, fixed project checks and Windows desktop actions during an active user-started session. Swarm tasks use three concurrent read-only specialist passes (research, planning and critical review), followed by a manager synthesis pass that can stage edits and run fixed checks when requested. Each role defaults to the main configured model, but can use its own OpenAI-compatible endpoint/model/key via `TRUST5_SWARM_RESEARCH_*`, `TRUST5_SWARM_PLANNING_*`, `TRUST5_SWARM_REVIEW_*` and `TRUST5_SWARM_MANAGER_*` environment variables (suffixes: `MODEL`, `BASE_URL`, `API_KEY`). This lets you mix local and hosted models; credentials stay in the Companion process environment. This is multi-agent orchestration, not four independent frontier models unless you configure distinct models. Tool calling requires a compatible model endpoint; if the endpoint rejects function tools, the worker falls back to text-only mode. The worker never applies a staged file edit: the user must approve it separately. It cannot create/delete files or execute arbitrary shell commands. Interrupted running tasks are returned to the queue on restart.

## Scoped Windows access
Set `TRUST5_WORKSPACE_ROOTS` to one or more explicitly approved folders, separated by the platform path separator (semicolon on Windows). Authenticated endpoints list those roots, browse folders and read allowlisted text/source files up to 1 MB. Hidden files, common secret filenames, key/certificate files, binaries, path traversal and symlink escapes are blocked. File edits are available only through a staged proposal: Trust5 previews the original and proposed text, requires a separate explicit Apply confirmation, saves a backup before replacement, and supports rollback if the file has not changed since. Proposal state and backups are stored locally so rollback survives a Companion restart. New file creation and deletion are not supported. `POST /v1/desktop/launch` launches only named allowlisted apps (Notepad, Calculator, Explorer, Paint, Chrome, Edge or VS Code); it does not accept shell commands or arbitrary executable paths. App launch is a direct user action in the extension.

## User-triggered project maintenance
The authenticated `POST /v1/maintenance/run` endpoint supports only `tests`, `build` and `audit`. It runs the corresponding fixed npm command in the selected approved workspace root, with a 3-minute timeout and bounded, secret-redacted output. It does not accept arbitrary commands or arguments. The user must trigger each check; package scripts are project code and should be reviewed before running them. This is a diagnostic runner, not automatic self-modification or deployment.

## Security and current scope
Use a random bearer token of at least 32 characters and pair only the exact Chrome extension ID through `TRUST5_EXTENSION_ID`. The Companion is bound to loopback and should not be exposed to other devices. The configured AI endpoint is an explicit administrator setting; credentials should be saved through the portable AES-256-GCM provider vault; environment variables remain an optional administrator-managed fallback. Never put credentials in the endpoint URL.

This version executes bounded **text, Build and Swarm** tasks through an OpenAI-compatible chat-completions API and limited tool calls for configured workspace access, staged edits, fixed project checks and an active desktop session. It does not run arbitrary shell commands, create/delete files, browse authenticated sites, or perform account/financial actions. Desktop input is limited to a visible, time-limited user-started session with a fixed key allowlist and explicit Stop control. File edits are restricted to staged changes with preview, explicit apply and backup rollback. Workspace access is limited to configured roots. Agents can read safe text/source files and stage replacement proposals; only a separately confirmed apply operation changes an existing file. It is not a 24/7 guarantee: Windows, the Companion and the model endpoint must remain available. The Chrome browser agent can call the Windows desktop tool only while the user-started 10-minute session is active. It can capture a desktop screenshot and send bounded keyboard/mouse input. Copilot mode cannot execute Windows desktop actions; stopping the agent or Stop All ends the session.


Optional unattended queue processing: the Windows startup installer asks whether to auto-start the worker at user logon. If enabled, it resumes queued tasks after Windows and the Companion start, provided the model endpoint is configured and reachable. This can consume model/API credits. The worker cannot run while the PC is off or asleep; desktop-control sessions still require a user to start them visibly. Run `uninstall-startup.ps1` to remove the startup task and disable auto-start.


## Encrypted profile backup

When paired with the Windows Companion, open **Settings → Backup & Restore** and choose **Back up settings and API keys**. Trust5 saves registered Preferences, API Keys and User Data (including chat history and pinned prompts), saved Memory notes, Projects, project instructions, project text attachments, shared project notes and the Knowledge Library's indexed documents, chunks and available embeddings to a separate local vault. The vault is protected at rest with Windows DPAPI using the current Windows user; there is no plaintext fallback. Use **Restore from Windows backup** after reinstalling the extension, then confirm the restore. The vault is tied to the same Windows user profile and cannot be decrypted by another Windows account or a different PC. Conversation transcripts and the separate Knowledge Library index are not part of this backup yet. The vault is stored under `%USERPROFILE%\\.trust5-companion\\profile.vault`; do not delete that directory if you want to keep the backup.

## Desktop executor and remote device pairing

The Companion also has a consent-gated desktop executor (screen capture and
mouse/keyboard input, each action approved once and verified afterwards) and a
pairing system for remote devices (short-lived single-use codes, revocable
hashed tokens, per-device capability lists, health status and history). See
`DESKTOP-EXECUTOR.md` for the rules and routes. The logic and routes are tested
on Linux with a fake desktop driver; the Windows PowerShell driver still needs
a real Windows test.

## Portable provider configuration and credentials

The authenticated provider API lets the Trust5 extension or another paired local UI configure the Companion without putting secrets in provider settings files:

- `GET /v1/provider` — current endpoint/model, configuration status and vault state.
- `PUT /v1/provider` — save the OpenAI-compatible endpoint, exact model ID and keyless setting. A supplied API key is encrypted only after the portable vault has been unlocked.
- `POST /v1/provider/unlock` / `POST /v1/provider/lock` — unlock or clear the in-memory passphrase.
- `POST /v1/providers/models` — discover live model IDs from the configured `/models` endpoint.
- `GET /v1/provider/vault/export` / `PUT /v1/provider/vault/import` — transfer the encrypted vault between authorised PCs.

The provider endpoint and model ID are stored in `provider.json`; API keys are stored separately in `provider.vault.json` using AES-256-GCM with a scrypt-derived key. The passphrase is not persisted by the Companion. Public HTTP provider endpoints are rejected; use HTTPS for public services. HTTP remains available for local/private-network Ollama and LM Studio endpoints. Keyless endpoints omit the Authorization header.

The portable provider vault is distinct from the existing Windows DPAPI profile backup. The portable vault can be moved to another authorised PC with its passphrase; the DPAPI profile backup remains bound to the same Windows user.
