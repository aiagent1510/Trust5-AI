# Trust5 security review for the updater and Companion work

## Controls added
- Companion listens on loopback and authenticates protected routes with a bearer token compared using constant-time equality.
- Windows setup stores the bearer token and validated Chrome extension ID in a current-user-ACL-protected configuration file; the Companion loads that file before accepting extension origins. CORS allows only the configured Chrome extension ID.
- Local PC scan is read-only.
- Network Scan accepts only explicitly paired SSH config aliases. Pairing must complete a real SSH inventory call before saving. SSH uses BatchMode, StrictHostKeyChecking, a connection timeout and a fixed encoded PowerShell inventory command. Host aliases are strictly validated and never become arbitrary command text.
- Update feeds, package URLs and detached-signature URLs require HTTPS. Release packages are SHA-256-bound in the GitHub asset name and verified before any installation mutation. The updater also verifies a detached Ed25519 signature against the pinned public key in `release-public-key.pem`; unsigned GitHub releases are ignored.
- Updater stages files, keeps the user's extension storage and Companion data outside the replaced directories, backs up installed files, restarts the scheduled task and checks the health endpoint. Pre-install download failure and rollback structure are covered by tests.

## Important limitations before public production
- The release workflow requires the `TRUST5_RELEASE_PRIVATE_KEY` GitHub Actions secret for tag releases. The private key must be kept outside the repository; the matching public key is pinned in the installed Companion. The secret still needs to be configured in repository Actions secrets before the first tagged release can publish. The first signed release must be installed manually so older installations acquire the verifier before automatic signed updates are enabled.
- The Chrome extension currently requests `<all_urls>` host access and the `debugger` permission because its existing browser-agent features work across arbitrary sites. This is broad access. It was not narrowed in this change because doing so without redesigning site access would break existing browser automation. A separate permission redesign should use optional site grants and explicit user approval.
- The extension's existing AES-GCM storage key is deterministically derived from public extension information. The source correctly describes this as obfuscation, not protection against someone with access to the unlocked browser profile. For stronger at-rest protection, move long-lived secrets into a Windows DPAPI-backed Companion vault and expose only scoped operations to the extension.
- The unpacked extension can be staged by the updater, but Chrome may require a manual Reload. Chrome Web Store distribution is required for Chrome-managed silent extension updates.
- Windows CI exercises signed package success and forced mid-install rollback using real ZIP extraction, SHA-256, Ed25519 verification, filesystem replacement and backup restoration. One test mocks task/network boundaries; a second disposable-runner test uses a real Windows scheduled task, real TCP listener and real local health endpoint. The download transport and test signing key are controlled fixtures; the user’s own PC and SSH hosts have not been tested.

## Operational requirements
- Windows OpenSSH Client must be installed.
- Each remote PC must have a configured SSH alias, a working key and a trusted host key in the current user's known_hosts file.
- The Companion scheduled task must be installed and running before a one-click update can start.
- Add the private signing key as the `TRUST5_RELEASE_PRIVATE_KEY` Actions secret before pushing a release tag. A tagged GitHub Release must be published before the update check can offer a release.
