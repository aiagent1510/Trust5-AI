# Trust5 security review for the updater and Companion work

## Controls added
- Companion listens on loopback and authenticates protected routes with a bearer token compared using constant-time equality.
- CORS allows only the configured Chrome extension ID.
- Local PC scan is read-only.
- Network Scan accepts only explicitly paired SSH config aliases. Pairing must complete a real SSH inventory call before saving. SSH uses BatchMode, StrictHostKeyChecking, a connection timeout and a fixed encoded PowerShell inventory command. Host aliases are strictly validated and never become arbitrary command text.
- Update feeds and package URLs require HTTPS. Release manifests are Ed25519-signed and verified against the pinned `update-public-key.pem` before any package URL or hash is trusted.
- GitHub release checks bind the signed manifest to the same release tag and to a checksum-bound package asset.
- Release versions are stamped from the git tag into both Companion and extension metadata, and the Windows updater verifies both installed versions.
- The updater stages files, keeps the user's extension storage and Companion data outside the replaced directories, backs up installed files, restarts the scheduled task and checks the health endpoint. Pre-install failures, corrupt checksum, invalid ZIP layout, successful deployment and health-failure rollback are covered by the Windows CI integration test.

## Important limitations before public production
- The signing private key must be stored in GitHub Actions secret `TRUST5_UPDATE_SIGNING_KEY` and backed up securely. The release workflow fails if the secret is missing or does not match the committed public key. Rotation and revocation need an operational procedure.
- Authenticode signing of the PowerShell script and Node executables is not implemented. Windows may still show unknown-publisher warnings for downloaded scripts.
- The Chrome extension currently requests `<all_urls>` host access and the `debugger` permission because its existing browser-agent features work across arbitrary sites. This is broad access. It was not narrowed in this change because doing so without redesigning site access would break existing browser automation. A separate permission redesign should use optional site grants and explicit user approval.
- The extension's existing AES-GCM storage key is deterministically derived from public extension information. The source correctly describes this as obfuscation, not protection against someone with access to the unlocked browser profile. For stronger at-rest protection, move long-lived secrets into a Windows DPAPI-backed Companion vault and expose only scoped operations to the extension.
- The unpacked extension can be staged by the updater, but Chrome may require a manual Reload. Chrome Web Store distribution is required for Chrome-managed silent extension updates.
- The Windows CI integration test uses a temporary scheduled task and loopback server on a disposable runner. It does not test every Windows edition, antivirus product, or locked-file condition on a real user desktop.

## Operational requirements
- Run `node tools/trust5-companion/scripts/release-sign.cjs generate` once, commit `update-public-key.pem`, and add the private key as secret `TRUST5_UPDATE_SIGNING_KEY`.
- A tagged GitHub Release must be published through `.github/workflows/release-package.yml` before the update check can offer a release.
- Windows OpenSSH Client must be installed for Network Scan.
- Each remote PC must have a configured SSH alias, a working key and a trusted host key in the current user's known_hosts file.
- The Companion scheduled task must be installed and running before a one-click update can start.
