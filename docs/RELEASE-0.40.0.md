# Trust5 v0.40.0 — Local AI startup helper (Windows PC)

This release adds a local startup helper that turns on the AI backend for the
Chrome extension on a Windows PC. It is a maintenance release: the extension
UI and the Colab · Muse provider from v0.39.0 are unchanged.

## What the helper does

`tools/start-local-ai.mjs` starts the bundled Free-LLM Router and, when an
ngrok authtoken is configured, opens an ngrok HTTPS tunnel to the router.

- The router listens on `http://127.0.0.1:4000/v1` (OpenAI-compatible).
- The router API key comes from `.env` (`FREE_LLM_ROUTER_API_KEY`) or from
  `src/common/builtin-key.json`. The helper keeps that local key file in step
  with the running router, so the extension and the router always agree.
- If `NGROK_AUTHTOKEN` is in `.env`, the helper finds ngrok (or downloads the
  official agent into `tools/ngrok/` once) and opens a tunnel to port 4000.
  The public HTTPS URL is written to `.service-data/ngrok-url.txt`.
- Status lines go to `.service-data/local-ai.log`. Keys and tokens are never
  printed and never put on a command line.

## How it starts

- `Start-Trust5.cmd` starts the local AI stack hidden, then runs the normal
  scan launcher.
- `Run-Helper-Hidden.vbs` (the login startup shortcut) starts it hidden next
  to the Trust5 helper and Companion.
- `Trust5-Startup.cmd` runs it in quiet mode before the startup wrapper.

Manual start for diagnosis: `node tools/start-local-ai.mjs` (add `--no-tunnel`
to skip ngrok, `--quiet` to only write the log file).

## Files

- New: `tools/start-local-ai.mjs`, `.env.example`,
  `tests/start-local-ai.test.js`, this release note.
- Changed: `Start-Trust5.cmd`, `Run-Helper-Hidden.vbs`, `Trust5-Startup.cmd`,
  `platform/scripts/build-installer.mjs` (adds the router and helper to the
  installer payload), `.gitignore` (ignores `tools/ngrok/`), version files.

## Important limits

- The router needs at least one free provider API key. Add one in the router
  dashboard at `http://127.0.0.1:4000` (for example Google AI Studio or Groq).
  Without a provider key, the helper reports "AI model: not ready".
- `.env` and `src/common/builtin-key.json` are local secrets. They are not in
  the install payload or the extension ZIP.
- The ngrok tunnel makes the local router reachable from the internet. It still
  requires the router API key. Pass `--no-tunnel` or remove `NGROK_AUTHTOKEN`
  from `.env` to turn the tunnel off.
- The Windows launchers and installer payload changes were checked by static
  tests on Linux, not by running them on Windows.
