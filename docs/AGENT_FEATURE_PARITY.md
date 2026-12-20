# Agent feature-parity assessment

This assessment compares Trust5's current repository capabilities with publicly described Grok Bot and Meta Muse features. It is a product-planning document, not an assertion that Trust5 has parity. Implementations should be original, use supported public interfaces, and retain user-visible consent and least-privilege boundaries; do not copy proprietary code, prompts, branding, or private APIs.

## Current Trust5 foundations

| Capability | Present in this repository | Current boundary |
|---|---|---|
| Persistent background work | Companion task queue, worker, retry/recovery, focused and team modes | Runs on the user's configured Windows Companion; not a hosted always-on computer |
| Browser/computer work | Chrome browser agent with site access checks and action approval; Companion desktop control | Browser/site permissions are explicit; desktop control requires a time-limited user-started session |
| Workspace coding | Scoped workspace reads, staged edits, review/apply, rollback, bounded tests/build/audit | Roots must be configured; edits require review; no arbitrary shell or file creation/deletion |
| Reusable instructions | Saved skills, agents, workflows, reminders, and opt-in scheduled text-only routine tasks | Routine execution requires Chrome alarms and the paired Companion; prompts go to its configured AI endpoint and have no tools, browser, file, connector, or desktop access |
| Multi-agent behavior | Companion team mode with five independent read-only specialist passes, bounded fan-out, partial-failure recovery, and manager synthesis; user-defined assistant profiles | Not yet a user-managed roster of named bots with shared threads, isolated worktrees, handoffs, or PR/diff review |
| Connectors/tools | User-configured MCP servers, explicit per-call approval | No broad catalog of first-party OAuth connectors or event subscriptions |
| Voice | Browser/live voice and speech in/out | Not a synchronized cross-device agent client |
| Security and recovery | Pairing-token authentication, loopback-only Companion, health checking, profile-vault support, scoped data, backups and rollback | No independent policy/sentinel service with durable unified action audit across all surfaces |

## Publicly described competitor patterns to target

- **Grok Bot:** named job-oriented agents; persistent computer/browser/terminal; background work; routines; task teaching; multiple agents that collaborate; voice; third-party connectors and custom tools; review/approval rules and hand-back to the user. Public overview: <https://docs.x.ai/grok-bot/overview>.
- **Muse:** goal-to-plan execution; background tasks and progress; integrations; persistent computer; voice; reusable task skills; permission tiers and user review; activity history; private credential handling. Public product page: <https://ai.meta.com/muse/>. Public security explanation: <https://www.meta.com/help/superintelligence/1047255454427887/>.
- **Orca:** parallel agent orchestration, worker isolation/worktrees, bounded concurrency, and review/handoff flows. Public repository: <https://github.com/stablyai/orca>. Orca's MIT-licensed bounded-concurrency helper is adapted in the Companion with attribution in `tools/trust5-companion/THIRD_PARTY_NOTICES.md`; no other Orca code has been copied.

These descriptions are a feature inventory only. Trust5 should implement its own UX and architecture and must not present unsupported capabilities (for example, an isolated cloud VM, Sentinel-equivalent enforcement, secure credential proxy, payments, or cross-device sync) as already available.

## Gap backlog, in recommended order

1. **Agent roster and shared workspaces:** promote existing user agent profiles into named task agents with role-specific context, ownership, pause/resume, handoff records, and a shared conversation surface. Keep credentials and authorization scoped to the human account, not the persona.
2. **Auditable routines:** partially implemented for schedule triggers: users can choose review-first reminders (default) or opt into a text-only scheduled task with local run history and Companion status/result refresh. Still missing: event triggers, per-run cancellation from the routine history, richer retry controls, and a managed recovery policy. Never auto-send, purchase, publish, delete, or change accounts.
3. **Teach-a-task capture:** let users record a short, visible browser walkthrough, convert it into an editable draft workflow, redact secrets, and require user review/test before any reuse. Do not capture passwords, 2FA, payment fields, or CAPTCHA responses.
4. **Policy and audit plane:** record proposed, approved, denied, executed, and rolled-back actions with timestamps, actor, scope, and outcome. Enforce high-impact action approvals outside model prompting and make the log inspectable/exportable.
5. **Connector catalog:** implement maintained, least-privilege OAuth adapters and event subscriptions with per-action permission controls, token revocation, and explicit data-flow labels. MCP remains an advanced user-configured option.
6. **Goal planning and progress:** expose editable plans, task status, blockers, checkpoints, and user-directed forget/delete. Persist only user-visible, scoped context.
7. **Portable clients and durable execution:** add secure multi-device access only after a threat model, authenticated sync, encrypted storage, retention controls, and a remotely operated runtime exist. The current local Companion is not a cloud service.
8. **Generated spaces/tools and media:** consider user-reviewed mini-apps, document/image generation, and other capability extensions after sandboxing and permission/audit infrastructure are established.

## Release gates

For every increment: tests for authorization and data isolation; a clean Chrome production build; Companion tests; threat-model review for external actions; migration and rollback coverage; and real Windows lifecycle tests for updater/worker changes. A capability is not production-ready until its required external credentials, signed release artifacts, and platform tests are configured and verified.
