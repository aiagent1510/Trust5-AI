# Crush-inspired ideas (independent implementation)

Date: 20 December 2026. Status: **implemented in v0.22.0** (modules, tests and
root extension wiring). Browser click-through was not done here.

## Source and licence boundary

- Reviewed project: `charmbracelet/crush` (https://github.com/charmbracelet/crush).
- Licence: FSL-1.1-MIT (Functional Source License, not plain MIT); commit
  reviewed: `6b6bdf8`.
- Decision D9 in `docs/INTEGRATION_DECISIONS.md`: **no code reused**. The
  licence restricts competing commercial use, which conflicts with Trust5's
  planned paid cloud tier.
- What is reused here: general product ideas only (auto-detecting local
  providers, searching and folding old sessions, hiding secrets). No Crush
  source code, prompts, comments, strings, tests, screenshots or assets are
  copied. The ideas are written in Trust5's own style.
- `THIRD_PARTY_NOTICES.md` already records the Crush review. No new
  attribution entry is needed while no code is copied.

## Idea 1 — Provider auto-discovery

What it is: find model servers the user is already running (Ollama, LM Studio,
llama.cpp, vLLM or any local OpenAI-compatible server) and offer them as
providers without the user typing a full base URL.

Module: `src/common/provider-discovery.js` — **present and tested**
(`tests/provider-discovery.test.js`, 7 tests).

- `discoverFromUrl(url)` finds Ollama, LM Studio, llama.cpp, vLLM, OpenRouter,
  OpenAI, Anthropic, Groq, Together, Mistral and other known shapes, and returns
  a probe plan plus whether a key is needed.
- `mergeDiscovered(existingProviders, found)` adds new providers only; it never
  overwrites a user provider and dedupes by base URL.
- Wired in: background `probeProviders` message (uses `modelListRequest` with a
  short timeout); Settings → Providers has **Find** for a typed URL and
  **Check local servers** for `KNOWN_LOCAL_ENDPOINTS`. Nothing is added until
  the user clicks **Add provider**.
- Existing helpers that stay: `src/common/presets.js` (loopback folding for
  `ollama`, `lmstudio`, `openjarvis`), `src/common/provider-health.js` (manual
  health check with key redaction).

Security rules kept:

- Probes go only to the URL the user typed or to known loopback endpoints.
- No API keys are sent during discovery; discovery requests are unauthenticated.
- Discovered providers start with an empty key. The user adds a key by hand.

Not verified: finding real local servers from Settings in a browser.

## Idea 2 — Session history search and folding

What it is: find an older chat by text, and fold older chats into a short
summary so they can be reused without resending everything.

Module: `src/common/session-search.js` — **present and tested**
(`tests/session-search.test.js`, 6 tests).

- `searchSessions(items, bodies, query)` matches every query word in the title
  and body (case-insensitive), ranks title hits first, then newest, and returns
  a short snippet and match count. Bounded to 20 results.
- `foldSession(body)` makes a bounded summary string (default at most 1200
  chars).
- `groupSessionsByDate(items, now)` groups chats as Today, Yesterday, Previous
  7 days and Older.
- Wired in: background `searchSessions` and `foldSession` messages; side panel
  history drawer has a search box with highlighted snippets, date group
  headers and a **Summary** button that puts the bounded summary into the
  composer. Search runs only over chats already saved locally.
- Existing history rules stay unchanged (`src/background/sessions.js`): saves
  only user and assistant text, strips images and tool traffic, never saves a
  chat that touched a banking/payment/crypto site, and respects the history
  toggle. Folding never deletes a chat; the normal delete action is still the
  only way to remove one.

Not verified: search and Summary in a real browser.

## Idea 3 — Secret redaction

What it is: keep API keys and similar secrets out of places that show or store
agent output (activity entries, logs, stored tool summaries, error text).

Module: `src/common/secret-redaction.js` — **present and tested**
(`tests/secret-redaction.test.js`, 8 tests).

- `redactSecrets(text)` masks known key shapes (OpenAI, Anthropic, Google,
  GitHub, Stripe, AWS, Slack, Hugging Face), `Bearer`/`Basic` auth heads, JWTs,
  PEM private key blocks, URL credentials, `key=value` secret pairs and
  Luhn-valid card-like numbers. Masks keep only 2–4 edge characters (cards keep
  the last 4 digits).
- `findSecrets(text)` lists match kinds only, never values.
  `looksSecretField(input)` and `SECRET_FIELD_SELECTORS` guard password and
  secret form fields.
- Wired in: `src/background/service-worker.js` `emit` output, error text and
  tool summaries in `src/background/agent.js`, and workflow steps in
  `src/common/workflow-edit.js` (secret-field steps are blocked).
- Existing helpers that stay: `src/common/redact.js` (`redactStep` for old
  recorded workflows) and provider-health key redaction.
- It does not change the user's own prompt or stored provider keys, and the
  live page text sent to the model is not altered.

Not verified: redaction output in a real browser session.

## Verification checklist

- [x] `src/common/provider-discovery.js`, `src/common/session-search.js`,
      `src/common/secret-redaction.js` exist with unit tests and pass
      `npm test`.
- [x] Options adds discovered providers only after a user action; the manual
      Health check still works.
- [x] Sidepanel history has search and fold controls and no chat is deleted
      without the normal delete action.
- [x] Tool-result, error and log paths pass through redaction; the existing
      provider-health redaction test still passes.
- [x] No FSL/Crush code, text or assets: modules were written independently in
      `src/common/`; no Crush files or strings were copied.
- [ ] Real browser click-through of the new controls (no Chromium here).
