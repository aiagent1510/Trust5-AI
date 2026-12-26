# Free-LLM Router — third-party notice

This folder is a vendored copy of the Free-LLM Router from:

- Project: Free-LLM (https://github.com/nejib1/Free-LLM)
- Author: Free-LLM contributors (https://free-llm.com)
- Source commit: `0354f1d` (20 December 2026)
- Original path: `router/`
- Licence: MIT (see `LICENSE` in this folder)
- Copyright: Copyright (c) 2026 Free-LLM

Changes made by Trust5:
- Copied `router/` to `tools/free-llm-router/` unchanged.
- Added this notice file.
- Rebranded the dashboard for Trust5: page title and logo name changed to
  "Trust5 LM Router", Trust5 icon and green colours, links point to
  trustfive.co.uk. Added `public/trust5-icon.png` and a `GET /trust5-icon.png`
  route in `src/server.js`.
- Removed upstream GitHub links, the star prompt and the version update
  banner from the dashboard. Removed the matching English strings from the
  `public/i18n/` translation files. Changed a few dashboard strings that
  named free-llm.com. The remaining translations are unchanged.
- Changed the startup banner and the MCP server title and wording to
  "Trust5 LM Router".
- The routing engine, API, CLI commands, config paths and provider logic are
  unchanged. The original MIT licence and copyright notice stay in `LICENSE`.

Start it from the repository root with `npm run free-router`. It runs a local
router on `http://localhost:4000` and stores its own config under
`~/.free-llm`. Trust5 sends requests to it only after the user adds the
`Free-LLM Router (local helper)` provider in Settings → Free mode.

The Trust5 Free-LLM provider catalogue snapshot in
`src/common/free-llm-sources.js` is generated from Free-LLM's
`data/providers.json` (same commit, MIT) by
`tools/build-free-llm-catalog.mjs`.
