# Trust5 0.37.0

## What changed

- **Built-in AI on first run.** Trust5 adds a default provider that points at the
  local Free-LLM Router: `http://127.0.0.1:4000/v1`, model `auto`. It is set as
  the active provider when no other provider is active.
- **Local router key file.** The router key is read from
  `src/common/builtin-key.json`. That file is git-ignored and left out of the
  release ZIP and installer. It is not in tracked source.
- **Clear message when the router is stopped.** A model call that cannot reach
  the local router says how to start it (`npm run free-router`).
- **Scan from the panel with one click.** The empty chat screen has a
  "Scan this PC & network for API keys" button, and a suggestion to ask for it.
- **Scan by asking the agent.** New agent tool `scan_api_keys` runs the same
  PC and network scan (through the Trust5 helper), tests keys, and puts working
  keys in the Key Vault and provider cards.

## Notes

- The built-in provider needs the Free-LLM Router running on the same computer.
  It must also have at least one free provider key added in the router
  dashboard. Otherwise model calls fail with the clear message above.
- A whole-laptop and network scan needs the Trust5 helper. The extension alone
  can only scan folders the user picks.

## Checks

- `node --test tests/builtin-ai.test.js` — passes.
- `npm test` — passes.
