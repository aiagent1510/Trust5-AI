# Trust5 0.38.0

## What changed

- **AI/ML API is now a built-in starting provider.** Trust5 adds a provider for
  `https://api.aimlapi.com/v1` when an AI/ML API key is in the local key file.
  It uses the OpenAI-compatible protocol.
- **Starting models.** The AI/ML API card starts with
  `alibaba/qwen3.7-max` (default) and
  `aimlapi/muse-glimmer-1.5-30b-uncensored`. The full model list is pulled from
  `GET https://api.aimlapi.com/v1/models` on first start and saved. Duplicate
  ids are removed.
- **Keys come from `.env`.** `AIMLAPI_API_KEY` is saved in the local `.env`
  file, which is git-ignored. `npm run sync-keys` copies it into the local,
  git-ignored `src/common/builtin-key.json` that the unpacked extension reads.
  No key is in tracked source or in the release ZIP and installer.
- **Scan for keys by asking the AI.** The built-in provider can call the
  `scan_api_keys` tool. Ask "Scan my PC for API keys" and the agent runs the
  PC and network scan through the Trust5 helper, tests the keys, and fills the
  Key Vault and provider cards.

## Notes

- The AI/ML API key lists models with no error. Chat calls need account funds:
  paid models need enough balance, and the free Muse Glimmer model needs at
  least $1 balance. The server error message is shown as it is.
- The local Free-LLM Router provider is still added when there is no AI/ML API
  key, and stays available as a second starting provider.

## Checks

- `node --test tests/builtin-ai.test.js` — passes.
- `npm test` — passes.
