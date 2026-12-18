# Trust5 — Freebuff edition (v0.10.0)

Standalone unpacked Chrome extension (Manifest V3). No build step.

## What is new in this edition

- New Trust5 mark: white shield, green check and gold dot on a green tile.
  Made by `tools/make-icons.mjs` (`npm run icons`).
- Command palette: press Ctrl+K (or Cmd+K) or click the rail search button.
  Type to filter, use arrow keys and Enter to run, Escape to close.
- Export chat as Markdown: from the palette, saves
  `trust5-chat-YYYY-MM-DD-HHMM.md`.

## Load it in Chrome

1. Open `chrome://extensions`.
2. Turn on Developer mode.
3. Click **Load unpacked** and pick this folder.

## Tests

- `npm test` runs the Node unit tests (including palette and chat export).
- `npm run test:browser` loads the unpacked extension in Chromium with
  Playwright, opens the palette with Ctrl+K and runs an export.
  Install once: `npm install` then `npx playwright install chromium`.

## Folder layout

- `manifest.json`, `icons/`, `src/` — the extension.
- `tests/` — unit tests and the browser test.
- `tools/make-icons.mjs` — icon generator (pure Node).
