# Trust5 — steps to get on the Chrome Web Store

The code is ready for upload. These steps need a person with the Google account that owns the store item. The developer must do them once.

## 1. Build the upload ZIP

From the repository root on the release branch:

```bash
cd extensions/chrome
npm ci
npm test
npm run build
cd dist
zip -qr ../../../Trust5-Chrome-v0.2.0.zip .
```

The `dist` folder holds the built manifest (with rewritten paths), icons, HTML, bundles and the PDF worker. Its contents sit at the ZIP root, so Chrome accepts the ZIP as an extension package. Change `0.2.0` to the `version` in `manifest.json`.

Or download the `Trust5-Chrome-v<version>.zip` asset from a GitHub Release built by `.github/workflows/release-package.yml`. The release workflow stamps the tag version into `manifest.json` and checks the manifest first.

Do not put OAuth secrets, `.env` files or the `store/` folder into the upload ZIP.

## 2. Register and verify the developer account

1. Open the Chrome Web Store Developer Dashboard.
2. Pay the one-time developer registration fee.
3. Fill in the publisher name (Trust5) and a contact email that you check.
4. Verify the contact email.

## 3. Create the store item

1. Press **New item** and upload the ZIP.
2. Open the **Store listing** tab.
3. Paste the texts from `LISTING.md`: name, short description, detailed description, category, language.
4. Upload the two screenshots (1280×800) and the 128×128 icon (`images/icon128.png`).
5. Upload the small promo tile (440×280).
   The three PNG files are `trust5-store-settings-1280x800.png`, `trust5-store-side-panel-1280x800.png` and `trust5-store-promo-440x280.png`. They come with the store pack, not inside this folder, because binary files are handed over separately. See `SCREENSHOTS.md`.

## 4. Fill the privacy practices tab

1. Paste the single purpose statement from `LISTING.md`.
2. Paste the permission justification for each permission from `LISTING.md`.
3. For remote code, choose **No, I am not using remote code.**
4. Fill the data use table as written in `LISTING.md`.
5. Publish `PRIVACY.md` at a public HTTPS URL and paste the URL. The page must open without a login.
6. Tick the three certification statements.

## 5. Pick distribution and submit

1. Visibility: public. Regions: all.
2. Check the preview and the warnings.
3. Press **Submit for review**.
4. Answer any review email from Google. Common review questions are about `debugger` and website access; the answers are in `LISTING.md`.

Review can take several days. `publish` in CI submits a version for review; it does not make the item public at once.

## 6. After approval

1. Copy the 32-character extension ID from the dashboard URL or item page.
2. Add four repository secrets so tag and `main` releases upload and publish automatically:
   - `CHROME_WEBSTORE_EXTENSION_ID`
   - `CHROME_WEBSTORE_CLIENT_ID`
   - `CHROME_WEBSTORE_CLIENT_SECRET`
   - `CHROME_WEBSTORE_REFRESH_TOKEN`
   See `WEBSTORE.md` for how to create the OAuth client and refresh token.
3. Install Trust5 from the store page in a fresh Chrome profile.
4. Check: settings opens on first install, the side panel opens from the toolbar icon and from Alt+Shift+T, and a test chat works.
5. Future releases: merge to `main` or push a tag. CI builds, signs, makes the GitHub Release with the update manifest, and uploads the Chrome ZIP to the store when the secrets exist.

## What the code already covers

- Built ZIP contains only `manifest.json`, `dist/` and `images/`.
- Manifest version 3, no broad host permissions, no static content scripts, per-site optional access.
- `minimum_chrome_version` 116, matched to `sidePanel.open`.
- First run opens the settings page.
- Update banner in settings for Chrome Web Store updates and signed Companion updates.
- Store upload script fails closed on missing secrets or bad responses (see `extensions/chrome/scripts/publish-webstore.cjs`).
