# Trust5 Windows installation

This bundle contains the Chrome extension, the local Windows Companion and the optional Live Voice session server.

## 1. Install the Chrome extension

1. Extract the ZIP to a permanent folder (do not delete or move it after loading).
2. Open Chrome and visit `chrome://extensions`.
3. Enable **Developer mode**.
4. Choose **Load unpacked** and select the `Chrome-Extension` folder.
5. Copy the 32-character extension ID shown on the Trust5 card.

Chrome requires an extracted folder for **Load unpacked**; do not select a ZIP file. For Chrome Web Store Developer Dashboard submission, download the `trust5-chrome-webstore-upload` artifact and upload the downloaded artifact ZIP itself; its root contains `manifest.json`. Do not upload the all-in-one `trust5-installable-bundle` artifact: that is a nested installer bundle containing the extension, Windows Companion and Live Voice server. This bundle does not silently install browser extensions.

## 2. Install the Windows Companion

Requirements: Windows 10/11, Node.js 18 or newer and PowerShell.

1. Open the `Windows-Companion` folder.
2. Right-click `install-startup.ps1` and run with PowerShell (or open PowerShell in that folder and run `./install-startup.ps1`).
3. Paste the Chrome extension ID when asked.
4. Enter your local Ollama model name (for example, a model already installed in Ollama). Leave blank to configure it later.
5. Optionally enter approved workspace folder paths separated by semicolons. Only those folders are visible to Trust5.
6. Copy the pairing token displayed by the installer.
7. Open Trust5 Settings → Windows Companion, paste the pairing token and test the connection.

The installer registers a scheduled task to start the Companion when you sign in. Windows, Node and the model host must be running for queued work to execute.

To update an existing Companion from an official GitHub release, first download and extract the verified `Trust5-Platform-Companion-Windows.zip` package. From the currently installed `Windows-Companion` folder, run `./update-release.ps1 -Channel stable` (or `-Channel beta`) in PowerShell. The updater uses the GitHub-published asset size and SHA-256 digest, stages the package beside the installation, stops and restarts the scheduled task, health-checks the Companion, and retains the previous installation as a backup. If verification, stop, or health checks fail, the updater refuses or attempts rollback; inspect its error output before retrying. After the Companion has been upgraded once to a package containing the updater, pair it in Platform API mode. Trust5 Settings → Updates can then request the authenticated updater, wait for the Companion to stop/restart, and confirm reconnection/version change. The extension still cannot launch PowerShell directly; the Companion starts a detached updater process. Update logs are written under `%USERPROFILE%\\.trust5-companion\\updates`. Older installs without the update endpoint/script must use the manual PowerShell bootstrap step above once.

## 3. Enable the features

- **Swarm:** choose Swarm in the composer, add a task to the Work queue, and start the Companion worker. Specialists can inspect approved workspace files; the manager can stage file-edit proposals and run fixed npm checks when requested. It can use Windows desktop actions only while the visible 10-minute session is active. By default all roles use the same configured model. Configure distinct models/endpoints with the `TRUST5_SWARM_*_MODEL`, `_BASE_URL` and `_API_KEY` environment variables. Models must support OpenAI-compatible tool calling for these actions; unsupported endpoints fall back to text-only.
- **Build:** choose Build in the composer to queue a development task. Trust5 inspects the approved workspace, can run fixed checks and stages file replacements for review. Preview and explicitly apply any proposed edit; Trust5 does not silently overwrite files.
- **Windows computer:** use Add → Windows computer to browse the approved folders, preview text/source files and launch the allowlisted apps. Browse approved folders and preview text/source files. To edit an existing file, use the editor to prepare a change, preview it, and separately confirm Apply; a backup is saved and can be rolled back. File creation/deletion is not supported. The AI browser agent can also control Windows using screenshot, keyboard and mouse tools after you start the visible 10-minute desktop-control session. It is disabled in Copilot mode; Stop desktop control or Stop All ends the session.
- **Maintenance checks:** select an approved workspace and run the fixed Tests, Build or Security Audit check. Review the project's package scripts before running them.
- **Project memory:** create or select a project, save user-approved shared notes, and attach project files. Chat and Swarm receive that context while the project is active.
- **Backup & Restore:** after pairing the Companion, open Settings → Backup & Restore and choose **Back up settings and API keys**. This stores preferences, model profiles, provider endpoints, registered API keys, chat history, pinned prompts, saved Memory notes, projects, project instructions, project text attachments, shared project notes and Knowledge Library documents/indexes in the Companion's separate Windows DPAPI-encrypted vault. After reinstalling Trust5 on the same Windows user account, pair the Companion and choose **Restore from Windows backup**. Confirm before replacing matching settings. The complete backup is limited to 50 MB; larger Knowledge Libraries need to be reduced or backed up separately.
- **Voice:** browser-native speech recognition/synthesis is available where Chrome supports it. Live speech-to-speech is optional and requires the separate Live Voice server and an OpenAI API key; usage may be billed. To enable it, open `Live-Voice-Server` in PowerShell, set `OPENAI_API_KEY`, set `TRUST5_EXTENSION_ORIGIN` to `chrome-extension://` plus the extension ID copied in step 1, and generate `TRUST5_LIVE_TOKEN` with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. Start `node .\server.mjs`, then paste that token into Trust5 Settings > API keys > Live voice server pairing token. Its model, voice and conversational instructions can be configured through `TRUST5_LIVE_MODEL`, `TRUST5_LIVE_VOICE` and `TRUST5_LIVE_INSTRUCTIONS` on the server. While a visible Windows desktop-control session is active, the voice assistant can also request screenshots and bounded keyboard/mouse actions.

## 4. Stop and uninstall

- Use **Stop worker** or **Stop all tasks** in the Work queue to stop background task processing.
- Close the Companion process or stop the **Trust5 Windows Companion** scheduled task to disable the local runtime.
- Run `uninstall-startup.ps1` to remove the scheduled startup task.
- Remove the extension from `chrome://extensions` if you want to uninstall the Chrome side panel.

## Privacy and limitations

- The Companion binds to loopback only and requires a bearer token.
- Workspace folders must be explicitly configured. Hidden files, common credential/key files, binaries, path traversal and symlink escapes are blocked.
- Trust5 does not search the internet or your computer for leaked API keys. Only credentials you deliberately configure are used.
- Project memory is local to this Chrome profile and only contains notes you choose to save.
- Workspace browsing is read-only unless you explicitly stage and apply a reviewed single-file edit. Maintenance runs only the allowlisted npm checks after you click the corresponding button or explicitly ask the Autopilot agent; it does not execute arbitrary commands or automatically deploy code. Queue agents can stage edit proposals, but cannot apply them without separate user approval.
- Chrome may suspend extension workers. The Companion can run while Chrome is closed, but not while Windows or the Companion is stopped.
- Cloud model and Live Voice usage may incur provider charges. No provider offers unlimited free usage by default.


## Which download should I use?

- **Chrome Web Store upload:** download the artifact named `trust5-chrome-webstore-upload` and upload the downloaded artifact ZIP itself in the Chrome Web Store Developer Dashboard. The artifact ZIP has `manifest.json` at its root (it is not a ZIP-inside-a-ZIP).
- **Chrome Developer Mode / Load unpacked:** download and extract `trust5-chrome-webstore-upload`, then select the extracted folder containing `manifest.json`; alternatively use the extracted `Chrome-Extension` folder from the all-in-one bundle.
- **Full Windows installation:** download `trust5-installable-bundle` and extract it once. The extracted folder contains `Chrome-Extension`, `Windows-Companion`, `Live-Voice-Server`, `README.md` and this installation guide.

The CI packaging check verifies Manifest V3 and every local file referenced by the manifest before producing the Chrome ZIP. A passing CI check verifies archive structure; final Chrome Web Store acceptance and browser installation still need to be confirmed in the target Chrome account/device.


The profile vault is protected using Windows DPAPI CurrentUser. It is intended for recovery on the same Windows user profile; it is not a cross-PC migration format. The encrypted vault is stored under the Companion data directory (by default `%USERPROFILE%\\.trust5-companion\\profile.vault`). Do not delete that directory if you want to retain your profile backup.
