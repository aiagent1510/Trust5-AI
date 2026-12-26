# Decision record: FreeLLMAPI desktop app

Date: 20 December 2026. Status: **accepted — do not port; document as an
optional helper only.**

## Question

Should Trust5 port the FreeLLMAPI Electron desktop app into the repository, or
only document it as an optional local helper that users install separately?

## Facts checked

| Item | Value | Source |
| --- | --- | --- |
| Repo | https://github.com/tashfeenahmed/freellmapi | GitHub API |
| Licence | MIT, "Copyright (c) 2026 Tashfeen Ahmed" | raw `LICENSE` on `main`, repo API `spdx_id: MIT` |
| Current `main` | `54e5e4e82180cf1a172b1fea02ab7a3c77679935` | refs API (same short hash `54e5e4e` as prior review) |
| Last push | 11 December 2026 | repo API |
| Size / stack | TypeScript, repo size about 32 MB, Electron/desktop plus local server | repo API, prior review |
| Description | "10.1 billion tokens per month. 87 free LLM providers. 1,313 free model endpoints. All behind one /v1 endpoint, plus any custom OpenAI-compatible endpoint. Smart routing, automatic failover, encrypted keys. Personal experimentation only." | repo API description |
| What Trust5 already has | Bundled MIT Free-LLM Router at `tools/free-llm-router/` (105 tests), 74-provider catalogue merged into `src/common/free-llm-sources.js`, independent routing policy in `src/common/free-router-policy.js`, Free mode entry in Settings | `docs/INTEGRATION_DECISIONS.md` D7, D8; `docs/FREE_MODE.md` |

## Options

### A. Port the Electron app into Trust5 (rejected)

Would mean copying a second application (Electron main process, local HTTP
server, encrypted key store, 87-provider configuration, desktop packaging) into
a Chrome-extension repository.

Reasons to reject:

1. **Duplicate product, not a module.** Trust5 already runs a local router and
   provider pool. Two routing stacks would drift and confuse the user.
2. **Licence and positioning.** MIT permits reuse with attribution, but the
   project describes itself as "Personal experimentation only". Bundling it
   could be read as Trust5 shipping that service, especially with a planned
   paid tier. Linking to it as a separate tool the user runs keeps the licence
   boundary clear.
3. **Large maintenance surface.** Electron updates, server port and CORS
   handling, key encryption, bundling of 1,300 endpoint definitions and its own
   release cycle would become Trust5's work.
4. **Security surface.** It stores many provider keys and listens on a local
   port. Keep that process separate and user-controlled; Trust5 should not
   manage or auto-start it.
5. **No code is currently copied.** `THIRD_PARTY_NOTICES.md` and
   `docs/INTEGRATION_DECISIONS.md` D8 record idea-only use. Not porting keeps
   that clean.

### B. Document as an optional helper (chosen)

Keep the existing Free mode link to FreeLLMAPI as an optional local helper.
Trust5 does not bundle, install, start or silently call it.

What the user must do to use it:

1. Install and run FreeLLMAPI separately, following its own README and licence.
2. Keep it on loopback and use the local address and any key it shows in its
   own UI or README.
3. In Trust5 Settings → Free way to run Trust5, add the FreeLLMAPI helper (or
   add a custom OpenAI-compatible provider with that loopback address).
4. Trust5 stores only the address/token the user enters; it never ships
   FreeLLMAPI provider keys.

## Consequences

- No code changes are required beyond keeping the helper text accurate.
- If FreeLLMAPI later becomes a small reusable library with a clear licence and
  stable API, re-open this decision with a file-level licence and security
  review (`docs/MODULE_REUSE_REVIEW.md` method).
- Revisit only if the bundled Free-LLM Router cannot meet a concrete user
  need, and record the new decision here.
