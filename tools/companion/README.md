# Trust5 local companion prototype

This optional Node.js companion is an independent localhost task service. It persists task records to a local JSON file, recovers after restart, exposes authenticated health/task/control endpoints, and can generate draft/plan/answer results using a configured local Ollama model. It does not execute shell commands, browse sites, send messages, or perform external actions. The local model is an answer generator, not an autonomous computer-control agent.

## Install and run

Requirements: Node.js 18+ (no external packages).

```powershell
$env:TRUST5_DATA_DIR = "$env:LOCALAPPDATA\Trust5\Companion"
$env:TRUST5_EXTENSION_ORIGIN = "chrome-extension://YOUR_EXTENSION_ID"
$env:TRUST5_OLLAMA_URL = "http://127.0.0.1:11434"
$env:TRUST5_OLLAMA_MODEL = "qwen2.5:7b"
node .\tools\companion\companion.cjs
```

It binds only to `127.0.0.1:3216` by default. On first run it generates `pairing-token.txt` in the data directory; protect this file and pass its content as `Authorization: Bearer <token>`. Never paste the token into logs or public issues. Keep `TRUST5_DATA_DIR` private. The API accepts requests only from the configured extension Origin (requests with no Origin are intended for local diagnostics and still require the token). No permissive CORS response is returned for other sites.

Endpoints: `GET /health`, `GET /tasks`, `POST /tasks` with JSON `{ "instruction": "...", "priority": 2 }`; and `POST /tasks/:id/pause|resume|stop`. Tasks run sequentially against the configured loopback Ollama API; `health.executorConfigured` indicates whether a model is set. Generation times out after two minutes, has at most three attempts, and interrupted `running` tasks recover as queued until the attempt cap is reached. `stop` cancels an active generation. Task text is sent only to the local Ollama endpoint configured by the operator; the service rejects non-loopback or non-HTTP executor URLs.

## Windows startup

Use Windows Task Scheduler to create a task triggered **At log on**, with the action `node.exe` and argument pointing at `tools\companion\companion.cjs`. Set the Start in directory to the repository. Add `TRUST5_DATA_DIR` and `TRUST5_EXTENSION_ORIGIN` as user environment variables before registering the task. Start with “Run only when user is logged on”; review the account and file ACLs. Stop it from Task Manager or Task Scheduler. To stop the current instance from PowerShell, find its process and stop that process; do not delete `tasks.json` if queued work should survive.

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
- This prototype does not receive screenshots. The existing extension browser-agent has user-initiated visible-tab screenshots through Chrome's `tabs.captureVisibleTab` and permission/user gesture constraints; protected pages and browser chrome are not capturable. A separate screen-share proof of concept should use browser-mediated `getDisplayMedia` with a visible chooser and active indicator, accept frames only during that user-granted session, and terminate tracks on stop. Do not poll the screen in the background or store/share frames without a separate explicit confirmation.

## Tests

From repository root: `node --test tools/companion/companion.test.cjs`. These test local persistence/recovery, validation, lifecycle transitions, bounded retry tracking, cancellation, and serialized prevention of multiple running tasks. HTTP authentication still needs an end-to-end Windows/Chrome pairing test before extension integration.
