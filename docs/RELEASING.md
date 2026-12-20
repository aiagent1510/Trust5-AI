# Trust5 release process

## Automatic GitHub releases

A push to `main` runs the release workflow after the versioned changes are merged. The workflow runs the Chrome and Companion test suites, parses the Windows PowerShell scripts, builds the extension, packages both components, generates SHA-256 checksums and a machine-readable `trust5-update-manifest.json`, then creates the matching GitHub Release. If that version is already released, it does not create a duplicate. The `contents: write` permission is limited to this workflow; it uses the repository's `GITHUB_TOKEN` and needs no personal token.

Before merging a release change, increment `extensions/chrome/manifest.json` to a new Chrome-compatible numeric version. When the Companion code changes, increment `tools/trust5-companion/package.json` as well. The release workflow will publish a GitHub release only after CI succeeds. A normal main-branch push that does not bump the extension version produces a build/test run but no new version notification. Beta GitHub Releases may be selected in Trust5, but the current Chrome manifest versioning/release workflow does not yet publish beta builds of the extension.

## Chrome Web Store distribution

The workflow builds a Chrome extension ZIP for the GitHub release; it does not upload to the Chrome Web Store. Store publishing requires the extension listing ID and approved API credentials to be configured as repository secrets, and the listing must be approved by Google. Until that integration is configured, Chrome Web Store clients receive updates only when a version is published to the Store. Trust5 cannot replace an installed extension's files itself. The in-app **Update extension & restart** action is shown only after Chrome reports that a Store-managed update has downloaded.

## Windows Companion

The release ZIP includes `update-release.ps1`. The script downloads the official Companion asset, checks its GitHub release metadata size and SHA-256, validates archive paths, stages a new copy, checks package identity/version, stops the scheduled task, swaps code, restarts, health-checks, and attempts rollback on failure. Existing app data is not included in the ZIP and is not replaced by this file swap. Current UI cannot execute PowerShell from the browser; run the script in the installed Companion folder to update the Companion. It retains the previous installation folder for manual recovery.

## Security and validation limits

GitHub's release API supplies the asset SHA-256 digest used by the extension and Companion verification code; the workflow also attaches `SHA256SUMS.txt` and a component manifest. The current workflow does **not** cryptographically sign the manifest, publish the extension to the Web Store, implement database migrations, or prove rollback on a real Windows installation. Do not describe those capabilities as completed. Validate the first release and Companion upgrade on a Windows test machine before calling this production-ready.
