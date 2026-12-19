# Trust5 Companion update and PC scan
Authenticated local endpoints:
- GET /v1/system/scan: read-only local CPU, memory, OS, uptime and network-interface inventory.
- GET /v1/updates/check: stable/beta HTTPS manifest check.
- GET /v1/updates/status: last updater state.
- POST /v1/updates/install: starts the Windows updater after checking for an available release.
The Companion remains bound to loopback. The updater requires the Trust5 Windows Companion scheduled task to be installed and running. It downloads into staging, verifies SHA-256, backs up the Companion and unpacked extension, replaces files, restarts the task, and checks /v1/health; failure attempts rollback.
Configure TRUST5_UPDATE_FEED_URL and optionally TRUST5_UPDATE_FEED_URL_BETA. Manifest fields: channel, version (semver), packageUrl (HTTPS), sha256 (64 hex characters), notes. SHA-256 protects against corruption but does not authenticate a publisher if the feed and archive are both compromised. Before public production, add a publisher signature (Ed25519 or Authenticode) verified against a public key pinned in the installed updater.
Chrome Web Store distribution is required for Chrome-managed extension updates. An unpacked extension can be staged by the updater but Chrome may require a manual Reload in chrome://extensions.
The PC scan is local and read-only. Network Scan visits only SSH aliases explicitly paired through the authenticated Companion API. Pairing performs a real SSH inventory request before saving the alias. It requires Windows OpenSSH, a configured alias in the current user's SSH config, key-based non-interactive authentication, and a trusted host key already present in known_hosts. Scans use a fixed read-only PowerShell inventory command, strict host-key checking, connection timeouts and a bounded output buffer; arbitrary LAN ranges and model-supplied shell commands are never scanned or executed.


The `.github/workflows/release-package.yml` workflow creates the release ZIP automatically when a version tag is pushed. Beta tags should include a prerelease suffix, for example `v1.2.0-beta.1`; stable tags should be plain semantic versions, for example `v1.2.0`. The release ZIP must preserve the repository-root layout and include `tools/trust5-companion/src/server.js`, `tools/trust5-companion/Update-Trust5.ps1`, `extensions/chrome/manifest.json`, and the built extension `extensions/chrome/dist/` folder. The updater validates the two fixed manifest/server paths instead of selecting arbitrary matching files from inside dependencies.
