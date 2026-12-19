# Store images

These three PNG files go in the Chrome Web Store dashboard:

| File | Size | What it shows |
| --- | --- | --- |
| `trust5-store-settings-1280x800.png` | 1280×800 | Full screenshot of the built Trust5 settings page (`options.html`) with the default local model card. |
| `trust5-store-side-panel-1280x800.png` | 1280×800 | Real screenshot of the built Trust5 side panel page (`sidebar.html`), placed on a Trust5 background with a caption. |
| `trust5-store-promo-440x280.png` | 440×280 | Small promo tile: Trust5 logo and one line of text. |

The export icon is `extensions/chrome/images/icon128.png` (128×128).

The PNG files are handed over outside the git branch because this workflow commits text files only. Keep the names above so the listing and checklist stay correct.

## How the screenshots were made

1. Build the extension: `cd extensions/chrome && npm ci && npm run build`.
2. Load `extensions/chrome/dist` as an unpacked extension in Chromium with Playwright (persistent context, `--load-extension`).
3. Open `chrome-extension://<id>/options.html` at 1280×800 and take the screenshot after the settings load. This is screenshot 1.
4. Open `chrome-extension://<id>/sidebar.html` at 420×800 and take the screenshot. This is the side panel image.
5. Place the side panel image on a 1280×800 light green background with the caption "Trust5 side panel — chat with your own model". This is screenshot 2.
6. Make the 440×280 tile with the Trust5 logo SVG from `images/trustfive-logo.svg` and the line "Private AI in your Chrome side panel".

Do not add people, awards, ratings, fake chat replies or extra logos. Repeat these steps after a visible UI change so the listing matches the new version.
