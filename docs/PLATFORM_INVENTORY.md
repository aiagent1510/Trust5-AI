# Trust5 platform inventory and integration status

**Reviewed:** 14 December 2026. **Working branch:** `arena/7c0ab763-trust5-ai`.

This is a source-based inventory, not a claim of end-to-end product validation. The supplied Trust5 v0.9.9 archive was not present in the workspace, so its contents could not be inspected. The two ZIPs currently in this checkout are older named artifacts (`Trust5-Chrome-Extension-Test.zip` and `Trust5-Local-Companion.zip`); the Chrome ZIP passes `unzip -t` and has `manifest.json` at archive root, but neither is evidence of v0.9.9 or of a successful live Chrome install. The GitHub `origin/main` tree was fetched at `3e729e89c4bb8cf7be65acbf6ea083c15cd5b858` for comparison. It has no common Git ancestor with this working checkout, so it was not merged wholesale.

## Feature inventory

| Area | Current extension/checkout evidence | Latest `origin/main` evidence | Remaining integration/verification |
| --- | --- | --- | --- |
| Chrome chat and Trust5 identity | Existing React extension, Trust5 logo/assets, provider settings, chat, attachments and options UI; automated extension tests/build pass. | Updated app shell, chat and options code; no merge performed. | Inspect complete UI in Chrome and preserve v0.9.9 behavior after its archive is supplied. |
| Providers and model routing | Multiple provider adapters, model discovery/catalogue, capability checks, fallback, Ollama and LM Studio paths exist in source/tests. | Updated provider router and model profile modules. | Real provider connections/quotas were not tested in this session; no universal engineering provider router is wired into the Companion. |
| Memory, projects and knowledge | Extension-local memory/project stores, knowledge ingestion/retrieval and profile sync/backup features exist in current source. | Updated project/memory/knowledge modules and Companion DPAPI profile backup code. | Data migration across both isolated code lines and reinstall/restore on Windows are unverified. |
| Local Companion (legacy) | `tools/companion`: persistent task queue, local Ollama worker, authenticated loopback API, encrypted opaque profile sync and staged single-file proposals. | Main uses a different API and package in `tools/trust5-companion`. | Two Companion implementations and schemas now exist side-by-side; the extension still uses the legacy `/health`, `/tasks`, and `/workspace/*` contract. A compatibility/migration adapter is needed before switching defaults. |
| Engineering changes | Explicit workspace root, allowlisted source/text reads, local Ollama full-file draft generation, proposal preview, approval, backup and guarded rollback. No shell/build execution in legacy Companion. | `tools/trust5-companion`: OpenAI-compatible text/build/swarm worker, persistent queue/checkpoints, multiple workspace roots, staged multi-file changes, fixed tests/build/audit commands and rollback. | Main Companion source has been copied into this checkout and its tests pass, but it is not yet wired to the existing extension UI. Fixed project checks execute package scripts and therefore still need informed user confirmation and review. |
| Swarm | Legacy team mode is sequential planner/worker/reviewer over a local model. | New backend has three concurrent read-only specialist passes and manager synthesis with configurable endpoints/models. | The main backend swarm is not the same as independent frontier models unless configured separately. It is not yet accessible from this extension UI. |
| Windows desktop | No desktop-control adapter in the legacy Companion. Browser agent and user-triggered screen share are separate extension features. | New Companion has visible, bounded desktop sessions and allowlisted desktop input; tests cover policy and mocks. | Windows UI Automation, real desktop use, installer/startup behavior, and extension-to-backend end-to-end permissions were not exercised on Windows. |
| Voice | Extension has browser speech/live voice paths; existing local Live Voice service is present. | Main has separate voice hardening and UI changes. | No natural local speech-to-speech stack is included here; no live provider connection or barge-in end-to-end test was run. |
| GitHub development | Current branch has CI/package workflows and tested release helper scripts. | `tools/github-builder` and a manual workflow generate bounded patches, run tests and open a review PR. | No GitHub builder invocation or PR/release was run. It is not an always-on agent and cannot merge/deploy. |
| Security and secrets | Legacy Companion bearer token is locally stored; extension retains existing storage behavior. | New backend includes a DPAPI profile-vault implementation and environment-provided model credentials. | DPAPI test is skipped on this non-Windows host. Cross-device encrypted export/import, threat-model review, and real installation ACLs need validation. |

## Work completed in this integration stage

- Kept this session on its assigned branch; fetched `origin/main` only for inspection.
- Added and tested a bounded local Ollama code-draft flow to the legacy Companion. It stages proposals and never applies them automatically.
- Imported the isolated `tools/trust5-companion` and `tools/github-builder` modules from the inspected main tree without replacing the existing extension or legacy Companion.
- Ran the new Companion's test suite: **65 passed, 1 skipped** (Windows-only DPAPI test); GitHub builder policy suite: **4 passed**. The Live Voice auth test was also run against a temporary upstream change, but that change was not retained because the matching extension client/token setting is not integrated.
- Ran the extension suite: **171 passed**; extension webpack build passed. During ZIP validation, found and corrected a real install-layout defect: the manifest used `dist/` prefixes even though packaged files are at the archive root. The generated archive now points to root-level options, background and side-panel files.

## Next integration gates

1. Add a backward-compatible extension client for the `/v1` Companion contract and make Companion selection explicit; retain the existing legacy contract until migration is tested.
2. Wire task modes, workspace proposal review, fixed maintenance checks, project identifiers and worker status into the UI, with confirmation for checks that execute project scripts.
3. Add a stable project/profile migration and backup/restore path; test persistence across restart and reinstall.
4. Run full extension + Companion integration tests and validate a clean packaged ZIP (root manifest, referenced files, extraction layout). Then perform actual Chrome loading and Windows Companion installation tests on supported hosts.
5. Compare against the actual v0.9.9 archive once supplied and preserve any unique working features before release.
