# Knowledge Library and encrypted backup review

Date of review: 20 December 2026. Read from git objects only
(`git show remotes/trust5ai/main:<path>`); no browser runtime was available.

## 1. What main and HEAD have today

Paths found with
`git ls-tree -r --name-only remotes/trust5ai/main | grep -i -E 'backup|vault|knowledge'`
and confirmed in HEAD (0 main commits are missing from HEAD):

| Path | Role | Notes from source |
| --- | --- | --- |
| `tools/trust5-companion/src/profileVault.js` | Windows DPAPI profile vault for Companion | Requires `win32`; no plaintext fallback; calls `powershell.exe` ProtectedData (CurrentUser); file `profile.vault`; 50 MB cap |
| `tools/trust5-companion/src/secretVault.js` | DPAPI provider/secret store | Allowlisted names (providers, `profile_*`, `agent_*`, `mcpServerTokens`); uses `runDpapi` from `dpapiConfig.js` |
| `tools/trust5-companion/src/portableVault.cjs` | Passphrase-protected portable vault | AES-256-GCM, scrypt N=16384 r=8 p=1, 16-byte salt, 12-byte IV, auth tag; passphrase min 12; magic `TRUST5PORTABLEVAULT1`; atomic temp+rename |
| `extensions/chrome/src/services/security/encryption.js` | Local value obfuscation | AES-GCM with key derived by SHA-256 from `"sidekick-extension-" + chrome.runtime.id + "-" + storageKey`; comment states it "obfuscates stored values"; no user secret |
| `extensions/chrome/src/services/files/knowledgeBase.js` | Knowledge Library (IndexedDB `trust5-knowledge` v3) | Adds docs, chunks, lexical + Ollama embeddings search, `buildKnowledgeContext`, `exportKnowledgeBase`, `importKnowledgeBase` |

Arena branch (not main) adds the newer library helpers: `knowledgeArchive.cjs`
(format `trust5-knowledge-library`, schema 1, limits 100 MB / 500 documents /
25,000 chunks / 1,000,000 chars per chunk / 8192 embedding dims, strict
validation, merge-only duplicate skipping), `knowledgeChunking.cjs`,
`knowledgeRanking.cjs` (diverse results, max 2 per document by default),
`knowledgeProvenance.cjs` (citations), `knowledgeSourceView.cjs` (source
context selection), `KnowledgeSourceViewer.jsx/.css`, and tests under
`extensions/chrome/tests/knowledge*.test.cjs`.

## 2. Root encrypted backup (v0.21.0)

`src/common/backup-crypto.js` (new in this branch, tested in
`tests/backup-crypto.test.js`, 4 tests pass):

- Envelope: `{ tool: "trust5-encrypted-backup", version: 1, kdf: "PBKDF2-SHA256", iterations, salt, iv, ciphertext, exportedAt }`.
- AES-256-GCM, key from PBKDF2-SHA256 with a user passphrase.
- Default 250,000 iterations; decrypt accepts 10,000 to 5,000,000; encrypt
  rejects below 10,000.
- Random 16-byte salt and 12-byte IV per export.
- Header bound as additional authenticated data (`trust5-encrypted-backup:v1`).
- Passphrase minimum 8 characters.
- Only WebCrypto, so the options page and Node tests share one module.
- Wraps the full "Export everything" payload.

## 3. Comparison

| Property | Root `backup-crypto.js` | Arena `profileSync.cjs` | Arena `profileBackupUtils.cjs` | Companion `portableVault.cjs` | Companion `profileVault.js` / `secretVault.js` | `encryption.js` |
| --- | --- | --- | --- | --- | --- | --- |
| Encryption | AES-256-GCM | AES-GCM | None (plain JSON object) | AES-256-GCM | Windows DPAPI | AES-GCM |
| Key source | PBKDF2-SHA256, 250k rounds, passphrase | single SHA-256 of Companion pairing token (token min 32 chars) | — | scrypt N=16384, passphrase min 12 | Windows user account (DPAPI) | SHA-256 of extension id + storage key |
| Salt / IV | 16 B salt, 12 B IV, random per export | 12 B IV, random per snapshot | — | 16 B salt, 12 B IV, random | DPAPI managed | random IV (per call) |
| Header binding (AAD) | Yes (tool + version) | No | n/a | GCM auth tag only | DPAPI | No |
| Portable across devices | Yes, with passphrase | No — same Companion token required | Yes (but not encrypted) | Yes, with passphrase | No — same Windows user only | Only same extension id |
| Scope | Full Trust5 backup | Preferences + API keys snapshot, 4 MB cap | Preferences + API keys, drops local-only prefs and `companion_token` | Provider vault JSON | Provider/MCP/profile secrets | Single stored value |
| Tests found | `tests/backup-crypto.test.js` (pass) | `profileSync.test.cjs` (arena) | `profileBackupUtils.test.cjs` (arena) | `portableVault.test.cjs` | `profileVault.test.cjs`, `secretVault.test.cjs` | none seen |

Findings:

1. `src/common/backup-crypto.js` is the strongest user-facing backup format:
   passphrase-based, high iteration count, random salt/IV, AAD binding, and
   works on every platform the extension runs on. Keep it as the primary
   encrypted backup.
2. `profileSync.cjs` is not a backup replacement. Its key comes from the
   Companion pairing token, and it has no header binding. Use it only for the
   intended synced-profile case if that feature is ever ported.
3. `profileBackupUtils.cjs` is useful for one idea: excluding device-local
   preferences and `companion_token` from exported profile data. Check that the
   root full backup does not include the Companion pairing token or other
   device-only secrets before widening sharing.
4. `profileVault.js`/`secretVault.js` protect secrets at rest on one Windows
   machine. They cannot restore on another machine and must not be described
   as portable backup encryption.
5. `services/security/encryption.js` is obfuscation (key derivable from the
   extension id). Do not present it as user protection.

## 4. Knowledge Library: port or not

What main's `knowledgeBase.js` stores: documents added by the user in extension
IndexedDB (`trust5-knowledge`); text chunks with a lexical `terms` index and
optional Ollama embeddings; search combines lexical hits and cosine similarity;
context is built for the chat. `exportKnowledgeBase`/`importKnowledgeBase`
exist on main, but arena replaces them with a validated archive format,
merge-only duplicate skipping, true chunking module, diverse ranking,
citations/provenance and a source viewer.

Gaps in the current tree (root extension has no Knowledge Library; the React
extension in `extensions/chrome/` has only the main-branch base version):

- No validated archive format and size limits.
- No chunking/provenance/ranking helpers or tests.
- No source viewer in Options.
- Stored embeddings are not preserved by an import on the base version.

Recommendation: **port the arena Knowledge Library helpers into
`extensions/chrome/`** (same-project code, already covered by the repo
licences; record the source commit `f8ef454` in the port note). Keep the
existing `knowledgeBase.js` API names and add the new export/import wrappers so
the current UI keeps working. Do not add Knowledge Library to the root vanilla
extension in this pass.

Known limitations: none of the IndexedDB, embedding or viewer flows were run
in a browser here. Acceptance check must be: existing extension tests pass,
webpack build passes, then manual add → search → export → import duplicate
skip → delete in Chrome.

## 5. Next steps

1. Owner of `extensions/chrome/`: copy the five helper `.cjs` modules, viewer
   files and tests from `remotes/trust5ai/arena-7c0ab763`; wire
   `exportKnowledgeLibrary`, `importKnowledgeLibrary`, `getKnowledgeSourceContext`
   into `knowledgeBase.js`; run `npm test` and `npm run build` there.
2. Keep root `src/common/backup-crypto.js` unchanged. Optionally add a
   regression test that the root full backup excludes `companion_token`.
3. Do not port `profileSync.cjs` unless Companion profile sync becomes a
   roadmap item; record that decision in `docs/INTEGRATION_DECISIONS.md`.
