# Trust5 Assistant Product Roadmap

Trust5 is intended to be a full personal AI assistant for Chrome and Windows, not only a chat panel. The product should preserve the proven OpenSidekick browser-agent experience while adding the convenience of a modern assistant and the persistent, user-controlled work of a Dot-style agent.

## Product experience

### 1. Conversation composer and Plus menu
- [x] Quick-access Plus menu for existing attachments, screen sharing, Knowledge Library, memory, voice and work queue.
- [x] Add the active webpage's readable text and URL to the current prompt after an explicit user click.
- [ ] Images and screenshots as first-class attachments, with model capability checks and previews.
- [ ] PDF, office documents, text, code, archives and multiple attachments with visible upload progress.
- [ ] Drag-and-drop, paste images, remove/replace attachments and per-file context controls.
- [ ] Dictation, live voice, push-to-talk and hands-free interruption controls.

### 2. Models and modes
- [ ] One model picker grouped by provider, with search, favourites, recent models and connection status.
- [ ] Show tested capabilities: text, vision, tool use, long context, streaming and live voice. Do not infer capability from model names alone.
- [ ] Chat, Search, Research, Browser Agent, Build and Work modes, each connected to real tools and clear permission boundaries.
- [ ] Per-conversation model and mode selection, without silently changing existing chats.
- [ ] Model fallback only with clear notice and user-configurable rules.

### 3. ChatGPT-style conversation experience
- [ ] New chat, searchable history, rename, archive, delete, pin and export.
- [ ] Projects with instructions, files, conversations and project-specific memory.
- [ ] Message actions: copy, edit and resend, regenerate, stop, continue, branch, read aloud and give feedback.
- [ ] Markdown, code highlighting, tables, citations, generated files and progress updates.
- [ ] Custom instructions and reusable assistant presets.
- [ ] Search conversations and search within the current conversation.

### 4. Browser and research tools
- [ ] Web search with source links and dates, page reading and multi-page research.
- [ ] DOM-first page understanding with numbered references, with screenshot vision as a fallback.
- [ ] Browser actions: navigate, click, type, select, scroll, tab management and downloads.
- [ ] Clear per-site permissions, confirmation before consequential actions and a visible activity log.
- [ ] User-controlled current-tab context and screen sharing; stop must immediately end capture.

### 5. Dot-style persistent agent
- [ ] Named tasks with goal, schedule, recurrence, priority, deadline and allowed tools.
- [ ] Windows Companion executes approved tasks even when Chrome is closed.
- [ ] Durable queue, restart recovery, retries, checkpoints, pause/resume and cancellation.
- [ ] Scheduled and event-triggered checks, proactive summaries and notifications.
- [ ] Task history showing what was done, what changed, sources and errors.
- [ ] Approval gates for sending messages, purchases, account changes, publishing, deleting or other consequential actions.
- [ ] Global Stop All control and per-task stop controls.

### 6. Build and development agent
- [ ] Create and manage projects, inspect repositories, plan changes and delegate bounded tasks to coding agents.
- [ ] GitHub branch/PR workflow, tests, build logs, review and downloadable artifacts.
- [ ] Project memory and handover notes so work can resume after restarts.
- [ ] No direct changes to protected branches and no merge without explicit approval.
- [ ] Controlled self-update with signed/reviewable releases, rollback and user approval.

### 7. Memory, knowledge and connected services
- [ ] User-visible memory with view, edit, disable and delete controls.
- [ ] Separate personal memory from project memory and indexed Knowledge Library sources.
- [ ] Source-aware retrieval with citations back to files and webpages.
- [ ] Optional connectors for email, calendar, cloud files, task systems and developer tools.
- [ ] Explicit connection, scope and revocation controls for every integration.

### 8. Privacy, reliability and accessibility
- [ ] Local-first settings and clear disclosure of what is sent to each provider.
- [ ] Never store API keys in prompts, logs or unencrypted project files.
- [ ] Permission prompts, sensitive-site restrictions and audit history.
- [ ] Keyboard navigation, screen-reader labels, high contrast and responsive layout.
- [ ] Automated unit/regression tests, extension build, package validation and real Chrome smoke tests.

## Delivery order

1. Preserve and verify the original browser-agent foundation and its license notices.
2. Complete the assistant shell: Plus menu, attachments, model picker, mode picker, chat history and message actions.
3. Make browser search, page reading and browser actions reliable across supported providers.
4. Connect the Windows Companion to durable execution, recovery, scheduling and notifications.
5. Add project spaces, memory, Knowledge Library and connected services.
6. Complete natural live voice, screen vision and build-agent delegation.
7. Harden privacy, permissions, testing, packaging, updates and rollback.

## Current implementation notes

The Plus menu and user-triggered current-page context are being implemented incrementally. Existing model selection, screen-sharing controls, local memory, Knowledge Library, voice and the work queue are present in the current codebase, but that does not mean the full end-to-end product capabilities above are complete. In particular, image attachments, web research, persistent background execution and proactive scheduling still need implementation and testing.


## Implemented development milestones (18 December 2026)

- [x] Companion queue with restart recovery, retry limits, pause/resume/cancel and Stop All.
- [x] Swarm task mode with concurrent read-only research/planning/review specialists and manager synthesis. The manager can use workspace read, staged edit proposals, fixed project checks and the active desktop session. Roles can be assigned different OpenAI-compatible models/endpoints through Companion environment variables.
- [x] Local project memory notes with explicit user save/delete controls; active project instructions, files and memory are shared with queued swarm agents.
- [x] Scoped Windows workspace browsing and text previews for configured folders; allowlisted application launching.
- [x] User-triggered npm test/build/audit checks with fixed command mapping, timeouts and secret-redacted output.
- [x] Chrome extension + Companion + optional Live Voice server installable ZIP artifact workflow.
- [ ] Broader desktop automation (UI Automation tree, drag/drop, multi-monitor and app-specific controls) beyond the shipped bounded keyboard/mouse/screenshot session.
- [x] Single-file editing through staged diffs, backups and explicit apply/rollback approval.
- [x] Visible, time-limited Windows desktop session with screenshot, keyboard/mouse actions and Stop/Stop All; browser agent can call the desktop tool only while active.
- [ ] Persistent project chat histories, shared task checkpoints and remote multi-device sync.
- [ ] Maintenance agent that generates multi-file patches, creates Git branches/PRs, runs verification loops and supports build-level rollback. It must not self-deploy or alter permissions/security policy without approval.
- [ ] Local Whisper/Piper voice provider adapters and unified voice-to-tool handoff.

### Implemented development-branch milestone: bounded GitHub self-improvement

- [x] Manually dispatch a GitHub Actions builder with a user-written task and configured model API.
- [x] Generate allowlisted source patches, run extension tests/build and Companion tests without passing the model credential into test scripts, and permit one repair attempt.
- [x] Publish only passing work to a new feature branch and open a PR for review; never merge or deploy automatically.
- [x] Package the validated Chrome extension as a downloadable workflow artifact.
- [ ] Invoke the coding workflow directly from the extension's Build chat, provide unattended issue/schedule intake, and support complete build-level rollback. The current GitHub workflow is manual and bounded, not a continuously running agent.
