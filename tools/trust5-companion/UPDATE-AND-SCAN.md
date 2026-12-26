# Trust5 Companion update and PC scan

Authenticated local endpoints:
- GET /v1/system/scan: read-only local CPU, memory, OS, uptime and network-interface inventory.
- GET /v1/updates/check: signed stable/beta release manifest check.
- GET /v1/updates/status: last updater state.
- POST /v1/updates/install: starts the Windows updater after verifying a newer signed release.

The Companion remains bound to loopback. The updater requires the Trust5 Windows Companion scheduled task to be installed and running. It downloads into staging, verifies SHA-256 and release versions, backs up the Companion and unpacked extension, replaces files, restarts the task, and checks /v1/health. A failed health check restores the previous files and restarts the old Companion.

## Signed update trust chain

Release manifests are Ed25519-signed. The installed Companion verifies the manifest against `tools/trust5-companion/update-public-key.pem` (or `TRUST5_UPDATE_PUBLIC_KEY`). The updater rejects unsigned, modified, wrong-channel, wrong-version, or mismatched-package manifests.

One-time release key setup:
1. Run `node tools/trust5-companion/scripts/release-sign.cjs generate`.
2. Save the public key as `tools/trust5-companion/update-public-key.pem` and commit it.
3. Save the private key (base64) as the GitHub Actions secret `TRUST5_UPDATE_SIGNING_KEY`.
4. Keep a secure offline backup of the private key. Never commit it.

The release workflow refuses to publish a tag release when the signing secret is missing or does not match the pinned public key.

Custom feeds (`TRUST5_UPDATE_FEED_URL` and `TRUST5_UPDATE_FEED_URL_BETA`) must return a signed envelope:
```json
{
  "schema": "trust5.signed-release-manifest.v1",
  "manifest": {
    "channel": "stable",
    "version": "1.2.0",
    "packageUrl": "https://example.com/Trust5-Release-v1.2.0-<sha256>.zip",
    "sha256": "<64 uppercase or lowercase hex>",
    "notes": "Release notes",
    "publishedAt": "2026-12-19T00:00:00Z"
  },
  "signature": "<base64 Ed25519 signature over the canonical sorted-key JSON of manifest>"
}
```

GitHub Releases use asset `Trust5-Update-<tag>.json` plus the checksum-bound package `Trust5-Release-<tag>-<sha256>.zip`. The updater binds the signed manifest to the same release tag, both asset versions and the package SHA-256.

The release workflow stamps the tag version into the extension manifest, Chrome package metadata and Companion package metadata before building. This keeps the installed version and the update feed version in sync.

SHA-256 protects against corruption. Ed25519 binds the update metadata to the pinned publisher key. Compromised signing keys or a compromised GitHub account with access to the signing secret still require key rotation and revocation.

Chrome Web Store distribution is required for Chrome-managed extension updates. An unpacked extension can be staged by the updater, but Chrome may require a manual Reload in chrome://extensions.

The PC scan is local and read-only. Network Scan visits only SSH aliases explicitly paired through the authenticated Companion API. Pairing performs a real SSH inventory request before saving the alias. It requires Windows OpenSSH, a configured alias in the current user's SSH config, key-based non-interactive authentication, and a trusted host key already present in known_hosts. Scans use a fixed read-only PowerShell inventory command, strict host-key checking, connection timeouts and a bounded output buffer; arbitrary LAN ranges and model-supplied shell commands are never scanned or executed.

## Windows updater test coverage

`.github/workflows/windows-companion.yml` runs the Companion tests on `windows-latest` and executes `tests/windows-update-validation.ps1`. The validation script checks syntax and safety order, then runs real updater entry points against a temporary installation:

- successful update with install, restart, version validation and health check;
- corrupt SHA-256 download that leaves the running install untouched;
- invalid release ZIP layout that leaves the running install untouched;
- restart health failure that restores both Companion and extension files and restarts the previous healthy Companion;
- pre-install unreachable download that preserves the current installation.

The tests use a temporary scheduled task, a loopback HTTPS file server and a temporary `LOCALAPPDATA`. They do not touch the user's installed Trust5 files.
