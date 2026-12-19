# Trust5 Windows Companion self-updates

The Companion exposes authenticated update endpoints:

- `GET /v1/update/check` checks the latest stable GitHub Release and compares its semantic version with the installed package.
- `POST /v1/update/apply` downloads the release archive and SHA-256 checksum, verifies the archive before touching installed files, and launches a detached PowerShell updater.

## Installation and rollback sequence

The detached updater waits for the current Companion process to exit, stops the existing `Trust5 Windows Companion` scheduled task, and waits for the local listening port to close. It extracts the verified package into a staging directory beside the installation (same volume), validates the package identity/version and required server entry point, then renames the old application directory to a backup and moves the staged directory into place.

It starts the existing scheduled task and polls `/v1/health` for the exact target version. If the new Companion does not become healthy, it stops the task, restores the previous application directory and restarts the previous version. The backup is deleted only after the new version reports healthy.

Persistent user data is separate from application files. By default it lives in `%USERPROFILE%\.trust5-companion`; it is not part of the release archive and is not copied, replaced or deleted by the updater. If a custom `TRUST5_DATA_DIR` points inside the replaceable application directory, the update is refused to avoid data loss.

## Automatic release publishing

The `Trust5 Windows Companion release` GitHub Actions workflow runs automatically when Companion files change on `main`, and can also be run manually. It reads the version from `tools/trust5-companion/package.json`, runs the Companion tests, parses the generated PowerShell updater, creates the ZIP and checksum file, and publishes an immutable GitHub Release named `vMAJOR.MINOR.PATCH`.

To publish a new version, bump the Companion package version in the same main-branch change as the implementation. The workflow does not overwrite an existing release tag or its assets. The release is published only after the checks pass.

## Integrity and trust boundary

The updater requires the exact expected asset names and GitHub release URL path for this repository, downloads over HTTPS, and verifies SHA-256 before installation. SHA-256 detects corruption or a mismatched package; it is not a publisher signature. The current trust boundary is HTTPS plus the exact Trust5 GitHub repository release location. Do not describe the package as cryptographically signed until a publisher-signature or GitHub attestation verification mechanism is implemented.

## First-time bootstrap and supported installation

Existing Companion 1.0.0 installations require the documented one-time bootstrap to an updater-capable version because the older version does not contain the update endpoints. Follow the bootstrap instructions in the install bundle. Future releases can be installed through Trust5 for Windows installations managed by the `Trust5 Windows Companion` scheduled task.

The Chrome extension is updated separately by Chrome's supported distribution mechanism. Chrome Web Store distribution is recommended. An unpacked extension or manually installed ZIP cannot silently receive Chrome Web Store updates; it must be switched to the supported distribution channel once.
