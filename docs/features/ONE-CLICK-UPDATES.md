# Trust5 update architecture

## Chrome extension

Trust5 uses Chrome's native extension update lifecycle. The extension never overwrites its own installed files. When Chrome downloads an update from the configured distribution channel, the service worker receives `runtime.onUpdateAvailable` and shows an in-app update banner. The user can choose **Update & restart**; Trust5 calls `chrome.runtime.reload()`, allowing Chrome to activate the already-downloaded extension version.

The current development package version is **0.1.1**. The extension's manifest version must increase for each Chrome Web Store release; Chrome rejects uploads that reuse or lower the previously published version.

The **Check now** action calls `chrome.runtime.requestUpdateCheck()`. Chrome may throttle checks and manages updates according to the extension's installation source. This does not install an arbitrary ZIP or bypass Chrome Web Store or enterprise extension policies.

For production one-click extension updates, publish each new package through the same managed Chrome distribution channel used to install Trust5 (Chrome Web Store is recommended). Chrome downloads and stages the update before Trust5 offers its in-app restart action.

## Windows Companion

The Companion is a separate Windows process and cannot be replaced by reloading the Chrome extension. It needs a separately installed, signed updater/bootstrapper that can stop the scheduled task, verify a signed release manifest and package, stage the new version, atomically switch versions, restart the task and roll back on failed health checks. The current portable Node.js Companion does not yet have that bootstrapper, so the extension banner must not claim that it updates the Companion.

## Release requirements

- Keep `extensions/chrome/manifest.json` version monotonic and valid under Chrome's version format.
- Build and test the extension and Companion on CI.
- Publish the extension through the configured Chrome distribution channel.
- Publish Companion packages and signed manifests separately once its Windows updater is implemented.
- Preserve user data in `%USERPROFILE%\\.trust5-companion`; never replace or delete the data directory during an update.

## Optional automatic Chrome Web Store publishing

The main-branch build now packages the extension ZIP and can upload/publish it through Chrome Web Store API v2. To enable it, add these GitHub Actions repository secrets after the first extension listing has been created in the Chrome Web Store Developer Dashboard:

- `TRUST5_CWS_PUBLISHER_ID`
- `TRUST5_CWS_EXTENSION_ID`
- `TRUST5_CWS_CLIENT_ID`
- `TRUST5_CWS_CLIENT_SECRET`
- `TRUST5_CWS_REFRESH_TOKEN`

The workflow refreshes the OAuth access token, uploads the ZIP, waits for upload processing and submits the release for the normal Chrome Web Store review process. It does not bypass Google's review. Until all five secrets are configured, publishing is skipped and the normal CI artifacts are still produced. The first listing and store metadata/privacy declarations must be completed manually in the dashboard. Increment the manifest version for every release.

The workflow uses Chrome Web Store API v2, not the retired v1.1 endpoints. See the [official API publishing guide](https://developer.chrome.com/docs/webstore/using-api) and [API migration guide](https://developer.chrome.com/docs/webstore/api/migration).
