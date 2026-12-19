# Trust5 Agent Ecosystem

## Direction
Trust5 remains the owner-facing app, policy layer, identity, memory and coordinator. Specialist engines run behind replaceable adapters. Do not merge entire independent agent applications into the Chrome extension.

## Research snapshot (19 December 2026)

| Project | Useful capability | Trust5 integration direction | Licence boundary |
|---|---|---|---|
| [OpenBot](https://github.com/CopilotKit/OpenBot) | Persistent coworkers, separate computers, browser/shell/files, approval gates, routines and audit | Adopt product patterns; connect compatible agents through AG-UI | MIT application; separate Intelligence service has separate terms |
| [Hermes Agent](https://github.com/NousResearch/hermes-agent) | Skill learning, durable memory, session recall, delegation, browser/terminal and scheduled jobs | Optional local CLI/gateway specialist | MIT; do not reuse Nous OAuth client credentials |
| [Skyvern](https://github.com/Skyvern-AI/skyvern) | Vision-led browser automation, Playwright, workflows and structured extraction | Separate browser worker/API process | AGPL-3.0; legal review before bundling, modifying or distributing |
| [OpenHands](https://github.com/OpenHands/OpenHands) | Sandboxed software engineering and pluggable local/remote backends | Coding specialist in isolated worktrees/VMs | MIT core; check subcomponents |
| [Open Interpreter](https://github.com/OpenInterpreter/openinterpreter) | Local code and computer operations with approvals | Optional computer/terminal worker | Apache-2.0 project; check subprojects |
| [OpenJarvis](https://github.com/open-jarvis/OpenJarvis) | Local-first agent primitives, hardware-aware inference, persistent memory, scheduled agents, trace learning and efficiency/quality evaluations | Optional separate Python service; connect its OpenAI-compatible server through Trust5's existing custom OpenAI-compatible model profile | Apache-2.0; requires Python 3.11–3.13 in its current pyproject and has a substantial optional-dependency footprint |
| [Browser Use Harness](https://github.com/browser-use/browser-harness) | Reuse a logged-in Chrome session for coding agents | Research a local browser bridge with visible takeover | MIT repository metadata; verify release/security posture |
| [AG-UI](https://github.com/ag-ui-protocol/ag-ui) | Typed streaming events between agent backends and user interface | Preferred agent-to-UI protocol | MIT |
| [OpenClaw](https://github.com/openclaw/openclaw) | Large community skill/plugin ecosystem and multi-channel agent integrations | Treat as an import source for reviewed skills, not as a trusted executable marketplace | MIT core; every imported skill still needs independent provenance and security review |
| [Personal Jarvis](https://github.com/Robee99/PersonalJarvis) | Desktop orchestration across coding CLIs, browser, apps, voice and background agents | Study its workspace/task UX; avoid bundling another desktop shell | Apache-2.0; inspect third-party dependencies |
| MCP / A2A | Tools/data connectivity and agent-to-agent delegation | Keep MCP for tools; evaluate A2A for remote specialists | Check each server/implementation independently |

## Adapter contract
The initial catalogue and connection validator live in tools/trust5-companion/src/agentAdapters.cjs. A production adapter must implement:
1. discover(): name, version, capabilities and health.
2. start()/stop(): lifecycle, process ownership and timeouts.
3. run(task, context): typed progress, results, artifacts and errors.
4. cancel(runId): reliable cancellation.
5. approve(requestId, decision): human approval for gated actions.
6. exportState()/importState(): portable project context without credentials.
7. health(): readiness, dependency and model-provider status.

Each run receives a Trust5 task ID, project ID, capability grants, deadline, budget, cancellation signal and audit context. No worker may widen its own grants.

## Security model
- Deny by default. Grant filesystem roots, browser origins, SSH hosts, MCP tools and process execution separately.
- Separate read, write, execute, network and external-side-effect capabilities.
- Confirm sends, publishing, purchases, deletion, credential changes, security changes and production deployments.
- Use disposable worktrees or VM/container sandboxes for coding agents; review diffs and tests before promotion.
- Treat pages, repositories, tool output and agent plans as untrusted data, never policy instructions.
- Keep keys in DPAPI vault; pass short-lived scoped credentials and never log values.
- Enforce CPU, memory, wall-clock, token and network budgets; provide global stop and per-worker cancel.
- Log intent, approval, execution, result and rollback without secrets.

## Next-level Trust5 features
1. Chief-of-Staff coordinator with researcher, browser operator, coder, Windows technician, network technician, security reviewer and QA specialists.
2. Persistent projects with goals, files, decisions, task history, artifacts and handover notes.
3. Skill workshop: propose a skill from successful work, sandbox-test it, version it, request approval, publish it.
4. Live computer view with user takeover, selected display/window, mouse/keyboard, clipboard and file transfer.
5. Model router benchmarked on latency, reliability, context, tool calling and cost.
6. Task queue with schedules, triggers, notifications, retries and resumable runs.
7. Audit timeline and approvals inbox.
8. Self-test and repair centre with diagnostics, proposals, approvals, regression tests and rollback.
9. Cross-device fleet view for this PC, laptop and explicitly paired SSH hosts.
10. Local-first privacy mode, exportable memory and per-project retention.

Do not claim an adapter is integrated until it connects to a running instance, executes a test task, streams progress, cancels and returns an artifact.
