# Arena and integration branch audit

Date of review: 20 December 2026. Reviewed from local remote refs only
(`git log`, `git show`, `git diff`, `git ls-tree`, `git grep`). No code was
copied from either branch and no branch was merged.

Branch under work: `freebuff/4e6bfea801a6d1ab5039fe26` at `1cdbca1` (v0.21.0).
Refs audited:

- `remotes/trust5ai/arena-7c0ab763` (branch `arena/7c0ab763-trust5-ai`)
- `remotes/trust5ai/integration-full` (`integration/full-platform-best-of-all-branches`)
- `remotes/trust5ai/main` (already merged into HEAD as `5bc234c`; 0 main commits are missing from HEAD)

## 1. Branch facts

| Item | arena-7c0ab763 | integration-full |
| --- | --- | --- |
| Commits not in `main` | 74 | 259 |
| Commits not in current HEAD | 74 | 259 |
| Merge-base with `main` | `2ae0dbf` | `91db7c9` |
| Merge-base with HEAD | older line (no root extension, no `tools/free-llm-router`) | `91db7c9` |
| Diff `main..branch` | 274 files, +10258 / -16798 | 167 files, +4203 / -14236 |
| Diff `HEAD..branch` | 300 files, +8335 / -34133 | 138 files (ext + companion), +3727 / -13282 |
| Layout | `extensions/chrome/` (React), `tools/{companion,github-builder,live-voice-server,trust5-companion}`, `docs/`, `artifacts/`; **no root `src/`** | `extensions/chrome/`, `tools/{live-voice-server,trust5-companion}`, `docs/`; **no root `src/`** |
| Committed build output | `artifacts/Trust5-Chrome-Extension.zip`, `-Test.zip`, `Trust5-Local-Companion.zip`, `Trust5-Platform-Companion-Windows.zip`, SBOM | none |

Both branches are older product lines that never contained the root Freebuff
extension (`src/`, `service/cloud-*.mjs`, `tools/free-llm-router/`). Merging
either branch wholesale would delete v0.21.0 work (the `HEAD..arena` diff shows
about 34,000 deletions). Port selected files only.

## 2. Arena branch: what it adds

Commit themes (subjects verified against `git log --oneline main..arena`):

| Theme | Example commits | Main files (verified with `git ls-tree`/`git show`) |
| --- | --- | --- |
| Knowledge Library expansion and portability | `f8ef454` | `extensions/chrome/src/services/files/knowledgeArchive.cjs` (format `trust5-knowledge-library`, schema 1, limits 100 MB / 500 docs / 25,000 chunks / 8192 embedding dims), `knowledgeChunking.cjs`, `knowledgeRanking.cjs` (diverse results), `knowledgeProvenance.cjs`, `knowledgeSourceView.cjs`, `src/options/KnowledgeSourceViewer.jsx`, `knowledgeBase.js` gains `exportKnowledgeLibrary`, `importKnowledgeLibrary`, `getKnowledgeSourceContext` |
| Encrypted profile backup and sync | `1201d32` | `src/services/storage/profileBackupUtils.cjs` (schemaVersion 1; drops local-only prefs and `companion_token`), `profileSync.cjs` (AES-GCM snapshot under a key derived from the Companion pairing token, 4 MB cap), Options wiring; Companion `/profile-backup` route (`companionProtocol.cjs`) |
| Provider capability registry and readiness | `793aba2`, `3a9bd27`, `5a8777e` | `src/services/ai/providerCapabilities.cjs`, `providerReadiness.cjs`, `providerEndpoint.cjs`, `providerOriginPermission.cjs`, `modelCapabilityTest.cjs` |
| Saved provider cards, dropdown, profile tests | `b6f03a7`, `965eeaa`, `4c96405`, `5a8777e`, `3e90b0f`, `2aec0da`, `e19f872` | `providerRouter.js`, `modelProfiles.cjs`, Options provider UI, per-profile tests, Ollama model removal |
| Local server discovery and diagnostics | `82957fc` (LM Studio ports 1234/1235), `7a96c50`, `b0162b9`, `c1290d5`, `87b2e08`, `1e38119` | Ollama/LM Studio detection, origin-rejection message, settings schema fix |
| OpenAI Responses adapter, OpenAPI and GitHub spec discovery | `227ceaa`, `60536ae`, `8a094f6`, `ac84280` | `openAiResponses.cjs`, `openApiDiscovery.cjs` (HTTPS or HTTP loopback only, 1 MB cap), `githubApiDiscovery.cjs` (public repo root URLs only), local evidence panel |
| Offline documents | `536ca74`, `045969f`, `774a0d3` | offline English OCR for scanned PDFs, spreadsheet chart summaries, selectable PDF text |
| Chat history and composer | `8e74466`, `1d00b09`, `61edb49` | local chat search, export, retention controls, prompt shortcuts |
| MCP tools and approvals | `75a451e`, `e3d1e6d`, `da344d4`, `693291f` | approved MCP calls, MCP settings navigation, approved MCP calls in Responses mode, resumable workflow checks |
| Workflows and reminders | `5db0080` | `extensions/chrome/src/services/work/reminderScheduler.js` (80 lines), reviewed workflows |
| Skills, memory, team mode | `458f59f`, `169190a`, `ae47895`, `3c80fe9` | user-managed reusable assistant skills, memory controls, local growth journal, bounded local agent team mode |
| Companion and platform | `72989b3`, `1189ee2`, `cce1104`, `85f39b7`, `5ab9a44`, `6f783bb`, `74afc26`, `7bc7c2a` | `tools/companion/companion.cjs` + `hostDiagnostics.cjs` + `workspaceManager.cjs`, `companionProtocol.cjs` (allowlisted `/v1/*` routes, 2–10 file batch apply), verified updates (`downloadVerifier.cjs`, `releaseFeed.cjs`, `updateChecks.js`), portable Windows bundle, `tools/github-builder/` |
| Site access | `a9bb6ae`, `80d81d7` | on-demand per-site access, exact host patterns, `src/background/siteAccess.cjs` |
| Packaging, build reproducibility, docs | `6600992`, `d571182`, `047102c`, `c9c642c`, `10379db`, `ccc00fd`, `f6f381b`, `6734be0`, `3349ba3` | `scripts/packageExtension.cjs`, `localSmokeTest.cjs`, `generateSbom.cjs`, `compareBuildArtifacts.cjs`, `.github/workflows/cross-platform-reproducibility.yml`, docs `PLATFORM_COMPLETION_BACKLOG.md`, `SECURITY_THREAT_MODEL.md`, `SECURITY_REVIEW_STATUS.md`, `INTEGRATION_TEST_MATRIX.md` |
| UI and branding | `abe5174`, `581b35f` | TrustFive website logo in header, refreshed test ZIP |

### Arena: unique vs already in current HEAD

Checked with `comm` on `git ls-tree -r --name-only` for `extensions/chrome`.

Arena-only extension files (not in HEAD):

- Knowledge Library: `knowledgeArchive.cjs`, `knowledgeChunking.cjs`,
  `knowledgeProvenance.cjs`, `knowledgeRanking.cjs`, `knowledgeSourceView.cjs`,
  `KnowledgeSourceViewer.jsx/.css`, 5 matching tests. HEAD has only the older
  `knowledgeBase.js` (no archive export/import, no source viewer, no ranking).
- Profile backup: `profileBackupUtils.cjs`, `profileSync.cjs` and tests.
- Provider: `providerEndpoint.cjs`, `providerOriginPermission.cjs`,
  `providerReadiness.cjs`, `modelCapabilityTest.cjs` (HEAD already has
  `providerCapabilities.cjs`).
- Discovery: `openApiDiscovery.cjs`, `githubApiDiscovery.cjs` and tests.
- Updates: `downloadVerifier.cjs`, `releaseFeed.cjs`, `updateChecks.js` and
  tests (HEAD has the root updater in `src/background/updates.js`, but the
  React extension has no verified-download module).
- Build tooling: `scripts/packageExtension.cjs`, `localSmokeTest.cjs`,
  `generateSbom.cjs`, `compareBuildArtifacts.cjs` and tests.
- Work: `companionProtocol.cjs`, `companionPermission.cjs`,
  `agentProfileUtils.cjs`, `reminderScheduler.js` (HEAD has
  `reminderScheduler.cjs`), `MCP.md`, `services/work/README.md`.
- Other: `src/background/siteAccess.cjs`, `src/chat/imageAttachmentPolicy.cjs`.

Already in HEAD (do not port again): `openAiResponses.cjs`,
`modelIntelligence.cjs`, `providerCapabilities.cjs`, `freeApiDirectory.cjs`,
`modelProfiles.cjs`, `ollamaEmbeddings.js`, `documentIngestion.js`,
`knowledgeBase.js` (base version), `services/security/encryption.js`,
`tools/github-builder/`, `tools/trust5-companion/` foundation (DPAPI config,
secret vault, project store, recovery journal, AG-UI client).

### Arena: value ranking

| Rank | Item | Value | Effort | Licence | Notes |
| --- | --- | --- | --- | --- | --- |
| High | Knowledge Library helpers + archive + source viewer | High | Medium | Same project (extension is Apache-2.0) | Pure helper modules with tests; only `knowledgeBase.js` and `Options.jsx` need edits |
| High | Verified update download + release feed | Medium-high | Low-medium | Same project | `downloadVerifier.cjs` checks size and SHA-256 and only accepts official `aiagent1510/Trust5-AI` release assets; `releaseFeed.cjs` parses semver |
| Medium | Provider capability/readiness/endpoint helpers | Medium | Low-medium | Same project | Small pure helpers; HEAD `providerCapabilities.cjs` may already cover part of it; diff first |
| Medium | OpenAPI/GitHub spec discovery | Medium | Medium | Same project | URL validation rules are good (HTTPS or loopback only, size caps); check overlap with `provider-catalog.js` |
| Medium | Profile backup/sync format | Low-medium | Low | Same project | Root `src/common/backup-crypto.js` is stronger for user backups (passphrase + PBKDF2 250,000). Port only the idea of excluding local-only prefs and `companion_token` |
| Medium | `companionProtocol.cjs` batch workspace apply | Medium | Medium | Same project | Overlaps `tools/trust5-companion/src/workspace*.js`; compare before porting |
| Low | `tools/companion/` CLI + host diagnostics | Low-medium | Medium | Same project | Second companion implementation; do not ship two |
| Low | Reminder scheduler (React) | Low | Low | Same project | HEAD already has `reminderScheduler.cjs` |
| Reject | `artifacts/*.zip`, `artifacts/*.sbom`, test ZIPs | None | — | — | Build output; keep out of git |
| Reject | Wholesale merge of the branch | Negative | — | — | Would delete root extension, cloud, router |

### Arena: conflicts and risks

- Root `src/` is absent on arena. Any cherry-pick must target the
  `extensions/chrome/` tree (and `tools/`), never replace root files.
- `services/security/encryption.js` (present in main and HEAD too) derives its
  key from `chrome.runtime.id` + storage key. Its own comment says it
  "obfuscates stored values". It is not a password-based protection and must
  not be presented as encryption for user backups.
- `profileSync.cjs` derives its AES key from the Companion pairing token with
  one SHA-256 and no additional authenticated data. It is bound to one paired
  Companion, not a portable passphrase backup.
- Arena's `tools/companion` and HEAD's `tools/trust5-companion` expose different
  routes and pairing. Do not run both.
- Arena keeps large ZIP artifacts in git. Do not copy that pattern.
- Arena tests use `tests/*.test.cjs` and `tools/companion/*.test.cjs`; the root
  suite uses `tests/*.test.js`. Ported tests must use the node:test style of
  their destination.

## 3. Integration branch: what it adds

259 commits on top of its base; main themes (subjects verified):

- AG-UI streaming bridge and OpenBot-compatible live test UI (`89087a6`,
  `423c2a2`, `b9906fc`, `944b40d`, `f1e41c1`, tests)
- Windows DPAPI secret vault and per-profile secret names (`32d5efe`,
  `87f4c39`, `c71a3dd`, `51749ec`, `ad28ddb`, `798f20b`, native
  `CryptProtectData` helper, migration from plaintext preferences)
- Durable shared project memory with DPAPI encryption before atomic write
  (`035b4b6`, `1bf854f`, `abcbe89`, `b54736d`, `555a9f6`) and an Options
  project panel (`c11b940`)
- OpenJarvis adapter, recovery journal and self-diagnostics (`59f4ac8`,
  `bd35687`, `60fcfd1`, `b8f3931`)
- Real OpenAI and ElevenLabs speech output, volume/speed, cancellation
  (`20de1d7`, `c0d8003`, `a67c69c`, `07e8dd4`)
- Optional host permissions, per-site allowlist enforcement, provider API/MCP
  endpoint permissions, revoke cleanup (`d44dda6`, `a72d2f0`, `a92cf46`,
  `6ad1b65`, `b0c7115`, `f55986e`, `1d8ad63`, `f9d56e3`, `55240f0`)
- Provider registry fixes (LM Studio canonical id and optional auth, Perplexity
  and Arena endpoints, OVHcloud preset), settings schema keys
- Sidebar stability: `ChatErrorBoundary.jsx`, composer simplification, TrustFive
  branding, automated Arena-vs-platform visual review (`a6fd661`, `9020b32`,
  `tools/visual-review.cjs`)
- Companion: expanded PC diagnostics (GPU, SMART, Windows event health),
  Windows update transaction scripts, `RELEASE-SIGNING.md`

### Integration vs current HEAD

`git diff --numstat HEAD remotes/trust5ai/integration-full -- extensions/chrome tools/trust5-companion`
shows 138 files changed, 3,727 insertions, 13,282 deletions. Most of the
integration work is **already in HEAD** in the same or newer form, verified by
file presence and byte comparison:

- Same files (0 line diff): `tools/trust5-companion/src/agUiClient.cjs`,
  `projectStore.cjs`, `recoveryJournal.cjs`, `agentAdapters.cjs`.
- Nearly same: `secretVault.js` (1 line).
- Different but covered: AG-UI, DPAPI config, project store, voice providers,
  optional host permissions, site permission client, companion panel — HEAD has
  these (`git grep` hits in `extensions/chrome/src` and `tools/trust5-companion/src`).

Genuinely missing from HEAD (unique to integration):

| Item | Path | Value | Notes |
| --- | --- | --- | --- |
| Chat crash recovery screen | `extensions/chrome/src/chat/ChatErrorBoundary.jsx` (49 lines) | High for robustness | Small React error boundary with reload button; no new deps |
| Visual review tool | `extensions/chrome/tools/visual-review.cjs` | Medium | Needs Playwright and a built extension; not run here |
| Windows update transaction tests | `tools/trust5-companion/tests/windows-update-transaction.ps1`, `windows-update-scheduled-task.ps1` | Medium (needs Windows) | HEAD already has `windows-update-validation.ps1` |
| Release signing doc | `tools/trust5-companion/RELEASE-SIGNING.md` | Low-medium | Documentation only |
| CJS dependency test | `extensions/chrome/tests/cdpHealthUtils.test.cjs` | Low | Test only |
| `reminderScheduler.js` variant | `extensions/chrome/src/services/work/reminderScheduler.js` | Low | HEAD has `.cjs`; do not add a duplicate |
| Settings UI changes | `extensions/chrome/src/options/Options.jsx` (+1392/-587) | Low | Older layout; HEAD Options.jsx is newer and has extra panels |

Recommendation for integration-full: take only
`ChatErrorBoundary.jsx`, `RELEASE-SIGNING.md`, and the two Windows PowerShell
test scripts (not runnable here). Do not merge the branch.

## 4. Concrete next steps

1. Port the Knowledge Library helpers into `extensions/chrome/src/services/files/`
   from arena-7c0ab763: `knowledgeArchive.cjs`, `knowledgeChunking.cjs`,
   `knowledgeRanking.cjs`, `knowledgeProvenance.cjs`, `knowledgeSourceView.cjs`,
   `KnowledgeSourceViewer.jsx/.css`, the 5 tests, and the `knowledgeBase.js` /
   `Options.jsx` wiring. Run the extension tests and webpack build. (Coordinate
   with the agent that owns `extensions/chrome/`.)
2. Port `downloadVerifier.cjs`, `releaseFeed.cjs`, `updateChecks.js` only if the
   React extension needs its own update check; root v0.21.0 already has the
   updater service and Settings section.
3. Add `ChatErrorBoundary.jsx` around the React sidebar app. Keep the existing
   Trust5 wording; no logic change.
4. Diff HEAD vs arena for `providerCapabilities.cjs`, `siteAccess.cjs` and
   `reminderScheduler.*` before any copy; skip where HEAD is newer.
5. Do not port `artifacts/`, `package-lock.json` under companion, or the second
   `tools/companion` app.
6. Re-run this audit if either remote branch moves: the merge bases and file
   lists above are tied to the commits listed in section 1.
