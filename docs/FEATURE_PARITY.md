# Trust5 Feature Parity Matrix

Survey date: 16 December 2026. This document maps what ChatGPT's Add menu and a
full assistant (Z.ai-class) offer onto Trust5's current state, so every gap has
an owner and a route rather than being discovered by surprise.

Statuses:

- **Shipped** — already in `main` before this change.
- **This PR** — added by the ChatGPT-parity Add menu work (`feat/add-menu-parity`).
- **Roadmap** — not yet built; the planned route is noted.

## 1. ChatGPT "＋ Add" menu items

| ChatGPT item | What ChatGPT does | Trust5 status | Trust5 route |
| --- | --- | --- | --- |
| Files and folders | Attach files or a whole folder as context | Files **Shipped** (text, code, data, PDF, DOCX, XLSX, ZIP). Folders **This PR** (`Attach folder`, up to 20 readable files, junk folders filtered) | — |
| Work in a project | Named project with instructions, files, folder sources; applied to chats | **This PR** — Projects panel: create project, instructions, attach files into project, one active project injected into every request | Project-scoped chat threads and folder sources: roadmap |
| Goal | Persistent goal attached to the session | **This PR** — Set a goal; goal chip in composer; directive prepended to every request until cleared | — |
| Plan mode | Model plans before acting, waits for approval | **This PR** — Plan mode in the working-mode selector plus Add menu; plan-first directive with verification steps | Agent-mode plan gating: roadmap |
| Sketch | Draw and attach a quick sketch | **This PR** — Sketch pad with colours, clear, and attach (single still image to vision-capable models) | — |
| Plugins / connectors (Agent Relay, Lovable, TinyFish, Canva…) | Install plugins that bundle skills and MCP servers | **This PR** — Tools & connectors panel: register MCP servers, JSON-RPC `tools/list` check, tool counts and status | Plugin marketplace / OAuth flows: roadmap |
| Add custom MCP server | Enterprise MCP endpoints with auth | **This PR** — registry + probe over streamable HTTP (JSON and SSE replies) | Authenticated MCP tool calls run through the provider tool runtime: roadmap (runtime itself **Shipped** via PR #7) |

## 2. ChatGPT general assistant surface

| Capability | Trust5 status | Route |
| --- | --- | --- |
| Web / deep research | Roadmap | Tool definition through provider tool-calling runtime; search provider keys in Settings |
| Image generation | Roadmap | Provider-native image endpoints (OpenAI images, OpenAI-compatible) |
| Image understanding (vision) | Shipped (screen share, model picker Vision badges) | Sketch and folder images reuse the same image payload path (**This PR**) |
| Voice: speech-to-text | Shipped (voice input) | — |
| Voice: two-way live conversation | Shipped (GPT-Live sessions) | — |
| Memory / personalisation | Shipped (local Memory) | — |
| Library (chat + file history) | Shipped (chat history, Knowledge Library) | — |
| Scheduled / background tasks | Persistent queue + Windows Companion worker | Executes while Windows, Companion and the configured model endpoint are available; not a guaranteed 24/7 service |
| Model picker with capability badges | Shipped (searchable picker, favourites, tested Text/Tools/Vision badges) | — |
| Code review / agent mode | Shipped (Browser agent with DOM page understanding, action approvals) | — |

## 3. Z.ai-class assistant toolset

| Capability | Trust5 status | Route |
| --- | --- | --- |
| MCP tool use | **This PR** (registry + checks); execution Roadmap | Provider tool runtime executes checked tools with a tool-calling model |
| Web search | Roadmap | Tool definition + provider keys |
| Web page reading | Shipped for the active tab (`Add current webpage`) | Arbitrary URL fetch tool: roadmap |
| Document creation (DOCX/PDF/PPTX/XLSX) | Roadmap | Model output + browser download; long-form generation via providers |
| Charts / diagrams | Roadmap | SVG/mermaid rendering in chat markdown |
| Code execution sandbox | Roadmap | Companion execution with confirmation cards |
| Image search / editing | Roadmap | Provider image endpoints |
| ASR / TTS | Shipped (voice input; speech synthesis in live voice) | — |
| Scheduled jobs | Shipped (work queue scheduling) | — |
| Skills (reusable instruction packs) | Partial: project instructions + memory | Skill library on disk: roadmap |
| GitHub integration | Partial: manually dispatched Actions builder; not yet invoked from extension Build mode | Trust5 Self-Improvement Builder workflow |

## 4. Priority order for the remaining gaps

1. Authenticated MCP tool calls through the provider tool runtime (unlocks
   web search, reading and external systems in one step).
2. Web search tool + citation format.
3. Image generation endpoints.
4. Project-scoped chat threads and folder sources.
5. Charts and document export.


## 5. New Trust5 development branch capabilities

| Capability | Status | Current scope |
| --- | --- | --- |
| Specialist swarm | **This PR** | Three concurrent read-only specialist passes plus manager synthesis; the manager can inspect workspace files, stage edits, run fixed checks and use desktop actions during an active session. Role-specific OpenAI-compatible models/endpoints are configurable. |
| Shared project memory | **This PR** | User-approved local notes are stored per project and included with active project instructions/files in chat and swarm context. |
| Windows computer access | **This PR** | Explicit workspace-root browsing, safe text-file preview, staged edits with preview/backup/rollback, named app launcher, and visible 10-minute desktop session with screenshot, keyboard and mouse input. The AI browser agent, live voice session and tool-enabled queued task worker can use it only while the session is active. |
| Project maintenance | **This PR** | Queue and browser agents can read existing workspace files, stage edit proposals, ask before applying, restore backups and run fixed npm test/build/audit checks. The optional GitHub builder proposes bounded multi-file patches, runs checks without the model key, and permits one repair attempt. |
| Installable ZIP bundle | **This PR** | CI packages the Chrome extension, Windows Companion, optional Live Voice server and Windows installation guide. |
| Autonomous code repair and rollback | **Partial: This PR** | A manually dispatched Actions workflow may generate a patch, test it, retry once and open a PR on a new branch; it never merges or deploys. Complete build-level rollback and direct Build-mode/GitHub chat integration remain roadmap. Single-file staged edit and rollback are available in the Companion. |
| Full Windows desktop automation | **Partial** | A visible 10-minute session supports desktop screenshots, allowlisted keys, typing and pointer movement/clicks; Stop and Stop All end the session. Broader UI Automation, drag/drop, multi-monitor and app-specific automation remain roadmap. |

| Live voice | **This PR** | Optional WebRTC speech-to-speech session with configurable model/voice/instructions and a more natural conversational system prompt. Local Whisper/Piper provider adapters remain roadmap. |

## 6. GitHub self-improvement workflow

| Capability | Status | Current scope |
| --- | --- | --- |
| Model-generated repository changes | **This PR** | An explicitly dispatched GitHub Actions job reads bounded source context and emits an allowlisted diff; model credentials are configured as Actions secrets/variables. |
| Automated tests and repair | **This PR** | Extension tests/build and Companion tests run in a separate job without the model key or repository write permission. One replacement patch may be requested after a failed check; a second failure stops the workflow. |
| Branch and pull-request creation | **This PR** | A passing patch is pushed to a new `trust5/agent-*` branch and opened as a pull request against the selected branch. Main is never directly changed by the builder; merging and deployment remain human actions. |
| Builder self-update / arbitrary actions | **Not allowed** | Its own code, GitHub workflows, extension permissions, package manifests, security code and agent policy are outside the patch allowlist. It cannot execute arbitrary shell commands or deploy releases. |
| Continuous GitHub-hosted operation | **Not provided** | The coding workflow is manually dispatched. GitHub Actions runs are finite; the Windows Companion worker also stops when its host or model endpoint is unavailable. |


## v0.9.9 ZIP integration — 18 December 2026

| Imported capability | Status | Implementation |
| --- | --- | --- |
| Curated Free API Directory | **This branch** | Ported 50+ public API discovery entries into `extensions/chrome/src/services/ai/freeApiDirectory.cjs`, with term-AND search, category filtering, keyless-first ordering and formatted tool output. |
| Scout directory tool | **This branch** | Added `directory_search` to Scout's model tool schema and tool dispatcher. Scout can search the directory, then use web search to verify current official quotas, endpoint and terms. |
| Scout directory browser | **This branch** | Added a searchable directory panel under the existing Scout UI, preserving the React product shell and current Scout provider catalogue. |
| Legacy v0.9.9 Scout transcript | Roadmap | The old chrome.storage.local transcript and import/export schema have not been migrated into the React history store. |
| Legacy v0.9.9 browser key vault | Roadmap / separate | The old extension-local vault has not been copied. Existing provider credentials and the Companion portable profile backup remain separate stores. |
| Legacy v0.9.9 complete UI | Not imported wholesale | The integration retains the current React application shell; this branch does not replace it with the old vanilla side-panel UI. |

Free API Directory entries are discovery hints, not verified live entitlements. Scout is instructed to verify official documentation and not invent free quotas or claim keyless access without current evidence. The directory explicitly excludes leaked credentials and does not harvest keys.
