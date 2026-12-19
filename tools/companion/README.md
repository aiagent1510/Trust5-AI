# Trust5 local companion prototype

This optional Node.js companion is an independent localhost task service. It persists task records to a local JSON file, recovers after restart, exposes authenticated health/task/control endpoints, and can generate draft/plan/answer results using a configured local Ollama model. When `TRUST5_WORKSPACE_ROOT` is explicitly configured, it also supports reading allowed text files and staging file replacements for explicit review, approval, backup and rollback. With `TRUST5_OLLAMA_MODEL` configured, the extension can ask the loopback Ollama model to draft a full-file replacement for a selected file; the result remains a pending proposal and requires explicit human review and approval. It does not execute shell commands, run tests/builds, browse sites, send messages, or perform external actions. The local model is not an autonomous computer-control agent.

## Install and run

Requirements: Node.js 18+ (no external packages).

```powershell
$env:TRUST5_DATA_DIR = "$env:LOCALAPPDATA\Trust5\Companion"
$env:TRUST5_EXTENSION_ORIGIN = "chrome-extension://YOUR_EXTENSION_ID"
$env:TRUST5_OLLAMA_URL = "http://127.0.0.1:11434"
$env:TRUST5_OLLAMA_MODEL = "qwen2.5:7b"
# Optional role-specific local models for Team mode (same Ollama instance)
$env:TRUST5_OLLAMA_PLANNER_MODEL = "qwen2.5:7b"
$env:TRUST5_OLLAMA_WORKER_MODEL = "qwen2.5:14b"
$env:TRUST5_OLLAMA_REVIEWER_MODEL = "qwen2.5:7b"
node .\tools\companion\companion.cjs
```

It binds only to `127.0.0.1:3216` by default. On first run it generates `pairing-token.txt` in the data directory; protect this file and pass its content as `Authorization: Bearer <token>`. Never paste the token into logs or public issues. Keep `TRUST5_DATA_DIR` private. The API accepts requests only from the configured extension Origin (requests with no Origin are intended for local diagnostics and still require the token). No permissive CORS response is returned for other sites.

Endpoints: `GET /health`, `GET /diagnostics`, `GET /tasks`, `POST /tasks` with JSON `{ "instruction": "...", "priority": 2, "mode": "focused|team" }`; `/diagnostics` returns coarse local OS, CPU, memory, home-volume capacity, and actionable low-resource warnings. It deliberately does not enumerate files, running processes, installed apps, hostnames, or LAN devices. Diagnostics are available only through the authenticated loopback Companion API and can be run from Settings with **Scan this paired PC**; it is a local health snapshot, not a malware or network scanner. `POST /tasks/:id/pause|resume|stop`; and `GET|PUT /profile-sync` for an opaque encrypted settings snapshot. Trust5 encrypts preferences and provider API keys in the extension with AES-GCM using the high-entropy pairing token. The Companion validates size/format and stores only ciphertext in `profile-sync.json`; it cannot decrypt the snapshot. Enable encrypted profile sync in Trust5 Settings to upload after each Save. Other Trust5 installs paired to the same Companion can restore a newer snapshot. Keep the companion data directory and pairing token private. Tasks run sequentially against the configured loopback Ollama API; `health.executorConfigured` indicates whether a model is set. Generation has a ten-minute task timeout, at most three attempts, and interrupted `running` tasks recover as queued until the attempt cap is reached. `stop` cancels an active generation. Focused mode plans and completes local text subtasks. Team mode uses planner, worker, reviewer, and orchestrator roles; by default these roles share the configured local model, or you can set separate `TRUST5_OLLAMA_PLANNER_MODEL`, `TRUST5_OLLAMA_WORKER_MODEL`, and `TRUST5_OLLAMA_REVIEWER_MODEL` values to use different local models on that same Ollama instance. It persists a bounded team transcript and allows at most one reviewer-requested revision. Agents work sequentially through the orchestrator, not concurrently, and they do not create an infinite stream of tasks. Task text is sent only to the local Ollama endpoint configured by the operator; the service rejects non-loopback or non-HTTP executor URLs.

## Windows startup

Use Windows Task Scheduler to create a task triggered **At log on**, with the action `node.exe` and argument pointing at `tools\companion\companion.cjs`. Set the Start in directory to the repository. Add `TRUST5_DATA_DIR` and `TRUST5_EXTENSION_ORIGIN` as user environment variables before registering the task. Start with “Run only when user is logged on”; review the account and file ACLs. Configure Task Scheduler to restart the task after failure, and optionally use a daily restart only after considering impact on active work. Keep the PC plugged in, connected, and awake. This provides no-subscription-cost local availability only while your own PC, Node.js, Ollama, model, and network remain available; Windows sleep/shutdown and outages interrupt work. It is not cloud-hosted or literally guaranteed 24/7. Local models avoid per-request provider charges but still use electricity and hardware. The worker drains queued tasks and does not invent tasks. Stop it from Task Manager or Task Scheduler; do not delete `tasks.json` if queued work should survive.

## Pair the Chrome extension

1. Start the companion with `TRUST5_EXTENSION_ORIGIN` set to the exact installed extension origin (`chrome://extensions` → extension details → ID, formatted as `chrome-extension://<id>`).
2. Copy the secret from `pairing-token.txt` and open Trust5 settings. Save it as **Local companion pairing token**; it is stored in the existing encrypted API-key category. Set the companion URL to `http://127.0.0.1:3216` and save.
3. Reopen the side panel, choose **Tasks**, and check that it reports the companion online and the local model ready. Queue, pause, resume, stop, and inspect local task results there.

The task panel reports connection failures clearly. The token is never sent in a URL. Do not expose the service on a non-loopback interface or share the pairing token.

## Security and limitations

- Loopback-only listener; bearer authentication on every API route; configured Origin allowlist and no wildcard CORS.
- The bearer token is plaintext in a user-owned file; filesystem permissions are best-effort on Windows and must be checked by the installer. The token is not protected from same-user malware.
- The worker only asks local Ollama for a textual draft/plan/answer. There is no browser, shell, email, or file-system action adapter and no approvals UX for consequential actions. The executor is sequential and one-process only; health reports process liveness and queued count, not model quality.
- There is no atomic multi-process locking; run exactly one companion instance. JSON persistence uses temp-write + rename.
- The companion does not receive screenshots. The chat side panel can request one still frame through browser-mediated `getDisplayMedia`; Chrome shows its chooser and sharing indicator, Trust5 immediately stops the capture track, previews the frame, and sends it only after the user submits the chat message. No continuous or background capture is implemented. The frame remains in the local chat history (not encrypted at rest) until that chat history is cleared.

## Tests

From repository root: `node --test tools/companion/*.test.cjs`. Tests cover local persistence/recovery, validation, retries, cancellation, loopback-only model execution and an HTTP smoke test for bearer authentication, task control and exact-origin CORS. A real Windows/Chrome installation and model execution still need end-to-end validation before distribution.
