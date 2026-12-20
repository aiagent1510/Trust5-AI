# Trust5 security review for the updater, Companion and extension work

## Controls added
- Companion listens on loopback and authenticates protected routes with a bearer token compared using constant-time equality.
- Windows setup stores the bearer token and validated Chrome extension ID in `companion-config.dpapi` using native Windows DPAPI `CurrentUser` protection and a current-user-only ACL. Legacy plaintext config is migrated only after the encrypted replacement is durable; decryption failure does not fall back to plaintext. CORS allows only the configured Chrome extension ID.
- Companion task execution accepts only validated structured desktop actions. Consequential actions require `confirmed: true`. Commands use fixed executables or fixed encoded PowerShell scripts; task text never becomes shell command text. Desktop actions are Windows-only and write a local audit log.
- Companion task queue stores results and failures, claims action tasks in priority order, and keeps text-only tasks queued for a future planner.
- Windows DPAPI secret vault encrypts provider API keys for the current Windows user with `ProtectedData` (`CurrentUser` scope). The vault file never contains plaintext keys, rejects tampered blobs, and is available only through authenticated loopback routes. The extension can move provider API keys into the vault and removes them from Chrome storage while vault mode is on. The pairing token stays in Chrome as a bootstrap secret.
- Local PC scan is read-only.
- Network Scan accepts only explicitly paired SSH config aliases. Pairing must complete a real SSH inventory call before saving. SSH uses BatchMode, StrictHostKeyChecking, a connection timeout and a fixed encoded PowerShell inventory command. Host aliases are strictly validated and never become arbitrary command text.
- Update feeds, package URLs and detached-signature URLs require HTTPS. Release packages are SHA-256-bound in the GitHub asset name and verified before any installation mutation. The updater also verifies a detached Ed25519 signature against the pinned public key in `release-public-key.pem`; unsigned GitHub releases are ignored.
- Tagged releases require Authenticode signatures on the PowerShell scripts, verified on a Windows runner, in addition to the Ed25519 ZIP signature. Tagged releases also build a Chrome extension ZIP and upload/publish it to the Chrome Web Store when OAuth secrets are configured.
- Updater stages files, keeps the user's extension storage and Companion data outside the replaced directories, backs up installed files, restarts the scheduled task and checks the health endpoint. Pre-install download failure and rollback structure are covered by tests.
- The Chrome extension no longer asks for `<all_urls>` host permission or a static all-site content script. It requests optional access to one website only when the user presses Browser agent, sends a browser-agent task, or chooses Add current webpage. The page controller is injected only after that grant. The optional Trust5 site allowlist adds a second restriction.

## Important limitations before public production
- The release workflow requires `TRUST5_RELEASE_PRIVATE_KEY`, `TRUST5_WINDOWS_CERT_PFX_BASE64` and `TRUST5_WINDOWS_CERT_PASSWORD` for tag releases. The matching public key is pinned in the installed Companion. The first signed release must be installed manually so older installations acquire the verifier before automatic signed updates are enabled.
- The Chrome Web Store upload needs `CHROME_WEBSTORE_EXTENSION_ID`, `CHROME_WEBSTORE_CLIENT_ID`, `CHROME_WEBSTORE_CLIENT_SECRET` and `CHROME_WEBSTORE_REFRESH_TOKEN`. Without them a tag release prints a warning and skips the store upload; the signed extension ZIP is still attached to the GitHub Release.
- The `debugger` permission remains required for browser control and is shown in Chrome. Website access is now optional per site, but `debugger` is still broad access. Users must understand this before enabling Browser agent mode.
- When DPAPI vault mode is off, Chrome API-key storage still uses deterministic AES-GCM obfuscation, which is not protection against someone with access to the unlocked Chrome profile. Turn on DPAPI vault mode for at-rest protection of provider keys. The Companion pairing token and MCP server tokens remain in Chrome storage.
- Desktop actions do not provide arbitrary keyboard, mouse or screen control. Screen capture and free-text AI planning are not built. Do not describe them as complete desktop automation.
- Windows CI exercises signed package success and forced mid-install rollback using real ZIP extraction, SHA-256, Ed25519 verification, filesystem replacement and backup restoration. It also runs a real scheduled-task update/rollback test, a real DPAPI round-trip test and a self-signed Authenticode signing/tamper test. The download transport and test signing key are controlled fixtures; the user's own PC, real Authenticode certificate and SSH hosts have not been tested.

## Operational requirements
- Windows OpenSSH Client must be installed for Network Scan.
- Each remote PC must have a configured SSH alias, a working key and a trusted host key in the current user's known_hosts file.
- The Companion scheduled task must be installed and running before a one-click update can start.
- Add the release signing secrets before pushing a release tag. A tagged GitHub Release must be published before the update check can offer a release.
- Install a trusted Authenticode certificate on Windows. A self-signed certificate is valid for CI signing checks only.
- Follow `AUTHENTICODE.md` for signing secrets and `extensions/chrome/WEBSTORE.md` for store upload secrets.
