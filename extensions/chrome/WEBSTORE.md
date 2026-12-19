# Trust5 Chrome Web Store distribution

Chrome Web Store distribution is the supported path for silent Chrome extension updates. The Windows Companion updater still updates the Companion and the unpacked extension folder separately.

## One-time Chrome Web Store setup

1. Register a Chrome Web Store developer account.
2. Upload the first Trust5 `Trust5-Chrome-vX.Y.Z.zip` package manually in the Chrome Web Store Developer Dashboard. Set the listing, privacy policy, screenshots and permission justifications. The ready texts are in `store/LISTING.md`, the policy is `store/PRIVACY.md`, and the step-by-step order is `store/SUBMIT-CHECKLIST.md`.
3. Copy the 32-character extension ID from the dashboard.
4. In Google Cloud Console, enable the **Chrome Web Store API** and create OAuth client credentials.
5. Create a refresh token for the Chrome Web Store scope (`https://www.googleapis.com/auth/chromewebstore`). Keep the client secret and refresh token private.

Add these repository Actions secrets:

| Secret | Value |
| --- | --- |
| `CHROME_WEBSTORE_EXTENSION_ID` | The 32-letter extension ID (letters `a` to `p`) |
| `CHROME_WEBSTORE_CLIENT_ID` | OAuth client ID |
| `CHROME_WEBSTORE_CLIENT_SECRET` | OAuth client secret |
| `CHROME_WEBSTORE_REFRESH_TOKEN` | OAuth refresh token |

## Release workflow

On a tag such as `v1.2.0`, `.github/workflows/release-package.yml`:

1. Builds the extension.
2. Creates `Trust5-Chrome-vX.Y.Z.zip` with `manifest.json`, `dist/` and `images/` at the ZIP root.
3. Runs `extensions/chrome/scripts/publish-webstore.cjs` with `--publish`.
4. Attaches the ZIP to the GitHub Release.

The store step logs in with the refresh token, uploads the ZIP as a media upload, then calls the publish endpoint. If any Web Store secret is missing, the step prints a warning and skips the upload. When the secrets are present, an upload or publish error fails the release job before the GitHub Release is published.

## Manual command

```bash
CHROME_WEBSTORE_EXTENSION_ID=... \
CHROME_WEBSTORE_CLIENT_ID=... \
CHROME_WEBSTORE_CLIENT_SECRET=... \
CHROME_WEBSTORE_REFRESH_TOKEN=... \
node extensions/chrome/scripts/publish-webstore.cjs Trust5-Chrome-v1.2.0.zip --publish
```

The script never prints the client secret or refresh token. It uses only the Chrome Web Store API endpoints and fails closed on missing configuration, invalid ZIPs, OAuth errors, upload failures and publish failures.

## Permissions to explain in the store listing

- `storage`: saves settings, chats and the local work queue in the browser profile.
- `sidePanel`: shows the Trust5 chat panel.
- `activeTab` and optional `http://*/*`, `https://*/*`: the browser agent asks for access to one website at a time. The extension has no website access until the user grants it. The page controller is injected only after that grant.
- `scripting`: injects the page controller and reads the current page when the user chooses **Add current webpage**.
- `debugger`: required for the browser agent to read pages and act through Chrome DevTools Protocol. It is a broad permission and is always shown in Chrome. Users who do not want browser control can leave the browser agent off.
- `tabs`: finds the active tab and keeps each conversation tied to its tab.
- `alarms`: runs the periodic update check and reminder checks.
- `downloads`: saves a verified update package to Downloads when the user updates an unpacked install.

## First run and shortcuts

- On a fresh install, Trust5 opens its settings page so the user can add a model. Updates never open settings.
- The toolbar icon opens the side panel. The keyboard shortcut Alt+Shift+T opens it too, through the manifest `_execute_action` command.
- `minimum_chrome_version` is 116, because `chrome.sidePanel.open` needs Chrome 116.

## Important notes

- Chrome Web Store review can take time. `publish` submits the version for review; it does not guarantee immediate availability.
- Chrome manages store extension updates. The Windows Companion updater cannot silently update a store-installed extension folder; use store releases for the extension and Companion releases for the Windows service.
- The first store upload must be manual. Later tag releases use the automated upload.
- Do not put OAuth secrets in the extension, a source file or a ZIP.
