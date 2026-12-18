# Trust5 v0.9.9 integration audit

Date: 18 December 2026  
Source ZIP: user-uploaded `Trust5-v0.9.9.zip` (103 archive entries; archive integrity check passed).  
GitHub baseline: `aiagent1510/Trust5-AI` `main` at `3e729e89c4bb8cf7be65acbf6ea083c15cd5b858`.

## v0.9.9 source inventory

The ZIP is a Manifest V3, vanilla JavaScript extension. Its main areas are:

- `src/sidepanel`: side-panel chat, model picker, navigation rail, history, approval mode and browser-agent composer.
- `src/options`: provider setup, Scout, Free Key Centre, vault, behavior, site permissions, chat history, scheduled tasks, workflows and MCP settings.
- `src/background`: service worker, browser-agent loop, browser tools, provider calls, sessions, memory, CDP, permission and plan handling, web search and image generation.
- `src/common`: 100+ provider catalogue, 50+ Free API Directory, Scout protocol, free-provider pool, presets, backup, usage and content helpers.
- `agent`: standalone network scanner and guarded Trust5 Engineer CLI.
- `tests`: 131 Node regression tests.

The uploaded archive reports version 0.9.9 in its README and manifest; its npm package metadata says 0.9.7. The integration branch must use the manifest version as the extension release identity and should reconcile package metadata during a later full merge.

## Existing GitHub capabilities inspected

The current GitHub repository is a separate React/webpack extension. It already contains a provider router and live model discovery, model capability ranking, projects, local memory, Knowledge Library, live voice client/server, Windows Companion queue, staged workspace edits, desktop-session controls, profile backup and an opt-in GitHub builder. Its own feature parity matrix marks several features as partial or roadmap; it must not be described as a complete desktop OS agent.

## Implemented on this integration branch

- Added the v0.9.9 curated Free API Directory (50+ services) as a CommonJS module in the React extension.
- Added AND-term search, category filtering, result bounds, keyless-first ordering and formatted tool output.
- Added Scout's `directory_search` tool and instructions to verify entries against current official documentation.
- Added a searchable Free API Directory view under the existing Scout panel.
- Added regression tests for directory shape, uniqueness, keyless ranking, category filters, formatted output and Scout tool parsing.

## Remaining integration work

- Port the legacy Scout chat transcript and import/export migration without breaking React chat history.
- Reconcile the v0.9.9 local key vault with the existing provider manager and encrypted portable profile backup; never copy secrets in plaintext.
- Preserve useful legacy provider metadata and free-pool fallback semantics while keeping the React live provider discovery authoritative.
- Continue visual and user-journey parity review against the v0.9.9 settings and side panel.
- Port the network scanner and guarded Engineer CLI only where they add functionality not already supplied by the current Companion and builder.
- Continue testing full upgrade, migration, backup/restore and Windows packaging before merging to `main`.

## Test baseline

The uploaded v0.9.9 ZIP was extracted and its existing suite executed locally: 131/131 passed before changes. The integration branch CI must run the full extension tests, webpack build, dependency audit, Companion tests and Windows Companion workflow before merge. A passing unit suite does not establish complete visual or real-provider verification.
