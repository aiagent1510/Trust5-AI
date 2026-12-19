# Trust5 security review for the updater and Companion work

## Controls added
- Companion listens on loopback and authenticates protected routes with a bearer token compared using constant-time equality.
- CORS allows only the configured Chrome extension ID.
- Local PC scan is read-only.
- Network Scan accepts only explicitly paired SSH config aliases. Pairing must complete a real SSH inventory call before saving. SSH uses BatchMode, StrictHostKeyChecking, a connection timeout and a fixed encoded PowerShell inventory command. Host aliases are strictly validated and never become arbitrary command text.
- Update feeds and package URLs require HTTPS. Release packages are SHA-256-bound in the GitHub asset name and verified before any installation mutation.
- Updater stages files, keeps the user's extension storage and Companion data outside the replaced directories, backs up installed files, restarts the scheduled task and checks the health endpoint. Pre-install download failure and rollback structure are covered by tests.

## Important limitations before public production
- SHA-256 detects corruption and binds the package to the feed metadata, but it is not a publisher signature. An attacker who can publish a replacement GitHub release can replace both the package and its hash. Add Ed25519 or Authenticode signing with a private key held in GitHub Actions secrets and a pinned public key in the installed updater before treating releases as cryptographically publisher-authenticated.
- The Chrome extension currently requests `<all_urls>` host access and the `debugger` permission because its existing browser-agent features work across arbitrary sites. This is broad access. It was not narrowed in this change because doing so without redesigning site access would break existing browser automation. A separate permission redesign should use optional site grants and explicit user approval.
- The extension's existing AES-GCM storage key is deterministically derived from public extension information. The source correctly describes this as obfuscation, not protection against someone with access to the unlocked browser profile. For stronger at-rest protection, move long-lived secrets into a Windows DPAPI-backed Companion vault and expose only scoped operations to the extension.
- The unpacked extension can be staged by the updater, but Chrome may require a manual Reload. Chrome Web Store distribution is required for Chrome-managed silent extension updates.
- The Windows CI test exercises a real pre-install download failure and verifies the existing install is preserved. It does not yet run a destructive full success/forced-mid-install rollback against a disposable Windows VM with a real release asset and scheduled task.

## Operational requirements
- Windows OpenSSH Client must be installed.
- Each remote PC must have a configured SSH alias, a working key and a trusted host key in the current user's known_hosts file.
- The Companion scheduled task must be installed and running before a one-click update can start.
- A tagged GitHub Release must be published before the update check can offer a release.
