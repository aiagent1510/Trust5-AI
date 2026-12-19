# Trust5 Windows Companion self-updates

The Companion exposes authenticated update endpoints:

- GET /v1/update/check checks the latest stable GitHub release and compares its semantic version with the installed package.
- POST /v1/update/apply downloads the Windows package and SHA-256 checksum, verifies the package before touching installed files, then launches a detached PowerShell updater.

The updater waits for the running Companion process to exit, stages and validates the package identity/version, backs up the current installation, replaces the application files, starts the existing Trust5 Windows Companion scheduled task, and checks the local health endpoint. If the new service does not become healthy, it restores the previous files and restarts the previous Companion.

## Publishing an update

1. Bump tools/trust5-companion/package.json to the next MAJOR.MINOR.PATCH version.
2. Commit and push the change to main.
3. Open GitHub Actions → Trust5 Windows Companion release → Run workflow on the main branch, and enter the matching version (for this bootstrap release: 1.0.1). The workflow creates the matching tag/release on main. Alternatively, push a matching tag such as v1.0.1.
4. The Windows release workflow runs Companion tests, verifies that the release version matches the package version, builds trust5-windows-companion.zip, generates SHA256SUMS.txt, and publishes both assets to a GitHub Release.

The updater accepts only stable semantic-version releases from this repository and exact asset paths for the two expected filenames. SHA-256 protects the downloaded package against corruption or mismatched assets; it is not a publisher signature. GitHub HTTPS and repository release permissions remain part of the trust boundary.

## Current limitations

- The updater currently targets Windows installations created by install-startup.ps1, which use the scheduled task name Trust5 Windows Companion and a Node.js runtime already installed on the PC.
- It does not replace Node.js, migrate user data, or alter environment variables and secrets.
- The extension needs to call these endpoints and present the combined update state in its UI; the Companion endpoints are the backend foundation.
- A first update release must be published with a version higher than the installed package.
