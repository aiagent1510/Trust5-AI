# Trust5 automatic updates and recovery

## What happens when a release is ready

Trust5 uses the supported update channel for each component rather than trying to overwrite running browser or Windows application files.

- **Chrome extension:** Chrome downloads and stages an extension update from the same distribution channel used to install Trust5. The service worker receives `runtime.onUpdateAvailable`; Trust5 shows the update action only when Chrome has confirmed a staged update. The user clicks **Update & restart**, and Trust5 activates it with `chrome.runtime.reload()`. Chrome Web Store distribution is the recommended route. An unpacked extension cannot silently update itself from a GitHub ZIP.
- **Windows Companion:** the paired extension checks the Companion's authenticated `/v1/update/check` endpoint. When a newer stable GitHub Release is available, the same Trust5 update banner offers **Update & restart**. The Companion downloads the exact release assets over HTTPS, validates their repository release paths and SHA-256 checksum, then launches a detached updater.
- **Combined UI:** the extension presents a single update notice when either component has a confirmed update. It stays hidden when neither component has one. The Companion update and Chrome update remain independently activated because Chrome controls its own extension installation.

## Automatic Companion release pipeline

The `Trust5 Windows Companion release` workflow runs automatically when files under `tools/trust5-companion/` change on `main`, and it can also be started manually. It reads the version from `tools/trust5-companion/package.json`; no separate version string is maintained in the workflow.

After tests and generated PowerShell syntax validation pass, it packages the Companion, creates `SHA256SUMS.txt`, and publishes an immutable GitHub Release named `vMAJOR.MINOR.PATCH`. An existing release is never overwritten. To publish a new Companion version, bump the package version in the same change as the Companion code. If that version has already been released, the workflow reports that fact and does not replace the published assets.

The extension build workflow separately builds and tests the Chrome package. If all Chrome Web Store publishing secrets are configured, it uploads the package through the official Chrome Web Store API and submits it for Google's normal review. If those secrets are not configured, CI still builds the extension artefacts but does not pretend that the Web Store has been updated.

## Safe Companion installation

The updater:
1. Refuses unsupported platforms and unsafe data-directory layouts.
2. Fetches only the latest stable semantic-version release from the Trust5 repository.
3. Requires the expected Companion ZIP and checksum asset at the exact GitHub release path.
4. Downloads and verifies the ZIP before changing the installation.
5. Stages the package beside the installed application so the final directory move stays on the same volume.
6. Stops the scheduled Companion task and waits for the listening process to exit.
7. Validates the package name, version and required server entry point.
8. Renames the existing application directory to a backup and moves the staged application into place.
9. Starts the existing scheduled task and waits for the health endpoint to report the expected version.
10. Restores the previous application directory and restarts it if health validation fails.

The persistent Companion data directory defaults to `%USERPROFILE%\.trust5-companion` and is never included in the replaceable application package. A custom `TRUST5_DATA_DIR` located inside the application directory is rejected before download/install. Existing encrypted vaults, provider settings, task data and user files remain outside the update operation.

## Trust and limitations

SHA-256 detects corruption or a package/checksum mismatch; it is not, by itself, a publisher signature. The updater relies on HTTPS and the exact GitHub repository release asset location as its release trust boundary. A future signed-manifest/attestation layer can strengthen publisher authenticity, but should be introduced with a key-rotation and recovery plan rather than an unsigned public key hard-coded into the client.

The updater targets Windows installations managed by the `Trust5 Windows Companion` scheduled task. Existing installations that predate the updater require the documented one-time bootstrap. Chrome updates require the same supported managed distribution channel (normally the Chrome Web Store); manually loaded developer builds must be reinstalled or switched to that channel once.

## Validation

CI runs Companion tests, checks generated PowerShell syntax, builds the extension, runs regression tests and packages installable artefacts. A successful CI run validates the automated checks; it does not prove a live update on every user's Windows machine. The release workflow reports success only after GitHub confirms release creation.
