# Chrome Site Permissions Redesign

## Intended behaviour
Trust5 must not inject content scripts on every website by default. Use optional per-origin permissions. A user enters a website URL and explicitly grants access for that HTTP/HTTPS origin; after Chrome grants it, Trust5 injects the content bundle into already-open matching tabs and on future navigations to that origin. The permission remains visible and revocable in Chrome site-access controls.

## Rules
- No permanent <all_urls> host permission and no static content-script match for all websites.
- Request only the active tab's exact scheme and host. Chrome match patterns do not distinguish ports, so a grant can cover all ports for that host; explain this in UI.
- Never request browser-internal pages, extension pages, file URLs or credential-bearing URLs.
- Never request access as a consequence of an autonomous model decision. Permission must follow a clear user action.
- Inject only after permission is granted; the app-level allowlist is not a Chrome permission boundary.
- Keep debugger permission only while Trust5 relies on Chrome Debugger API; make computer-control access explicit in UI.
- When permission is revoked, stop new page actions and clear tab-specific state. Never silently re-request.
- Content injection must be idempotent per document and handle navigation to another origin.

## Current implementation status
The pure permission-pattern helper and tests are introduced in this branch. Manifest/service-worker/UI migration and browser end-to-end tests are the next integrated step. This document is a target contract, not a claim that broad permissions have already been removed.
