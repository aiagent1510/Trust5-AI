# Trust5 Local Companion for Windows

This optional companion is a local, authenticated service for queued text tasks, encrypted Trust5 settings/provider-key sync, and optional project-scoped code proposals. It has no shell or browser tools. File writes are limited to an explicitly configured workspace, are staged as proposals, and require explicit approval; approved edits have guarded rollback.

## Requirements and start

1. Install Node.js 18 or later. For local AI task execution, install and start Ollama first and download a model.
2. Open PowerShell in the extracted folder. Set the exact extension origin and a local model, then start the service:

```powershell
$env:TRUST5_EXTENSION_ORIGIN = "chrome-extension://YOUR_EXTENSION_ID"
$env:TRUST5_OLLAMA_URL = "http://127.0.0.1:11434"
$env:TRUST5_OLLAMA_MODEL = "qwen2.5:7b"
# Optional: explicitly select ONE project folder for scoped code proposals.
$env:TRUST5_WORKSPACE_ROOT = "C:\Users\YOUR_NAME\source\my-project"
node .\companion.cjs
```

The process listens on `127.0.0.1:3216`. It creates its data and pairing token under `%LOCALAPPDATA%\Trust5\Companion` by default. Keep that directory private; the bearer token is a local secret. You can set `TRUST5_DATA_DIR` to another protected location.

If `TRUST5_WORKSPACE_ROOT` is set, Trust5 exposes only existing supported text/code files under that one directory (no `.git`, dependencies, secrets, or symlinks). In the extension’s Background tasks panel, select a file and describe a change to have the configured loopback Ollama model draft a full-file replacement, or paste your own replacement. Inspect before/after text, then explicitly approve or reject. Approval creates a backup; rollback is refused if the file changed again. No tests/builds or shell commands are executed. Leaving the variable unset disables these endpoints.

## Pair and enable encrypted sync

1. In Chrome, open `chrome://extensions`, turn on Developer mode, open Trust5 details, and copy the extension ID.
2. Set `TRUST5_EXTENSION_ORIGIN` to `chrome-extension://<that-id>` and restart the Companion if you change it.
3. Copy `%LOCALAPPDATA%\Trust5\Companion\pairing-token.txt` into Trust5 Settings → Local companion pairing. Keep this token private.
4. Click **Save, authorize & test Companion**. Chrome prompts for access to this loopback service; grant only if you started this Trust5 Companion.
5. To preserve settings and provider keys on the PC, enable encrypted profile sync and click Save. Snapshots use AES-GCM in the extension; the Companion stores only ciphertext. A separate Trust5 installation must be paired with the same Companion token and opt into sync to restore the latest snapshot.

Settings remain in Chrome storage during normal upgrades even if Companion sync is off. Sync is an additional local backup/transfer mechanism, not a cloud service. Do not expose the Companion on a network interface or share the token.
