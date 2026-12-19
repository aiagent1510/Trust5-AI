# Trust5 branch reconciliation — December 2026

## Consolidation strategy

The integration branch is based on the current `main` line, not an older feature branch. Existing branches are preserved. The goal is to bring in the strongest independent implementations without replacing newer working Trust5 services with older snapshots or losing the current updater, Companion, chat, vault, project and network-scanning work.

## Selected implementations

| Source branch | Selected work | Integration decision |
|---|---|---|
| `arena/7c0ab763-trust5-ai` | OpenAI Responses API request/stream parsing and tool-call handling | Ported as an optional per-profile protocol. OpenAI defaults to Responses; compatible endpoints default to Chat Completions. |
| `trust5/agent-platform-next` | Platform workspace, project/memory context, MCP and agent-platform foundations | Kept the newer current-main implementation already present; no wholesale rollback. |
| `trust5/complete-platform-gaps` | Desktop action and voice-provider foundations | Preserved the current integrated implementation and added real OpenAI/ElevenLabs playback routing. |
| `trust5/product-quality-next` | Cancellable OpenAI/ElevenLabs TTS playback, chunking and browser fallback | Integrated into the voice manager; added real playback testing and explicit provider-origin permission. |
| `feature/trust5-visual-refresh` | Dark charcoal/orange visual direction | Retained the current Trust5 dark/orange design rather than importing an older unrelated light theme. |
| `trust5/zai-free-api-platform` | Public free-LLM directory, provider metadata and task-fit ranking | Added live directory refresh, task ranking, no-key endpoint checks and explicit profile import. No public-repository secret harvesting. |
| `trust5/security-diagnostics-next` | Configurable agent step limits and richer Windows inventory | Added 1–500 browser-agent step control, physical storage health, NVIDIA telemetry and seven-day Windows event health. |
| `trust5/updates-companion-scan` | Physical disk and battery inventory | Reviewed; selected the richer compatible inventory implementation from `trust5/security-diagnostics-next` instead of its older duplicate. |
| `feat/lm-studio-provider` | LM Studio local/network model provider | Integrated into model profiles and provider capability routing. |
| `feat/ovhcloud-kepler-provider` | OVHcloud Kepler AI Endpoints | Integrated as an OpenAI-compatible provider with optional authentication. |
| `feat/network-model-hosts` | Local/network Ollama endpoint handling | Integrated host classification and safe endpoint normalisation. |
| `feature/local-ai-discovery-key-finder` | Local credential discovery | Adapted into a user-selected-folder scanner: masked review, explicit import, encrypted Trust5 API-key storage, no upload or automatic testing. |

## Branches reviewed but not used as a replacement base

- `trust5/next-level-memory-and-runtime-truth`, `trust5/project-history-context-v2`, `trust5/swarm-resilience` and `trust5/task-checkpoint-recovery`: their relevant work is already represented by the current mainline implementation; replacing current files would regress newer work.
- `trust5/companion-auto-start-worker` and `zai/always-on-companion`: no superior implementation was found for the current Companion startup/update architecture.
- `freebuff/trust5-v0.10.0`, `integration/v099-platform` and `integration/v099-portable-vault`: older/different snapshots; individual useful ideas were preferred over a wholesale merge.
- `fix/restore-arena-chat-interface` and the older Arena UI snapshot: the current ChatBox already contains the broader integrated Trust5 workflow, so it was preserved rather than replaced by a smaller older component.
- The signed-update branch was not substituted for the current Companion release/update system. Mixing updater formats would risk breaking the existing bootstrap and data-preservation path.

## Safety and compatibility decisions

- Network discovery remains limited to explicitly selected private address ranges and explicitly authorised machines.
- Provider directory checks are unauthenticated; stored API keys are never sent to community-directory endpoints.
- Local key discovery reads only files the user explicitly selects. It does not scrape GitHub for exposed credentials.
- Remote voice providers require explicit Chrome host permission and the user's own provider key.
- OpenAI Responses API tool arguments are size-bounded, parsed as JSON objects and passed through the existing tool safety/approval path.
- Windows inventory uses fixed read-only PowerShell/CIM queries; it does not run repair actions.
- Existing branches and user data locations are not deleted or moved by this reconciliation.

## Merge gate

The consolidated branch is `integration/best-of-all-branches-2026-12`. Merge into `main` only after the latest Windows Companion tests and extension build both pass. A green CI run is not a substitute for a live installation test on the user's Windows machine.
