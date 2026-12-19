# Trust5 Companion update and PC scan
Authenticated local endpoints:
- GET /v1/system/scan: read-only local CPU, memory, OS, uptime and network-interface inventory.
- GET /v1/updates/check: stable/beta HTTPS manifest check.
- GET /v1/updates/status: last updater state.
- POST /v1/updates/install: starts the Windows updater after checking for an available release.
The Companion remains bound to loopback. The updater requires the Trust5 Windows Companion scheduled task to be installed and running. It downloads into staging, verifies SHA-256, backs up the Companion and unpacked extension, replaces files, restarts the task, and checks /v1/health; failure attempts rollback.
Configure TRUST5_UPDATE_FEED_URL and optionally TRUST5_UPDATE_FEED_URL_BETA. Manifest fields: channel, version (semver), packageUrl (HTTPS), sha256 (64 hex characters), notes. SHA-256 protects against corruption but does not authenticate a publisher if the feed and archive are both compromised. Before public production, add a publisher signature (Ed25519 or Authenticode) verified against a public key pinned in the installed updater.
Chrome Web Store distribution is required for Chrome-managed extension updates. An unpacked extension can be staged by the updater but Chrome may require a manual Reload in chrome://extensions.
The PC scan is local and read-only. Paired SSH/network scanning is not implemented by this change and must not be advertised as available.
