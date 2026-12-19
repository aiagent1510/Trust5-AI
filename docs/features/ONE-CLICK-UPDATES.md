# Trust5 update architecture

## Chrome extension

Trust5 uses Chrome's native extension update lifecycle. The extension never overwrites its own installed files. When Chrome downloads an update from the configured distribution channel, the service worker receives `runtime.onUpdateAvailable` and shows an in-app update banner. The user can choose **Update & restart**; Trust5 calls `chrome.runtime.reload()`, allowing Chrome to activate the already-downloaded extension version.

The current development package version is **0.1.2**. The extension's manifest version must increase for each Chrome Web Store release; Chrome rejects uploads that reuse or lower the previously published version.

Trust5 checks for updates automatically when its side panel opens, whenever the panel becomes visible again, and every six hours while it remains open. The check is quiet when no update exists; the banner appears when Chrome reports an update or when a Companion update is ready. The manual **Check updates** action remains available.

Chrome may throttle checks and manages updates according to the extension's installation source. This does not install an arbitrary ZIP or bypass Chrome Web Store or enterprise extension policies. Unpacked extensions and manually installed ZIPs do not receive Chrome Web Store automatic updates.

For production one-click extension updates, publish each new package through the same managed Chrome distribution channel used to install Trust5 (Chrome Web Store is recommended). Chrome downloads and stages the update before Trust5 offers its in-app restart action.

## Windows Companion

The Companion has a separate Windows updater. Trust5 checks the paired Companion's release manifest and, when a newer version exists, offers the same **Update & restart** action. The Companion updater downloads the release archive, verifies its SHA-256 checksum, stages the new files, backs up the current installation, updates the existing scheduled task, restarts the service and checks its health. If the new service does not become healthy, the updater restores the previous files and startup action.

Existing Companion 1.0.0 installations require a one-time bootstrap to 1.0.1 because that older version does not contain the updater endpoints. Use `tools/trust5-companion/upgrade-companion.ps1` from the 1.0.1 bundle, following [the bootstrap instructions](COMPANION-SELF-UPDATES.md). Future Companion versions can be installed through Trust5.

## Release requirements

- Keep `extensions/chrome/manifest.json` version monotonic and valid under Chrome's version format.
- Build and test the extension and Companion on CI.
- Publish the extension through the configured Chrome distribution channel.
- Publish Companion packages and checksum manifests as GitHub Releases.
- Preserve user data in `%USERPROFILE%\\.trust5-companion`; never replace or delete the data directory during an update.

## Optional automatic Chrome Web Store publishing

The main-branch build packages the extension ZIP and can upload/publish it through Chrome Web Store API v2. To enable it, add these GitHub Actions repository secrets after the first extension listing has been created in the Chrome Web Store Developer Dashboard:

- `TRUST5_CWS_PUBLISHER_ID`
- `TRUST5_CWS_EXTENSION_ID`
- `TRUST5_CWS_CLIENT_ID`
- `TRUST5_CWS_CLIENT_SECRET`
- `TRUST5_CWS_REFRESH_TOKEN`

The workflow refreshes the OAuth access token, uploads the ZIP, waits for upload processing and submits a release for the normal Chrome Web Store review process. It does not bypass Google's review. Until all five secrets are configured, publishing is skipped and the normal CI artifacts are still produced. The first listing and store metadata/privacy declarations must be completed manually in the dashboard. Increment the manifest version for every release.

The workflow uses Chrome Web Store API v2, not the retired v1.1 endpoints. See the [official API publishing guide](https://developer.chrome.com/docs/webstore/using-api) and [API migration guide](https://developer.chrome.com/docs/webstore/api/migration).
