# Module-level reuse review

Date of review: 20 December 2026. Scope: three candidates named in
`docs/CHECKLIST.md`: Opensky, IO Software Browser Agent and Nanobrowser. No
code was copied. This review re-checked repository licence files and current
commit heads on GitHub, plus the file lists at those commits where the GitHub
contents API returned them.

Method:

- `https://api.github.com/repos/<owner>/<repo>` for SPDX licence and default branch.
- `https://api.github.com/repos/<owner>/<repo>/git/ref/heads/<branch>` for the current commit SHA.
- Raw `LICENSE` file from the default branch.
- GitHub contents API for a folder listing at the exact commit.
- File headers, vendored folders, fonts/icons and dependency licences were
  **not** checked file by file. That is still required before any copy.

Trust5 is MIT (root) with an Apache-2.0 React extension in `extensions/chrome/`
and a planned paid cloud tier. MIT and Apache-2.0 code can be reused with
attribution; Apache-2.0 also needs the licence text, any `NOTICE` file, and a
note on changed files.

## Summary

| Candidate | Repo | Licence (verified) | Current head (verified 20 Dec 2026) | Prior audit commit | Recommendation |
| --- | --- | --- | --- | --- | --- |
| Opensky | `https://github.com/saadkamal/opensky` | MIT, "Copyright (c) 2026 Saad Kamal and Opensky contributors" | `be0f2b5af732b7a1483c451e5d0495c27ccf3169` (`main`) | `0d42ee6` | Adapt ideas now; vendor small helpers later with notice. Pin a commit — main moved within a day |
| IO Software Browser Agent | `https://github.com/io-software-ai/browser-agent` | MIT, "Copyright (c) 2026 Eason" | `b459d32289ca8d105d655d232651053be0e42e8a` (`main`) | `b459d32` (same) | Adapt ideas / rewrite in JS. Candidate worth a focused file check |
| Nanobrowser | `https://github.com/nanobrowser/nanobrowser` | Apache-2.0 (licence file, no copyright line filled in) | `09ffdf47e53b1f2b35ccc815fbc83c56f266965f` (`master`) | `09ffdf4` (same) | Adapt guard ideas; vendor code only with Apache-2.0 text and changed-file notes |

## 1. Opensky (`saadkamal/opensky`)

- Repo: https://github.com/saadkamal/opensky. Electron/Node desktop agent for
  macOS, Windows and Linux; voice or text control; Ollama/Whisper offline.
- Licence: MIT. Read from raw `LICENSE` on `main`; copyright line as above.
  Repo API reports `spdx_id: MIT`.
- Commits: prior audit read `0d42ee6d0b41cad54bbfb1a7a4355b182ec35b6d` (v0.9.7).
  Current `main` is `be0f2b5af732b7a1483c451e5d0495c27ccf3169`. The repo was
  created 14 December 2026 and pushed again on 20 December 2026: it moves
  fast. Any reuse must name the exact commit.
- Paths verified present at `be0f2b5` from the `app/` listing:
  `app/sky.js`, `app/ai.js`, `app/audio.js`, `app/speech.js`,
  `app/commands.js`, `app/download.js`, `app/input-guard.js`, `app/overlay.js`,
  `app/trustedrouter.js`, `app/deepseek.js`, `app/languages.js`,
  `app/menu-preload.js`, `app/setup-preload.js`.
  Modules named in the earlier audit (`pointer.js`, `screen-sample.js`,
  `windows-apps.js`, `workflows.js`, `permissions.js`) were **not verified**
  at `be0f2b5` in this pass; re-list `app/` before relying on them.
- Fit with Trust5 Companion desktop executor: input guard, screen-share consent
  indicator, action approval, and update download checks are the closest
  matches. `input-guard.js` and `overlay.js` are small and mostly
  Electron-independent ideas; the native input and capture pieces are
  Electron-specific.
- Effort: medium. Risk: young project, native OS input, no Trust5 Windows
  runtime here to test.
- Recommendation: **adapt ideas now** (approval overlay, input guard, explicit
  stop, download verification) in Trust5's own Companion code. If a specific
  small MIT file is copied later: read its header, list its imports and
  licences, pin the commit, copy the MIT notice to `THIRD_PARTY_NOTICES.md`
  and record the entry in `docs/SOURCE_CODE_EXTRACTION_MATRIX.md`. Do not use
  the Opensky name or logo.

## 2. IO Software Browser Agent (`io-software-ai/browser-agent`)

- Repo: https://github.com/io-software-ai/browser-agent. Chrome side-panel
  agent; TypeScript/React; BYOK (Claude, OpenAI, Gemini, OpenRouter) and local
  models (Ollama, LM Studio). Description says "No server, MIT". The optional
  hosted cloud is operated separately and is not in this repository.
- Licence: MIT, "Copyright (c) 2026 Eason". Read from raw `LICENSE` on `main`;
  repo API reports `spdx_id: MIT`.
- Commit: `b459d32289ca8d105d655d232651053be0e42e8a`, same as the prior audit.
  Last push 7 November 2026.
- Paths verified present at `b459d32` from the `src/` listing:
  `src/elements.ts`, `src/files.ts`, `src/github.ts`, `src/mode.ts`,
  `src/models.ts`, `src/pages.tsx`, `src/pricing.ts`,
  `src/project-pages.tsx`, `src/providers.ts`, `src/shared.ts`,
  `src/cloud-models.ts` (the API list was truncated in the middle; other files
  exist). `src/agent.ts`, `tools.ts`, `skills.ts`, `memory.ts`, `pdf.ts`,
  `history.ts` were named in the prior audit but are **not verified** in this
  pass.
- Fit: closest architecture to Trust5 (side panel, BYOK, local endpoints).
  Useful ideas: element description/selection in `elements.ts`, file handling
  in `files.ts`, mode/model selection in `mode.ts`/`models.ts`.
- Licence note: the hosted "Browser Agent Cloud" is separate; do not copy its
  names, pricing text or assume its backend code is open.
- Effort: medium-high. Trust5 `extensions/chrome/` is JavaScript/JSX (webpack);
  this project is TypeScript/React, so code would need rewriting or a new
  type-stripping step. Root `src/` is plain ESM JS.
- Recommendation: **adapt ideas** for page element handling and file input;
  if a specific file is vendored, rewrite or transpile it into Trust5's JS
  style, keep the MIT notice, and mark it as changed. Low priority compared
  with the Trust5 branch ports.

## 3. Nanobrowser (`nanobrowser/nanobrowser`)

- Repo: https://github.com/nanobrowser/nanobrowser. WXT + React + TypeScript
  Chrome extension; site permissions Allow/Ask/Block; Chrome debugger based
  browser control.
- Licence: Apache-2.0. Raw `LICENSE` on `master` is the Apache License 2.0 text
  (appendix placeholder not filled in). Repo API reports `spdx_id: Apache-2.0`.
  No separate root `NOTICE` file was found in the earlier review; re-check
  before reuse.
- Commit: `09ffdf47e53b1f2b35ccc815fbc83c56f266965f`, same as the prior audit.
- Paths verified present at `09ffdf4` from the `src/agent/` listing:
  `src/agent/loop.ts` (about 49 KB), `attachments.ts`, `context.ts`,
  `display.ts`, `export.ts`, `records.ts`, `restore.ts`, `save-file.ts`,
  `ports.ts`. `guards.ts` and `compaction.ts` were named in the prior audit;
  the listing returned here was truncated, so treat them as **not re-verified**
  until the tree is listed again.
- Fit: guard rules before send/delete/upload, context compaction, and
  save/restore of agent state are relevant to Trust5's workflow dry-run,
  child-task checkpoints and approval-first design.
- Effort: low-medium for ideas; medium for code because of TypeScript and
  Apache-2.0 obligations.
- Recommendation: **adapt guard ideas independently** into Trust5's own
  workflow and tools code. If any file is copied: include the Apache-2.0
  licence text, any `NOTICE`, a changed-files note, and an entry in
  `THIRD_PARTY_NOTICES.md`. Large codebase: take small parts only.

## 4. Not re-checked in this pass

Other projects in `docs/EXTERNAL_PROJECT_AUDIT.md` (BrowserBee, AgentLimb,
Autono, UI-TARS, Open Interpreter, Self-Operating Computer, Agent S, Browser
Use, and rejected GPL/no-licence projects) keep their earlier dispositions.
GPL-3.0 (`vortezwohl/Autono`) and no-licence (`hvbhanot/OI-Browser-Agent`)
remain rejected for code reuse.

## 5. Required steps before any future copy

1. Pin and record the commit SHA in the doc, notice and extraction matrix.
2. Read each copied file's header and imports; check vendored assets, fonts,
   icons and dependency licences.
3. Keep the licence text and any NOTICE; mark files as changed for Apache-2.0.
4. Add the exact Trust5 destination and purpose.
5. Never copy project names, logos or branding as Trust5 marks.

No code from these projects is included in Trust5 at this time.
