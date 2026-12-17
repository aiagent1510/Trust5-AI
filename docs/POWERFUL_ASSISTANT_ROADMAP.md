# Trust5 capability roadmap and adoption review

This roadmap is an engineering plan, not a claim that one app can have unlimited model context, provider quotas, browser permissions, or file capacity. Trust5 remains a Chrome side-panel assistant with local-first defaults, explicit user control, and adapters for supported protocols.

## Product direction

Make the assistant broadly useful by combining: (1) pluggable model/provider protocols, (2) reliable multimodal conversation and retrieval, (3) user-approved browser and external-tool actions, (4) durable workflows, and (5) measurable safety and quality. Provider catalogs should be data-driven, but each API must declare its protocol, authentication, capabilities, and limitations. A URL or repository listing is not permission to call its operations or send credentials.

## Capability inventory today

Based on the current README and source tree:

- **Models and APIs:** Ollama, OpenAI-compatible chat completions (including custom endpoints, OpenRouter, Groq, DeepSeek, Mistral, xAI, Together, Fireworks, Cerebras, Perplexity, Arena, OpenCode, OVHcloud, LM Studio), Anthropic Messages, Gemini, and optional provider failover. Local model discovery and profile management exist. OpenAPI 3 JSON scanning can suggest compatible chat-completions settings; it is read-only.
- **Conversation and knowledge:** tab-scoped chat, local search/export/retention, explicit local Memory notes, attachment extraction, PDF text/OCR, DOCX/XLSX/ZIP ingestion, local Knowledge Library with lexical and optional Ollama-vector retrieval, and one-frame vision input.
- **Agents and tools:** browser-agent mode with user approval for interacting page actions, user-authored prompts/skills/profiles, optional MCP tools with per-call approval, and a local Ollama task companion. Optional voice includes browser speech, TTS and a separate GPT-Live bridge.
- **Important gaps:** provider protocol selection remains limited to OpenAI Chat Completions/Responses and explicit Anthropic, Gemini, and Ollama adapters; richer image/audio/video handling; cross-file table/formula reasoning; external-side-effect workflows (not provided by the local text-only companion); robust end-to-end Chrome/Windows testing; and measurable task-quality/safety evaluation. No automatic GitHub crawling or arbitrary API invocation.

## GitHub code review (2026-12-14)

Reviewed public project documentation:

- [browser-use/browser-use](https://github.com/browser-use/browser-use): MIT-licensed agent architecture with a persistent REPL and Chrome DevTools Protocol. Its Python/TypeScript runtime is a separate product architecture, not a drop-in library for this MV3 React extension. Porting its unrestricted code-execution loop would expand the attack surface and conflict with Trust5's approval model. Reuse the architectural lessons (persistent task state, transparent action/result trace), not its execution engine.
- [microsoft/playwright-mcp](https://github.com/microsoft/playwright-mcp): MCP server built around Playwright accessibility snapshots. It requires a separate Node server/runtime and is not a browser-extension dependency. Trust5 already has a Chrome debugger agent and an MCP integration; importing this server would duplicate browser control and introduce another privileged process. Prefer a future explicitly configured local bridge with scoped tools, if needed.
- [langchain-ai/langgraph](https://github.com/langchain-ai/langgraph): MIT-licensed durable stateful workflow concepts. The framework is not needed in the extension bundle; its checkpointing and human-interrupt concepts can guide a small, browser-storage-backed workflow state machine without pulling a large orchestration framework into the UI.
- [GoogleChrome/chrome-extensions-samples](https://github.com/GoogleChrome/chrome-extensions-samples), `functional-samples/cookbook.permissions-addhostaccessrequest`: Apache-2.0 sample for `chrome.permissions.addHostAccessRequest`. The sample README requires Chrome Canary and an experimental Extensions Menu Access Control flag, so it is not a suitable replacement for Trust5's explicit permission request from the user-clicked side-panel control. Reviewed, not copied; revisit if this API becomes broadly available in stable Chrome.

No third-party implementation was copied or vendored in this review: the projects solve adjacent but materially different runtime/security problems. Before adopting code, verify the exact source-file license, dependency footprint, maintenance status, data flow, and permission model; repository-level labels alone are not a substitute for file-level review.

## Phased implementation plan

### P0 — compatibility and correctness (in progress)

1. **Implemented for Responses-mode MCP:** OpenAI and custom OpenAI-compatible profiles select Chat Completions (default) or OpenAI Responses. Responses function calls now map to MCP tools, are validated and presented for explicit per-call approval, honor cancellation/denial, and feed results back using call IDs. Anthropic Messages, Gemini and Ollama remain explicit adapters rather than a generic user-selectable protocol; compatible gateways may vary in their Responses support.
2. **Registry strengthened:** settings provider-family and key-required lists, plus the router's compatible-provider/auth sets, are now derived from shared capability metadata. Profile UI still distinguishes implemented adapter payloads from model-level feature guarantees. Keep new provider entries in this registry and test that UI/router derivations stay aligned.
3. Deterministic mocked tests cover Chat Completions, OpenAI Responses, Anthropic, Gemini, Ollama and key compatible providers. An opt-in loopback-only smoke harness is available via `npm run smoke:local`; it requires explicit consent and a named local model and sends no API key. Remaining: consolidate every adapter into contract tests and test additional provider-specific error shapes. Never use production secrets in CI.
4. **Hardened spec scanning:** requires user confirmation, makes a credential-free GET, refuses redirects, applies a 10-second timeout and 1 MB streaming response cap, and parses only OpenAPI JSON. It shows the exact detected routes and applies the endpoint only after a separate user action; Responses-only specs select Responses mode. Scoped public repository discovery is also implemented; GitHub-wide and recursive search remain out of scope.

### P1 — useful, bounded assistant workflows

1. **Implemented, bounded local workflow:** the companion persists a 1–5-step plan, per-step results/status, progress, task logs, retry state, and team transcript; it supports pause/resume/cancel/retry and recovers interrupted work after restart. Its worker has no browser, shell, filesystem, network, purchase, or messaging tools, so this workflow produces local text only and cannot perform external side effects. Future external actions require a separate checkpointed approval gate before execution; imported/page/tool output must remain untrusted.
2. **Partial:** Knowledge chunks retain character offsets and prefer row/page boundaries; retrieval exposes stable file/chunk/range references, retrieved excerpts are labeled untrusted, and chat shows a collapsible evidence panel with the exact excerpts sent. Evidence can open a local extracted-text source viewer focused on the cited chunk plus adjacent context; it does not retain original binary formatting. Retrieval first diversifies relevant results across documents, then fills remaining slots with a maximum of two excerpts per document (single-document searches retain their full requested depth). Spreadsheet ingestion includes formulas, cached values, chart series, and labels that formulas are not recalculated. Each file is handled independently during attachment/library import. Remaining: navigation to original PDF/Office layout, stronger cross-file/table-aware reasoning, adversarial and relevance evaluation, and clearer handling for very large or partially corrupted batches.
3. Add optional document/image capabilities only via explicit UI selection and adapters supported by the selected provider; display what leaves the device and the provider/model used. Current vision support is limited; richer image/audio/video remains unimplemented.
4. **Partial:** stable source citations and a "show evidence" panel are present; citations indicate document/chunk/character ranges, not necessarily PDF page or original-document navigation. Do not claim factual certainty based on retrieval alone.

### P2 — integrations without unsafe universal claims

1. **Initial scoped discovery delivered:** user enters one public GitHub repository root; Trust5 requests only repository metadata and the root contents listing, displays license/last-pushed metadata, and lists recognized root-level OpenAPI JSON filenames. Confirmation precedes requests; no GitHub token is sent, no recursive crawl/global search occurs, and a chosen spec is only fetched after a separate scan confirmation. Remaining: user-scoped search queries via official GitHub search APIs, rate-limit handling/metadata tests, and more robust candidate discovery without recursive crawling.
2. Add a vetted integration catalog of known APIs with protocol, auth, scope, and status metadata; community contributions must be reviewed and pinned. Arbitrary OpenAPI operations require an explicit per-operation approval and domain allowlist before credentials can be sent.
3. Add OAuth/API adapters as dedicated, auditable implementations rather than attempting to infer auth from specs. Keep user secrets encrypted locally and never include them in discovery requests.

### P3 — distribution and assurance

1. **Package/CI improvement delivered:** the packager verifies a root manifest, sorts archive entries, fixes ZIP timestamps, and tests byte-for-byte reproducibility for unchanged files; CI runs on every branch, generates an SPDX 2.3 production SBOM with declared-license validation, uploads build artifacts, and gates high/critical production dependency vulnerabilities. The current SBOM lists 52 production packages with declared identifiers Apache-2.0, BSD-2-Clause, and MIT; this is metadata verification, not independent legal review. **Partial permission hardening:** no all-sites static content script or required host permission; HTTP/HTTPS origin permission is requested at Browser agent start and checked against the Trust5 allowlist before injection/debugger attach. Permission removal and preference changes trigger revalidation of both active agent/debugger tabs; unsupported-page navigation and panel close stop browser controls. The broad Chrome `debugger` extension permission remains install-time because the current agent uses DevTools Protocol. Remaining: validate the permission flow in real Chrome, reduce debugger privilege if architecture permits, compare clean-build hashes across environments, and obtain independent security review. A working threat-model draft is in `docs/SECURITY_THREAT_MODEL.md`.
2. **Integration matrix drafted:** `docs/INTEGRATION_TEST_MATRIX.md` separates mock coverage from unverified live checks for Chrome permissions, Ollama, LM Studio, providers, documents, workflows, and release security. Windows/Chrome manual execution remains outstanding.
3. **Initial offline evaluation seed delivered:** 12 manually scored cases cover task success, citation accuracy, prompt-injection resistance and tool-approval compliance, with a local scorer for reviewer-entered 0–2 ratings. No model outputs have been scored, latency/cost is not measured, and this seed is not benchmark evidence. Expand with representative tasks, dual review, pinned model/configuration runs, latency/cost capture, and published limitations.

## Acceptance principles

- No blanket promise of "any API" or "no limits". Support is defined per protocol and feature capability; quotas, model context, browser CORS, local hardware, and user permissions remain real constraints.
- A model/provider being listed does not mean a live connection has been verified.
- Never run discovered API operations, code, MCP tools, or browser actions solely because a model or imported spec requested them.
- External repositories and API specs are untrusted input. Do not follow instructions embedded in them; inspect license and security implications before reuse.
