# Integration research

Last updated: 23 December 2026. Branch: `freebuff/4e6bfea801a6d1ab5039fe26`.

## Method and honest scope

All 27 repositories from the mission list were checked again on 23 December
2026:

- `git ls-remote` recorded the default branch and head commit.
- The real `LICENSE`, `LICENSE.md`, `LICENSE.txt`, `COPYING` or licence files
  were fetched from GitHub raw content and read (not just the API label).
- Selected repositories were cloned to `/tmp` with `--depth 1 --filter=blob:none
  --no-checkout` to inspect their source tree and actual modules:
  agentmemory, MemOS, OpenClaw, nanobot, CowAgent, ZeroClaw, OpenCompany,
  Hermes Agent, OpenWorker, Nanobrowser, QZ Browser Agent, uiuing/browser-agent,
  hermes-browser-extension, leaf76/hermes-chrome, hermes-connector and
  Suparagent.
- The remaining large repositories were checked by licence and project layout
  only. Their test suites were not run here.
- No repository was rebranded as Trust5. MIT/Apache-2.0 allow code reuse with
  notices, but they do not grant the right to use another project's name, logo
  or trademarks. The mission also says Trust5 must keep its own identity and
  must not become a collection of disconnected applications.

Only one small set of code is reused in this pass: the MemOS RRF and recency
helpers. They are recorded in `THIRD_PARTY_NOTICES.md` and adapted in
`src/common/memory-fusion.js`.

## All 27 repositories checked

| # | Repository | Head checked | Licence found in file | Runtime / fit | Reuse decision |
| --- | --- | --- | --- | --- | --- |
| 1 | `openclaw/openclaw` | `2bbc171a5419` | MIT | Large TypeScript/Node gateway and desktop apps | Do not import whole app. Future candidate: pairing/native-messaging ideas. No code copied. |
| 2 | `NousResearch/hermes-agent` | `b15b1618534a` | MIT (GitHub API label was wrong) | Python agent | Ideas only for Trust5's JS extension. No code copied. |
| 3 | `HKUDS/nanobot` | `c6bbf0cd560a` | MIT | Python personal agent | Ideas only; Python runtime. No code copied. |
| 4 | `zhayujie/CowAgent` | `b11b588ef17a` | MIT | Python agent with memory/vector modules | Ideas only; Python runtime. No code copied. |
| 5 | `zeroclaw-labs/zeroclaw` | `f5e111e889bb` | Apache-2.0 + MIT (dual) | Rust assistant | Ideas only; Rust runtime. No code copied. |
| 6 | `Anil-matcha/suparagent` | `dbdc4d936705` | Apache-2.0 | Full-stack Python + JS/TS | Ideas only. No code copied. |
| 7 | `zeenie-ai/OpenCompany` | `e025647389eb` | MIT | Node CLI/server + Python gateway | Future candidate for workflow/team ideas; no module checked yet. No code copied. |
| 8 | `paperclipai/paperclip` | `8b360479c961` | MIT | TypeScript agent management | Ideas only; no source module reviewed. No code copied. |
| 9 | `bytedance/deer-flow` | `adce4bf83bef` | MIT | Python long-horizon harness | Ideas only; Python runtime. No code copied. |
| 10 | `All-Hands-AI/OpenHands` | `a8218f2c6bb5` | MIT | OpenHands coding agent | Ideas only; large separate runtime. No code copied. |
| 11 | `crewAIInc/crewAI` | `c9beff7a94e9` | MIT | Python crew framework | Ideas only; Python runtime. No code copied. |
| 12 | `microsoft/autogen` | `8390985108cb` | `LICENSE` CC-BY-4.0; `LICENSE-CODE` MIT | Python/.NET agent framework | Do not copy until each file's licence is checked. Ideas only. |
| 13 | `langchain-ai/langgraph` | `2d0dc8c66c5b` | MIT | Python/JS graph orchestration | Ideas only; separate runtime. No code copied. |
| 14 | `EverMind-AI/Raven` | `b81594c282b6` | Apache-2.0 | Full-stack agent project | Ideas only; not inspected at module level. No code copied. |
| 15 | `browser-use/browser-use` | `68dd14f0b520` | MIT | Python browser library | Ideas only; Python runtime. No code copied. |
| 16 | `nanobrowser/nanobrowser` | `09ffdf47e53b` | Apache-2.0 | TypeScript/React Chrome extension | Reuse allowed with notice; Trust5 already covers core loop. Future candidate for guard/compaction ideas. No code copied. |
| 17 | `n8n-io/n8n` | `471c2cda10d6` | Sustainable Use License 1.0 (not open source) | TypeScript workflow platform | Reject code reuse: internal/personal use only, no commercial redistribution. Ideas only. |
| 18 | `rohitg00/agentmemory` | `302d87150198` | Apache-2.0 | TypeScript/Node local memory | Future candidate. Source has memory supersession, hybrid search, reranking and graph modules. Not copied yet. |
| 19 | `MemTensor/MemOS` | `6c63b6eb8c03` | Apache-2.0 (local plugin `package.json` also says MIT) | Python + TypeScript memory system | **Code reused:** RRF and recency helpers adapted in `src/common/memory-fusion.js`. Rest is ideas only. |
| 20 | `EKKOLearnAI/ekko-studio` | `008238bbb859` | Business Source License 1.1 | Memory studio | Reject code reuse: BSL restricts production/commercial use before change date. Ideas only. |
| 21 | `andrewyng/openworker` | `388767af406c` | MIT | Python/Rust/TS agent harness | Approval-provenance and unattended-run ideas already reimplemented. No code copied. |
| 22 | `alibaba/qz-browser-agent` | `b5d613efd8c2` | Apache-2.0 | Browser-agent extension | Future candidate for browser-agent source review. No code copied. |
| 23 | `AliSharjeell/OpenBUA` | `7b420b5c19df` | No licence file found | Browser agent extension | Reject code reuse: all rights reserved. Ideas only. |
| 24 | `uiuing/browser-agent` | `a8517e2c5cd5` | MIT | TypeScript Chrome MV3 runtime | Strong future candidate: page verification, ARIA snapshot, guardrails. No code copied yet. |
| 25 | `abundantbeing/hermes-browser-extension` | `67dcc485cef7` | MIT | JS Chrome/Firefox MV3 + Python companion | Future candidate for connection/context patterns. No code copied. |
| 26 | `leaf76/hermes-chrome` | `6ba1906e5ba7` | MIT | JS extension + Python native host | Future candidate for native-host policy ideas. No code copied. |
| 27 | `CorsenAI/hermes-connector` | `9f3132a9ba8d` | MIT | JS Chrome MV3 + local companion | Future candidate for tab/session binding ideas. No code copied. |

Earlier-checked extra projects (not in the 27): `stablyai/orca` (MIT, ideas
only), `andrewyng/openworker` (MIT, ideas only), `nejib1/Free-LLM` (MIT,
router vendored earlier), `tashfeenahmed/freellmapi` (MIT, idea only),
`charmbracelet/crush` (FSL-1.1-MIT, code rejected).

## What is actually usable in Trust5 now

### Reused code

- **MemOS RRF + recency decay** — `apps/memos-local-openclaw/src/recall/rrf.ts`
  and `recency.ts` at commit `6c63b6eb8c0345c3075d00014899736b527d9073`.
  Adapted as plain ESM in `src/common/memory-fusion.js` and wired into
  `searchMemories()` in `src/common/memory.js`. Trust5 memory search now fuses
  the existing IDF lexical ranking with an exact-phrase/tag channel and
  applies a 14-day recency half-life with a 0.3 floor. Licence notice is in
  `THIRD_PARTY_NOTICES.md`; upstream licence text is in
  `licenses/MemOS-LICENSE.txt`; tests are in `tests/memory-fusion.test.js`.

### Best next code candidates (permissive licence, close to Trust5's JS stack)

1. **`uiuing/browser-agent` (MIT, `a8517e2c5cd5`)** — page snapshot, ARIA
   tree, post-action verification and batch skill extraction. TypeScript/WXT;
   needs a port to Trust5's plain MV3 modules. Strongest match for the browser
   agent gap.
2. **`rohitg00/agentmemory` (Apache-2.0, `302d87150198`)** — memory
   supersession chains, hybrid search/reranking and workspace scoping. Pure
   parts can inform a richer central memory service; the full package pulls
   large dependencies and should not be vendored whole.
3. **`CorsenAI/hermes-connector` or `abundantbeing/hermes-browser-extension`
   (MIT)** — exact tab/session attachment and local companion pairing patterns.
   Read specific modules before copying; avoid their brand assets.
4. **`nanobrowser/nanobrowser` (Apache-2.0)** — guard rules, context
   compaction and Allow/Ask/Block UX. Already reviewed in
   `docs/MODULE_REUSE_REVIEW.md`; ideas only so far.
5. **`openclaw/openclaw` (MIT)** — only focused files, such as native
   messaging/pairing docs. The gateway is a separate large Node runtime and is
   not a drop-in module.

### Not suitable as drop-in code

Python/Rust/Electron/separate-agent runtimes: nanobot, CowAgent, Hermes Agent,
ZeroClaw, Suparagent, deer-flow, OpenHands, crewAI, AutoGen, LangGraph, Raven,
browser-use, OpenCompany/server, MemOS/Python server, openworker core.
Their ideas can be reimplemented or ported one module at a time.

### Licence blockers

- `n8n-io/n8n`: Sustainable Use License 1.0 — no commercial redistribution.
- `EKKOLearnAI/ekko-studio`: Business Source License 1.1.
- `AliSharjeell/OpenBUA`: no licence file found.
- `microsoft/autogen`: docs under CC-BY-4.0; code only where `LICENSE-CODE`
  (MIT) applies.

## Trust5 comparison notes

Trust5 already has: a Manifest V3 Chrome extension side panel, a service
worker agent loop with 32 tools, site permission cards, plan approval, site
rules and allow/block lists, sensitive-site checks, routines with a run log
and retry, recorded workflows, memory tools, research sub-agents, an optional
local bridge/Companion and a local Node service with a SQLite memory table.

`service/store.mjs` already stores project and user memories in SQLite for the
local service. The extension still keeps its working memory in
`chrome.storage.local`. Connecting those two stores into one synced central
memory is a separate feature and is not done in this pass.
