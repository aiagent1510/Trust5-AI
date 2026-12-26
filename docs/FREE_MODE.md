# Free way to run Trust5

Last updated: 20 December 2026. Version 0.19.0.

Trust5 now has a **Free mode** section in Settings (rail: Setup → Free mode).
It gives four ways to run the agent without a paid plan. Everything stays in
the user's browser or computer.

## 1. Start with no key (Pollinations)

A keyless OpenAI-compatible community gateway already in Trust5's catalogue.
The **Add Pollinations** button adds it as a provider. Pick a model from the
provider card and chat. No signup and no card.

## 2. Bundled Free-LLM Router (included helper)

`tools/free-llm-router/` is a vendored copy of the MIT-licensed Free-LLM Router
from `nejib1/Free-LLM` (commit `0354f1d`, original path `router/`). It is
unchanged and keeps its own `LICENSE` and `NOTICE.md`.

Run it from the repository root:

```
npm run free-router
```

It prints a router key and serves `http://localhost:4000/v1`. In Trust5:
Settings → Free mode → **Add Free-LLM Router**, then paste that router key in
the provider card. The router stacks all your free provider keys behind one
endpoint and switches provider when one is slow, down or out of quota. Its
own dashboard at `http://localhost:4000` manages the upstream free keys.

## 3. Optional FreeLLMAPI helper

FreeLLMAPI (`tashfeenahmed/freellmapi`, MIT, commit `54e5e4e`) is another
local free router with failover, key budgets and encrypted keys. Trust5 does
not bundle it (it is a TypeScript server with its own dependencies). The Free
mode section has a link to its releases page and an **Add FreeLLMAPI** button
that points a provider at `http://localhost:3001/v1`. Paste its unified key.

From FreeLLMAPI's public `scoring.ts` idea (reliability first, speed second,
cooldown guardrail after rate limits) Trust5 built its own small policy in
`src/common/free-router-policy.js`. No FreeLLMAPI source code was copied.

## 4. Extra free providers from the Free-LLM catalogue

`src/common/free-llm-sources.js` is generated from Free-LLM's
`data/providers.json` (MIT, commit `0354f1d`) by
`tools/build-free-llm-catalog.mjs`. It includes 74 OpenAI-compatible free
providers after skipping those with no usable chat model and those already in
Trust5's catalogue by base URL. It stores only public catalogue facts: name,
base URL, docs link, limits, model ids and a short note. No keys are included.

The Free mode list is searchable and every row has an **Add** button that
creates a normal Trust5 provider with the default free model filled in.
Supported providers are also searchable in the main provider catalogue.

Regenerate after a new Free-LLM snapshot:

```
node tools/build-free-llm-catalog.mjs <path-to-providers.json> <commit>
```

## Adaptive fallback in Trust5 itself

Trust5's existing free-pool fallback (`src/common/free-pool.js`) now records
provider health (`src/common/free-router-policy.js`):

- success clears any cooldown and raises the provider's score;
- quota/rate-limit errors put the provider in a growing cooldown (1 to 15
  minutes);
- alternate providers are tried healthiest first, with cooling-down providers
  at the back.

This works with any configured providers, including the three routes above.

## Crush (charmbracelet/crush) — licence review

Crush is a Go terminal coding agent. Its licence is **FSL-1.1-MIT** (Functional
Source License, not plain MIT). It restricts competing commercial use until
the two-year conversion to MIT. Trust5 is a commercial-capable agent platform,
so **no Crush code was copied**. Ideas recorded for later independent work:
provider auto-discovery, config schema, session history and secret redaction.

## What is not verified

- The Free mode UI was not clicked through in a browser here (no Chromium
  installed); its data, policy and fallback logic have unit tests.
- No live calls were made to the free providers or the local routers (no
  provider keys in this environment).
- Free-tier limits change often. The snapshot is from 19 December 2026; check
  each provider's terms before relying on it.
- FreeLLMAPI is kept as an optional external helper only. The Electron app is
  not ported; reasons and user steps are in `docs/FREELLMAPI_DECISION.md`
  (v0.22.0).
