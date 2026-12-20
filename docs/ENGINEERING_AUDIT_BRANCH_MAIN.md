# Engineering audit: Arena branch vs current main

Generated from local Git history and trees.

- Base branch: `main`; merge base: `ff9a5b40d1`.
- Ahead/behind (`main...HEAD`): `0` main-only commits, `327` head-only commits.
- First-parent Arena-only commits excluding merge commits: **74**.
- Main-only commits to port: **none** at this snapshot (main is an ancestor of HEAD).
- Current uncommitted changes are outside this commit comparison and must be preserved.

## Per-commit file comparison

Classification is mechanical: it indicates whether each commit-touched path has a net difference between current HEAD and main. It does not prove semantic retention or duplication. Each commit’s paths are listed; same-file changes may be partially superseded. Exact duplicate-code adjudication requires semantic review.

| Commit | Subject | Tree comparison | Files changed |
|---|---|---|---|
| `f6f381b234` | Report cross-platform output differences without blocking builds | retained/integrated: touched files differ from main at HEAD | `.github/workflows/cross-platform-reproducibility.yml`, `extensions/chrome/scripts/compareBuildArtifacts.cjs` |
| `6734be06d7` | Make minifier output deterministic across platforms | retained/integrated: touched files differ from main at HEAD | `extensions/chrome/webpack.config.js` |
| `3349ba3131` | Normalize line endings across platform builds | retained/integrated: touched files differ from main at HEAD | `.gitattributes` |
| `a6e60934f1` | Annotate cross-platform build payload differences | retained/integrated: touched files differ from main at HEAD | `extensions/chrome/scripts/compareBuildArtifacts.cjs` |
| `ccc00fdbf7` | Compare extension payloads across platform ZIPs | retained/integrated: touched files differ from main at HEAD | `.github/workflows/cross-platform-reproducibility.yml`, `extensions/chrome/scripts/compareBuildArtifacts.cjs`, `extensions/chrome/tests/buildArtifactComparison.test.cjs` |
| `74afc264bf` | Add verified updates and local PC diagnostics | retained/integrated: touched files differ from main at HEAD | `extensions/chrome/src/background/mainBackground.js`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/src/services/storage/schema.js`, `extensions/chrome/src/services/updates/downloadVerifier.cjs`, `extensions/chrome/src/services/updates/releaseFeed.cjs`, `extensions/chrome/src/services/updates/updateChecks.js`, `extensions/chrome/src/services/work/companionClient.js`, `extensions/chrome/tests/downloadVerifier.test.cjs`, `extensions/chrome/tests/releaseFeed.test.cjs`, `tools/companion/README.md`, `tools/companion/companion.cjs`, `tools/companion/companionHttp.test.cjs`, `tools/companion/hostDiagnostics.cjs`, `tools/companion/hostDiagnostics.test.cjs` |
| `f8ef4547d9` | Expand local Knowledge Library tools and portability | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension.zip`, `docs/PLATFORM_COMPLETION_BACKLOG.md`, `extensions/chrome/src/chat/ChatApp.jsx`, `extensions/chrome/src/chat/ChatBox.css`, `extensions/chrome/src/chat/ChatBox.jsx`, `extensions/chrome/src/services/files/knowledgeArchive.cjs`, `extensions/chrome/src/services/files/knowledgeBase.js`, `extensions/chrome/src/services/storage/schema.js`, `extensions/chrome/tests/knowledgeArchive.test.cjs`, `extensions/chrome/tests/storageReliability.test.cjs` |
| `5ab9a44ecb` | Enable safe staged creation of project files | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension.zip`, `artifacts/Trust5-Platform-Companion-Windows.zip`, `docs/PLATFORM_COMPLETION_BACKLOG.md`, `extensions/chrome/src/chat/ChatBox.jsx`, `extensions/chrome/src/services/work/companionClient.js`, `extensions/chrome/src/services/work/companionProtocol.cjs`, `extensions/chrome/tests/companionProtocol.test.cjs`, `tools/trust5-companion/README.md`, `tools/trust5-companion/src/server.js`, `tools/trust5-companion/src/server.test.cjs`, `tools/trust5-companion/src/worker.js`, `tools/trust5-companion/src/worker.test.cjs`, `tools/trust5-companion/src/workspace.js`, `tools/trust5-companion/src/workspaceChanges.js`, `tools/trust5-companion/src/workspaceChanges.test.cjs` |
| `85f39b7877` | Add reviewed multi-file workspace apply flow | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension.zip`, `docs/PLATFORM_COMPLETION_BACKLOG.md`, `extensions/chrome/src/chat/ChatBox.css`, `extensions/chrome/src/chat/ChatBox.jsx`, `extensions/chrome/src/services/work/companionClient.js`, `extensions/chrome/src/services/work/companionProtocol.cjs`, `extensions/chrome/tests/companionProtocol.test.cjs` |
| `e19f8722ee` | Replace provider catalogue cards with dropdown | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension.zip`, `extensions/chrome/src/options/Options.jsx` |
| `2aec0dad80` | Add polished provider connection picker | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension.zip`, `extensions/chrome/src/options/Options.css`, `extensions/chrome/src/options/Options.jsx` |
| `7bc7c2ab58` | Package portable Windows Companion bundle | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Platform-Companion-Windows.zip`, `docs/PLATFORM_COMPLETION_BACKLOG.md`, `tools/trust5-companion/README.md`, `tools/trust5-companion/package-lock.json`, `tools/trust5-companion/package.json`, `tools/trust5-companion/packageWindowsBundle.cjs`, `tools/trust5-companion/packageWindowsBundle.test.cjs` |
| `1201d323fb` | Connect secure Platform profile backup and restore | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension.zip`, `docs/PLATFORM_COMPLETION_BACKLOG.md`, `docs/PLATFORM_INVENTORY.md`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/src/services/storage/profileBackupUtils.cjs`, `extensions/chrome/src/services/work/companionClient.js`, `extensions/chrome/src/services/work/companionProtocol.cjs`, `extensions/chrome/tests/companionProtocol.test.cjs`, `extensions/chrome/tests/profileBackupUtils.test.cjs` |
| `cce1104a32` | Wire Platform workspaces and confirmed project checks | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension.zip`, `docs/PLATFORM_INVENTORY.md`, `extensions/chrome/src/chat/ChatBox.jsx`, `extensions/chrome/src/services/work/companionClient.js`, `extensions/chrome/src/services/work/companionProtocol.cjs`, `extensions/chrome/tests/companionProtocol.test.cjs`, `tools/trust5-companion/src/server.js`, `tools/trust5-companion/src/server.test.cjs` |
| `1189ee2f08` | Connect extension tasks to Platform Companion | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension.zip`, `docs/PLATFORM_INVENTORY.md`, `extensions/chrome/src/chat/ChatBox.jsx`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/src/services/storage/schema.js`, `extensions/chrome/src/services/work/companionClient.js`, `extensions/chrome/src/services/work/companionProtocol.cjs`, `extensions/chrome/tests/companionProtocol.test.cjs` |
| `047102c91c` | Package Chrome extension with root-correct manifest paths | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension.zip`, `docs/PLATFORM_INVENTORY.md`, `extensions/chrome/manifest.json`, `extensions/chrome/tests/packageExtension.test.cjs` |
| `6f783bbc15` | Import modular engineering companion and builder | retained/integrated: touched files differ from main at HEAD | `docs/PLATFORM_INVENTORY.md`, `tools/github-builder/README.md`, `tools/github-builder/agent.mjs`, `tools/github-builder/policy.mjs`, `tools/github-builder/policy.test.mjs`, `tools/trust5-companion/README.md`, `tools/trust5-companion/install-startup.ps1`, `tools/trust5-companion/package.json`, `tools/trust5-companion/src/desktopControl.js`, `tools/trust5-companion/src/desktopControl.test.cjs`, `tools/trust5-companion/src/profileVault.js`, `tools/trust5-companion/src/profileVault.test.cjs`, `tools/trust5-companion/src/server.js`, `tools/trust5-companion/src/server.test.cjs`, `tools/trust5-companion/src/store.js`, `tools/trust5-companion/src/store.test.cjs`, `tools/trust5-companion/src/store.worker.test.cjs`, `tools/trust5-companion/src/worker.js`, `tools/trust5-companion/src/worker.test.cjs`, `tools/trust5-companion/src/workspace.js`, `tools/trust5-companion/src/workspace.test.cjs`, `tools/trust5-companion/src/workspaceChanges.js`, `tools/trust5-companion/src/workspaceChanges.test.cjs`, `tools/trust5-companion/uninstall-startup.ps1` |
| `6bbe5dea58` | Add reviewed local project code proposals | retained/integrated: touched files differ from main at HEAD | `extensions/chrome/src/chat/ChatBox.css`, `extensions/chrome/src/chat/ChatBox.jsx`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/src/services/work/companionClient.js`, `tools/companion/INSTALL_WINDOWS.md`, `tools/companion/README.md`, `tools/companion/companion.cjs`, `tools/companion/companion.test.cjs`, `tools/companion/companionHttp.test.cjs`, `tools/companion/workspaceManager.cjs`, `tools/companion/workspaceManager.test.cjs` |
| `31fe3dc7eb` | Improve profile workflows, fallback routing, provider search and sync | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip`, `artifacts/Trust5-Local-Companion.zip`, `extensions/chrome/src/chat/ChatApp.jsx`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/src/services/ai/modelCapabilityTest.cjs`, `extensions/chrome/src/services/ai/providerCapabilities.cjs`, `extensions/chrome/src/services/ai/providerRouter.js`, `extensions/chrome/src/services/storage/profileSync.cjs`, `extensions/chrome/src/services/storage/schema.js`, `extensions/chrome/src/services/work/companionClient.js`, `extensions/chrome/src/services/work/companionPermission.cjs`, `extensions/chrome/tests/companionPermission.test.cjs`, `extensions/chrome/tests/profileSync.test.cjs`, `extensions/chrome/tests/providerCapabilities.test.cjs`, `extensions/chrome/tests/providerRouter.test.cjs`, `tools/companion/INSTALL_WINDOWS.md`, `tools/companion/README.md`, `tools/companion/companion.cjs`, `tools/companion/companionHttp.test.cjs` |
| `4841ec9fb3` | Add model intelligence routing and project context | mixed net delta | `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/chat/ChatApp.jsx`, `extensions/chrome/src/chat/ChatBox.jsx`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/src/options/providerOriginPermission.cjs`, `extensions/chrome/src/services/ai/modelCapabilityTest.cjs`, `extensions/chrome/src/services/ai/modelIntelligence.cjs`, `extensions/chrome/src/services/ai/providerEndpoint.cjs`, `extensions/chrome/src/services/ai/providerOriginPermission.cjs`, `extensions/chrome/src/services/ai/providerRouter.js`, `extensions/chrome/src/services/goal/goalStore.js`, `extensions/chrome/src/services/goal/goalUtils.cjs`, `extensions/chrome/src/services/projects/projectStore.js`, `extensions/chrome/src/services/projects/projectUtils.cjs`, `extensions/chrome/src/services/storage/schema.js`, `extensions/chrome/tests/goalUtils.test.cjs`, `extensions/chrome/tests/modelCapabilityTest.test.cjs`, `extensions/chrome/tests/modelIntelligence.test.cjs`, `extensions/chrome/tests/projectUtils.test.cjs`, `extensions/chrome/tests/providerEndpoint.test.cjs`, `extensions/chrome/tests/providerOriginPermission.test.cjs`, `extensions/chrome/tests/providerRouter.test.cjs` |
| `ffdfcc20c9` | Add opt-in free-tier provider discovery | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-SBOM.spdx.json`, `artifacts/Trust5-Chrome-Extension-Test.zip`, `docs/INTEGRATION_TEST_MATRIX.md`, `docs/POWERFUL_ASSISTANT_ROADMAP.md`, `extensions/chrome/src/options/FreeApiDirectory.css`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/src/services/ai/freeApiDirectory.cjs`, `extensions/chrome/tests/freeApiDirectory.test.cjs` |
| `80d81d74f6` | Request exact host access for provider connections | mixed net delta | `artifacts/Trust5-Chrome-Extension-Test.zip`, `docs/INTEGRATION_TEST_MATRIX.md`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/src/options/providerOriginPermission.cjs`, `extensions/chrome/tests/providerOriginPermission.test.cjs` |
| `991e4c0d6f` | Diagnose cross-platform build differences in CI | retained/integrated: touched files differ from main at HEAD | `.github/workflows/chrome-build.yml`, `.github/workflows/cross-platform-reproducibility.yml`, `docs/INTEGRATION_TEST_MATRIX.md`, `extensions/chrome/scripts/compareBuildArtifacts.cjs`, `extensions/chrome/tests/buildArtifactComparison.test.cjs` |
| `10379db297` | Add cross-platform reproducibility and evaluation harnesses | retained/integrated: touched files differ from main at HEAD | `.github/workflows/chrome-build.yml`, `.github/workflows/cross-platform-reproducibility.yml`, `artifacts/Trust5-Chrome-Extension-SBOM.spdx.json`, `artifacts/Trust5-Chrome-Extension-Test.zip`, `docs/INTEGRATION_TEST_MATRIX.md`, `docs/POWERFUL_ASSISTANT_ROADMAP.md`, `docs/SECURITY_REVIEW_STATUS.md`, `extensions/chrome/package.json`, `extensions/chrome/scripts/compareBuildArtifacts.cjs`, `extensions/chrome/scripts/generateSbom.cjs`, `extensions/chrome/scripts/packageExtension.cjs`, `extensions/chrome/scripts/scoreOfflineEvaluation.cjs`, `extensions/chrome/src/chat/ChatApp.jsx`, `extensions/chrome/src/chat/ChatBox.jsx`, `extensions/chrome/src/chat/ChatStyles.css`, `extensions/chrome/src/chat/UserMessage.jsx`, `extensions/chrome/src/chat/imageAttachmentPolicy.cjs`, `extensions/chrome/src/options/KnowledgeSourceViewer.css`, `extensions/chrome/src/options/KnowledgeSourceViewer.jsx`, `extensions/chrome/src/options/index.js`, `extensions/chrome/src/services/files/knowledgeBase.js`, `extensions/chrome/src/services/files/knowledgeRanking.cjs`, `extensions/chrome/src/services/files/knowledgeSourceView.cjs`, `extensions/chrome/tests/buildArtifactComparison.test.cjs`, `extensions/chrome/tests/fixtures/offline-evaluation.json`, `extensions/chrome/tests/generateSbom.test.cjs`, `extensions/chrome/tests/imageAttachmentPolicy.test.cjs`, `extensions/chrome/tests/knowledgeRanking.test.cjs`, `extensions/chrome/tests/knowledgeSourceView.test.cjs`, `extensions/chrome/tests/offlineEvaluation.test.cjs`, `extensions/chrome/tests/packageExtension.test.cjs` |
| `693291f4bd` | Harden permissions and resumable workflow checks | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip`, `docs/INTEGRATION_TEST_MATRIX.md`, `docs/POWERFUL_ASSISTANT_ROADMAP.md`, `docs/SECURITY_THREAT_MODEL.md`, `extensions/chrome/package.json`, `extensions/chrome/scripts/localSmokeTest.cjs`, `extensions/chrome/src/background/mainBackground.js`, `extensions/chrome/src/background/siteAccess.cjs`, `extensions/chrome/src/services/ai/README.md`, `extensions/chrome/src/services/ai/openAiResponses.cjs`, `extensions/chrome/src/services/ai/providerRouter.js`, `extensions/chrome/src/services/files/documentIngestion.js`, `extensions/chrome/tests/documentIngestion.test.cjs`, `extensions/chrome/tests/localSmokeTest.test.cjs`, `extensions/chrome/tests/openAiResponses.test.cjs`, `extensions/chrome/tests/providerRouter.test.cjs`, `extensions/chrome/tests/siteAccess.test.cjs`, `tools/companion/companion.cjs`, `tools/companion/companion.test.cjs` |
| `abe517439a` | Use TrustFive website logo in assistant header | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/images/trustfive-logo.png`, `extensions/chrome/src/chat/ChatApp.css`, `extensions/chrome/src/chat/ChatApp.jsx` |
| `da344d4188` | Support approved MCP calls in Responses mode | retained/integrated: touched files differ from main at HEAD | `README.md`, `artifacts/Trust5-Chrome-Extension-Test.zip`, `docs/POWERFUL_ASSISTANT_ROADMAP.md`, `extensions/chrome/src/services/ai/openAiResponses.cjs`, `extensions/chrome/src/services/ai/providerRouter.js`, `extensions/chrome/tests/openAiResponses.test.cjs`, `extensions/chrome/tests/providerRouter.test.cjs` |
| `a9bb6aeb6c` | Request per-site browser access on demand | retained/integrated: touched files differ from main at HEAD | `README.md`, `artifacts/Trust5-Chrome-Extension-Test.zip`, `docs/POWERFUL_ASSISTANT_ROADMAP.md`, `extensions/chrome/manifest.json`, `extensions/chrome/src/background/agent/state.js`, `extensions/chrome/src/background/debuggerActions.js`, `extensions/chrome/src/background/mainBackground.js`, `extensions/chrome/src/background/siteAccess.cjs`, `extensions/chrome/src/chat/ChatApp.jsx`, `extensions/chrome/src/copilot/copilotElementsHandler.js`, `extensions/chrome/src/copilot/copilotManager.js`, `extensions/chrome/src/index.js`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/tests/siteAccess.test.cjs` |
| `3a9bd27bbb` | Derive routing from provider capabilities and gate production audit | retained/integrated: touched files differ from main at HEAD | `.github/workflows/chrome-build.yml`, `README.md`, `artifacts/Trust5-Chrome-Extension-Test.zip`, `docs/POWERFUL_ASSISTANT_ROADMAP.md`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/src/services/ai/providerCapabilities.cjs`, `extensions/chrome/src/services/ai/providerRouter.js`, `extensions/chrome/tests/providerCapabilities.test.cjs`, `extensions/chrome/tests/providerRouter.test.cjs` |
| `c9c642cf8b` | Automate installable extension packaging and branch CI | retained/integrated: touched files differ from main at HEAD | `.github/workflows/chrome-build.yml`, `README.md`, `artifacts/Trust5-Chrome-Extension-Test.zip`, `docs/POWERFUL_ASSISTANT_ROADMAP.md`, `extensions/chrome/package.json`, `extensions/chrome/scripts/packageExtension.cjs`, `extensions/chrome/tests/packageExtension.test.cjs` |
| `d5711826db` | Package extension ZIP with manifest at archive root | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip` |
| `227ceaabaf` | Discover OpenAI Responses specs from API documents | retained/integrated: touched files differ from main at HEAD | `README.md`, `artifacts/Trust5-Chrome-Extension-Test.zip`, `docs/POWERFUL_ASSISTANT_ROADMAP.md`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/src/services/ai/openApiDiscovery.cjs`, `extensions/chrome/tests/openApiDiscovery.test.cjs` |
| `8a094f672a` | Add scoped GitHub spec discovery and local evidence panel | retained/integrated: touched files differ from main at HEAD | `README.md`, `artifacts/Trust5-Chrome-Extension-Test.zip`, `docs/POWERFUL_ASSISTANT_ROADMAP.md`, `extensions/chrome/src/chat/ChatApp.jsx`, `extensions/chrome/src/chat/ChatStyles.css`, `extensions/chrome/src/chat/UserMessage.jsx`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/src/services/ai/githubApiDiscovery.cjs`, `extensions/chrome/tests/githubApiDiscovery.test.cjs` |
| `60536aee0a` | Add Responses API adapter and harden knowledge sources | retained/integrated: touched files differ from main at HEAD | `README.md`, `artifacts/Trust5-Chrome-Extension-Test.zip`, `docs/POWERFUL_ASSISTANT_ROADMAP.md`, `extensions/chrome/src/options/Options.css`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/src/services/ai/README.md`, `extensions/chrome/src/services/ai/openAiResponses.cjs`, `extensions/chrome/src/services/ai/openApiDiscovery.cjs`, `extensions/chrome/src/services/ai/providerRouter.js`, `extensions/chrome/src/services/files/knowledgeBase.js`, `extensions/chrome/src/services/files/knowledgeChunking.cjs`, `extensions/chrome/src/services/files/knowledgeProvenance.cjs`, `extensions/chrome/tests/knowledgeChunking.test.cjs`, `extensions/chrome/tests/knowledgeProvenance.test.cjs`, `extensions/chrome/tests/openAiResponses.test.cjs`, `extensions/chrome/tests/openApiDiscovery.test.cjs`, `extensions/chrome/tests/providerRouter.test.cjs` |
| `793aba2a7f` | Add provider capability metadata to model profiles | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/options/Options.css`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/src/services/ai/providerCapabilities.cjs`, `extensions/chrome/tests/providerCapabilities.test.cjs` |
| `d309c4154a` | Document Trust5 capability roadmap and code review | retained/integrated: touched files differ from main at HEAD | `README.md`, `docs/POWERFUL_ASSISTANT_ROADMAP.md` |
| `ac8428062b` | Add OVHcloud provider and safe OpenAPI discovery | retained/integrated: touched files differ from main at HEAD | `README.md`, `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/chat/ChatApp.jsx`, `extensions/chrome/src/chat/ChatBox.jsx`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/src/services/ai/openApiDiscovery.cjs`, `extensions/chrome/src/services/ai/providerReadiness.cjs`, `extensions/chrome/src/services/ai/providerRouter.js`, `extensions/chrome/src/services/storage/schema.js`, `extensions/chrome/tests/openApiDiscovery.test.cjs`, `extensions/chrome/tests/providerReadiness.test.cjs`, `extensions/chrome/tests/providerRouter.test.cjs`, `extensions/chrome/tests/storageReliability.test.cjs` |
| `035ccb5fcd` | Add user-authored selectable assistant profiles | retained/integrated: touched files differ from main at HEAD | `README.md`, `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/chat/ChatApp.jsx`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/src/services/storage/schema.js`, `extensions/chrome/src/services/work/agentProfileUtils.cjs`, `extensions/chrome/tests/agentProfileUtils.test.cjs`, `extensions/chrome/tests/storageReliability.test.cjs` |
| `045969f7c0` | Add offline OCR and spreadsheet chart summaries | retained/integrated: touched files differ from main at HEAD | `README.md`, `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/services/files/documentIngestion.js`, `extensions/chrome/tests/documentIngestion.test.cjs` |
| `536ca7460d` | Add offline English OCR for scanned PDFs | retained/integrated: touched files differ from main at HEAD | `README.md`, `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/manifest.json`, `extensions/chrome/package-lock.json`, `extensions/chrome/package.json`, `extensions/chrome/src/services/files/documentIngestion.js`, `extensions/chrome/tests/documentIngestion.test.cjs`, `extensions/chrome/webpack.config.js` |
| `774a0d301c` | Fix selectable PDF text extraction | retained/integrated: touched files differ from main at HEAD | `README.md`, `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/services/files/documentIngestion.js`, `extensions/chrome/tests/documentIngestion.test.cjs` |
| `8e74466185` | Add local chat search export and retention controls | retained/integrated: touched files differ from main at HEAD | `README.md`, `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/options/Options.css`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/src/services/storage/schema.js`, `extensions/chrome/src/services/work/chatHistory.cjs`, `extensions/chrome/tests/chatHistory.test.cjs`, `extensions/chrome/tests/storageReliability.test.cjs` |
| `82957fc22c` | Discover LM Studio servers on ports 1234 and 1235 | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/options/Options.jsx` |
| `7a96c50008` | Improve local server diagnostics and model discovery | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/src/services/ai/providerRouter.js`, `extensions/chrome/tests/providerRouter.test.cjs` |
| `5a8777e2d7` | Complete model profile controls and local removal | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/chat/ChatApp.jsx`, `extensions/chrome/src/options/Options.jsx` |
| `3e90b0fbc0` | Add per-profile tests and Ollama model removal | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/options/Options.css`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/src/services/ai/providerRouter.js`, `extensions/chrome/tests/providerRouter.test.cjs`, `extensions/chrome/tests/storageReliability.test.cjs` |
| `4c96405eb4` | Add selectable saved model connection profiles | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/options/Options.css`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/src/services/ai/providerRouter.js`, `extensions/chrome/src/services/storage/schema.js`, `extensions/chrome/tests/providerRouter.test.cjs` |
| `965eeaa7e2` | Restore provider dropdown and add OpenCode Zen | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/options/Options.css`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/src/services/ai/providerRouter.js`, `extensions/chrome/src/services/storage/schema.js`, `extensions/chrome/tests/providerRouter.test.cjs` |
| `b6f03a71dd` | Add saved provider cards and improve auth diagnostics | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/options/Options.css`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/src/services/ai/providerRouter.js`, `extensions/chrome/src/services/storage/schema.js`, `extensions/chrome/tests/providerRouter.test.cjs` |
| `87b2e080e0` | Handle Ollama origin rejection across requests | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/services/ai/providerRouter.js` |
| `1e3811931b` | Explain Ollama 403 origin blocking | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/services/ai/providerRouter.js`, `extensions/chrome/tests/providerRouter.test.cjs` |
| `c1290d5270` | Fix provider settings schema for local models | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/services/storage/schema.js`, `extensions/chrome/tests/storageReliability.test.cjs` |
| `b0162b9b08` | Improve local model auto-detection feedback | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/options/Options.jsx` |
| `5277cebbd6` | Group API credentials with provider models | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/options/Options.css`, `extensions/chrome/src/options/Options.jsx` |
| `ae47895407` | Add opt-in local growth journal | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/chat/ChatApp.jsx`, `extensions/chrome/src/options/Options.css`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/src/services/storage/schema.js`, `extensions/chrome/src/services/work/growthInsights.cjs`, `extensions/chrome/tests/growthInsights.test.cjs` |
| `591b35fbad` | Refresh extension test ZIP | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip` |
| `1d00b09290` | Add composer prompt shortcuts and history | retained/integrated: touched files differ from main at HEAD | `extensions/chrome/src/chat/ChatBox.css`, `extensions/chrome/src/chat/ChatBox.jsx` |
| `f3abd150ab` | Place Arena API key beside provider model | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/options/Options.jsx` |
| `09f4a28f99` | Improve provider API error diagnostics | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/services/ai/providerRouter.js`, `extensions/chrome/tests/providerRouter.test.cjs` |
| `a23b90d8d9` | Toggle settings tab from chat cog | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/chat/ChatApp.jsx` |
| `458f59f935` | Add user-managed reusable assistant skills | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/chat/ChatApp.css`, `extensions/chrome/src/chat/ChatApp.jsx`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/src/services/storage/schema.js` |
| `e3d1e6d557` | Add approved MCP model tools and settings navigation | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/background/agent/communication/agentListeners.js`, `extensions/chrome/src/background/agent/communication/trust5Chat.js`, `extensions/chrome/src/chat/ChatApp.css`, `extensions/chrome/src/chat/ChatApp.jsx`, `extensions/chrome/src/options/Options.css`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/src/services/ai/providerRouter.js`, `extensions/chrome/src/services/work/MCP.md`, `extensions/chrome/tests/providerRouter.test.cjs` |
| `75a451e344` | Add user-approved MCP server tools | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/options/Options.css`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/src/services/storage/schema.js`, `extensions/chrome/src/services/work/MCP.md`, `extensions/chrome/src/services/work/README.md`, `extensions/chrome/src/services/work/mcpClient.js`, `extensions/chrome/tests/mcpClient.test.cjs` |
| `5db0080bfc` | Add user-reviewed workflows and scheduled reminders | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/manifest.json`, `extensions/chrome/src/background/mainBackground.js`, `extensions/chrome/src/chat/ChatBox.jsx`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/src/services/storage/schema.js`, `extensions/chrome/src/services/work/README.md`, `extensions/chrome/src/services/work/reminderScheduler.js`, `extensions/chrome/tests/reminderScheduler.test.cjs` |
| `6db58b7bba` | Add Arena API provider preset | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/chat/ChatApp.jsx`, `extensions/chrome/src/options/Options.css`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/src/services/ai/README.md`, `extensions/chrome/src/services/ai/providerRouter.js`, `extensions/chrome/src/services/storage/schema.js`, `extensions/chrome/tests/providerRouter.test.cjs` |
| `0b478f309c` | Add local assistant setup diagnostics | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/options/Options.css`, `extensions/chrome/src/options/Options.jsx` |
| `169190a3da` | Add inspectable local memory controls | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/options/Options.css`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/src/services/memory/memoryStore.js` |
| `2a00089fcb` | Expand provider and voice integrations | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/chat/ChatApp.jsx`, `extensions/chrome/src/chat/ChatBox.jsx`, `extensions/chrome/src/options/Options.css`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/src/services/ai/README.md`, `extensions/chrome/src/services/ai/providerRouter.js`, `extensions/chrome/src/services/storage/schema.js`, `extensions/chrome/src/services/voice/voiceManager.js`, `extensions/chrome/tests/providerRouter.test.cjs`, `extensions/chrome/tests/voiceManager.test.cjs` |
| `3c80fe9f7d` | Add bounded local agent team mode | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/chat/ChatBox.css`, `extensions/chrome/src/chat/ChatBox.jsx`, `extensions/chrome/src/services/work/companionClient.js`, `tools/companion/README.md`, `tools/companion/companion.cjs`, `tools/companion/companion.test.cjs` |
| `61edb49db9` | Simplify chat composer with dropdown tools | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/chat/ChatBox.css`, `extensions/chrome/src/chat/ChatBox.jsx` |
| `660099296d` | Package extension ZIP with manifest at archive root | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip` |
| `c5ce4dfc88` | Polish Trust5 extension and expand safe settings | retained/integrated: touched files differ from main at HEAD | `artifacts/Trust5-Chrome-Extension-Test.zip`, `extensions/chrome/src/background/agent/CUAgent.js`, `extensions/chrome/src/background/agent/agentSafety.cjs`, `extensions/chrome/src/chat/ChatApp.css`, `extensions/chrome/src/options/Options.css`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/src/services/storage/schema.js`, `extensions/chrome/tests/providerUtils.test.cjs`, `tools/companion/companion.cjs`, `tools/companion/companion.test.cjs` |
| `340668a33b` | Add Z.ai, one-frame vision, and companion chat results | retained/integrated: touched files differ from main at HEAD | `README.md`, `extensions/chrome/package.json`, `extensions/chrome/src/chat/ChatApp.css`, `extensions/chrome/src/chat/ChatApp.jsx`, `extensions/chrome/src/chat/ChatBox.css`, `extensions/chrome/src/chat/ChatBox.jsx`, `extensions/chrome/src/chat/ChatStyles.css`, `extensions/chrome/src/chat/UserMessage.jsx`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/src/services/ai/README.md`, `extensions/chrome/src/services/ai/providerRouter.js`, `extensions/chrome/src/services/storage/schema.js`, `extensions/chrome/tests/providerRouter.test.cjs`, `tools/companion/README.md`, `tools/companion/companion.cjs`, `tools/companion/companionHttp.test.cjs` |
| `72989b3302` | Build safer agent approvals and paired local task runtime | retained/integrated: touched files differ from main at HEAD | `README.md`, `extensions/chrome/package.json`, `extensions/chrome/src/background/agent/CUAgent.js`, `extensions/chrome/src/background/agent/actions.js`, `extensions/chrome/src/background/agent/agentSafety.cjs`, `extensions/chrome/src/background/agent/communication/agentCommunication.js`, `extensions/chrome/src/background/agent/communication/agentListeners.js`, `extensions/chrome/src/background/agent/communication/trust5Chat.js`, `extensions/chrome/src/background/agent/policy/policyEngine.js`, `extensions/chrome/src/background/agent/trajectoryManager.js`, `extensions/chrome/src/background/debuggerActions.js`, `extensions/chrome/src/chat/ChatApp.css`, `extensions/chrome/src/chat/ChatApp.jsx`, `extensions/chrome/src/chat/ChatBox.css`, `extensions/chrome/src/chat/ChatBox.jsx`, `extensions/chrome/src/copilot/EnvironmentDataHandler.js`, `extensions/chrome/src/copilot/copilotManager.js`, `extensions/chrome/src/options/Options.jsx`, `extensions/chrome/src/services/ai/providerRouter.js`, `extensions/chrome/src/services/storage/base.js`, `extensions/chrome/src/services/storage/schema.js`, `extensions/chrome/src/services/work/companionClient.js`, `extensions/chrome/src/services/work/workQueueUtils.cjs`, `extensions/chrome/tests/providerRouter.test.cjs`, `extensions/chrome/tests/providerUtils.test.cjs`, `extensions/chrome/tests/storageReliability.test.cjs`, `extensions/chrome/tests/trust5Chat.test.cjs`, `tools/companion/README.md`, `tools/companion/companion.cjs`, `tools/companion/companion.test.cjs` |

## File-level net delta inventory vs main


| Status | Path |
|---|---|
| `A` | `.gitattributes` |
| `M` | `.github/workflows/chrome-build.yml` |
| `A` | `.github/workflows/cross-platform-reproducibility.yml` |
| `A` | `.github/workflows/trust5-builder.yml` |
| `M` | `README.md` |
| `A` | `artifacts/Trust5-Chrome-Extension-SBOM.spdx.json` |
| `A` | `artifacts/Trust5-Chrome-Extension-Test.zip` |
| `A` | `artifacts/Trust5-Chrome-Extension.zip` |
| `A` | `artifacts/Trust5-Local-Companion.zip` |
| `A` | `artifacts/Trust5-Platform-Companion-Windows.zip` |
| `A` | `docs/FEATURE_PARITY.md` |
| `A` | `docs/INSTALL_WINDOWS.md` |
| `A` | `docs/INTEGRATION_TEST_MATRIX.md` |
| `A` | `docs/PLATFORM_COMPLETION_BACKLOG.md` |
| `A` | `docs/PLATFORM_INVENTORY.md` |
| `A` | `docs/POWERFUL_ASSISTANT_ROADMAP.md` |
| `A` | `docs/SECURITY_REVIEW_STATUS.md` |
| `A` | `docs/SECURITY_THREAT_MODEL.md` |
| `A` | `docs/TRUST5_ASSISTANT_PRODUCT_ROADMAP.md` |
| `A` | `docs/V099_INTEGRATION_AUDIT.md` |
| `M` | `docs/companion-api-contract.md` |
| `A` | `docs/engineering/INTEGRATION-CHECKPOINT-2026-12-18.md` |
| `A` | `docs/features/PC-SYSTEM-SCANNER.md` |
| `A` | `extensions/chrome/images/trustfive-logo.png` |
| `M` | `extensions/chrome/manifest.json` |
| `M` | `extensions/chrome/package-lock.json` |
| `M` | `extensions/chrome/package.json` |
| `A` | `extensions/chrome/scripts/compareBuildArtifacts.cjs` |
| `A` | `extensions/chrome/scripts/generateSbom.cjs` |
| `A` | `extensions/chrome/scripts/localSmokeTest.cjs` |
| `A` | `extensions/chrome/scripts/packageExtension.cjs` |
| `A` | `extensions/chrome/scripts/scoreOfflineEvaluation.cjs` |
| `M` | `extensions/chrome/src/background/agent/CUAgent.js` |
| `M` | `extensions/chrome/src/background/agent/actions.js` |
| `M` | `extensions/chrome/src/background/agent/agentSafety.cjs` |
| `M` | `extensions/chrome/src/background/agent/communication/agentCommunication.js` |
| `M` | `extensions/chrome/src/background/agent/communication/agentListeners.js` |
| `M` | `extensions/chrome/src/background/agent/communication/trust5Chat.js` |
| `A` | `extensions/chrome/src/background/agent/pageMap.js` |
| `M` | `extensions/chrome/src/background/agent/policy/llm.js` |
| `M` | `extensions/chrome/src/background/agent/policy/policyEngine.js` |
| `M` | `extensions/chrome/src/background/agent/policy/prompts.js` |
| `M` | `extensions/chrome/src/background/agent/state.js` |
| `M` | `extensions/chrome/src/background/agent/trajectoryManager.js` |
| `M` | `extensions/chrome/src/background/debuggerActions.js` |
| `M` | `extensions/chrome/src/background/mainBackground.js` |
| `A` | `extensions/chrome/src/background/siteAccess.cjs` |
| `M` | `extensions/chrome/src/chat/ChatApp.css` |
| `M` | `extensions/chrome/src/chat/ChatApp.jsx` |
| `M` | `extensions/chrome/src/chat/ChatBox.css` |
| `M` | `extensions/chrome/src/chat/ChatBox.jsx` |
| `M` | `extensions/chrome/src/chat/ChatStyles.css` |
| `M` | `extensions/chrome/src/chat/IntroTitle.css` |
| `M` | `extensions/chrome/src/chat/IntroTitle.jsx` |
| `M` | `extensions/chrome/src/chat/SidekickMessage.jsx` |
| `M` | `extensions/chrome/src/chat/UserMessage.jsx` |
| `A` | `extensions/chrome/src/chat/imageAttachmentPolicy.cjs` |
| `M` | `extensions/chrome/src/copilot/EnvironmentDataHandler.js` |
| `M` | `extensions/chrome/src/copilot/copilotElementsHandler.js` |
| `M` | `extensions/chrome/src/copilot/copilotManager.js` |
| `M` | `extensions/chrome/src/index.js` |
| `A` | `extensions/chrome/src/options/FreeApiDirectory.css` |
| `A` | `extensions/chrome/src/options/KnowledgeSourceViewer.css` |
| `A` | `extensions/chrome/src/options/KnowledgeSourceViewer.jsx` |
| `M` | `extensions/chrome/src/options/Options.css` |
| `M` | `extensions/chrome/src/options/Options.jsx` |
| `A` | `extensions/chrome/src/options/ScoutPanel.css` |
| `A` | `extensions/chrome/src/options/ScoutPanel.jsx` |
| `A` | `extensions/chrome/src/options/SystemScannerPanel.css` |
| `A` | `extensions/chrome/src/options/SystemScannerPanel.jsx` |
| `M` | `extensions/chrome/src/options/index.js` |
| `M` | `extensions/chrome/src/services/ai/README.md` |
| `A` | `extensions/chrome/src/services/ai/chatRequestUtils.cjs` |
| `A` | `extensions/chrome/src/services/ai/freeApiDirectory.cjs` |
| `A` | `extensions/chrome/src/services/ai/githubApiDiscovery.cjs` |
| `A` | `extensions/chrome/src/services/ai/imagePayloads.cjs` |
| `A` | `extensions/chrome/src/services/ai/modelCapabilityTest.cjs` |
| `A` | `extensions/chrome/src/services/ai/modelIntelligence.cjs` |
| `A` | `extensions/chrome/src/services/ai/modelProfiles.cjs` |
| `A` | `extensions/chrome/src/services/ai/openAiResponses.cjs` |
| `A` | `extensions/chrome/src/services/ai/openApiDiscovery.cjs` |
| `A` | `extensions/chrome/src/services/ai/providerCapabilities.cjs` |
| `A` | `extensions/chrome/src/services/ai/providerCatalog.cjs` |
| `A` | `extensions/chrome/src/services/ai/providerEndpoint.cjs` |
| `A` | `extensions/chrome/src/services/ai/providerOriginPermission.cjs` |
| `A` | `extensions/chrome/src/services/ai/providerReadiness.cjs` |
| `M` | `extensions/chrome/src/services/ai/providerRouter.js` |
| `A` | `extensions/chrome/src/services/ai/scoutUtils.cjs` |
| `A` | `extensions/chrome/src/services/connectors/connectorStore.js` |
| `A` | `extensions/chrome/src/services/connectors/connectorUtils.cjs` |
| `A` | `extensions/chrome/src/services/files/documentArchiveUtils.cjs` |
| `M` | `extensions/chrome/src/services/files/documentIngestion.js` |
| `A` | `extensions/chrome/src/services/files/knowledgeArchive.cjs` |
| `M` | `extensions/chrome/src/services/files/knowledgeBase.js` |
| `A` | `extensions/chrome/src/services/files/knowledgeChunking.cjs` |
| `A` | `extensions/chrome/src/services/files/knowledgeProvenance.cjs` |
| `A` | `extensions/chrome/src/services/files/knowledgeRanking.cjs` |
| `A` | `extensions/chrome/src/services/files/knowledgeSourceView.cjs` |
| `A` | `extensions/chrome/src/services/goal/goalStore.js` |
| `A` | `extensions/chrome/src/services/goal/goalUtils.cjs` |
| `M` | `extensions/chrome/src/services/memory/memoryStore.js` |
| `M` | `extensions/chrome/src/services/memory/memoryUtils.cjs` |
| `A` | `extensions/chrome/src/services/projects/projectStore.js` |
| `A` | `extensions/chrome/src/services/projects/projectUtils.cjs` |
| `M` | `extensions/chrome/src/services/security/encryption.js` |
| `M` | `extensions/chrome/src/services/storage/base.js` |
| `A` | `extensions/chrome/src/services/storage/chatHistoryUtils.cjs` |
| `A` | `extensions/chrome/src/services/storage/chromeStorageUtils.cjs` |
| `A` | `extensions/chrome/src/services/storage/profileBackupUtils.cjs` |
| `A` | `extensions/chrome/src/services/storage/profileSync.cjs` |
| `M` | `extensions/chrome/src/services/storage/schema.js` |
| `A` | `extensions/chrome/src/services/updates/downloadVerifier.cjs` |
| `A` | `extensions/chrome/src/services/updates/releaseFeed.cjs` |
| `A` | `extensions/chrome/src/services/updates/updateChecks.js` |
| `M` | `extensions/chrome/src/services/voice/liveVoiceClient.js` |
| `M` | `extensions/chrome/src/services/voice/voiceManager.js` |
| `M` | `extensions/chrome/src/services/voice/voiceUtils.cjs` |
| `A` | `extensions/chrome/src/services/work/MCP.md` |
| `A` | `extensions/chrome/src/services/work/README.md` |
| `A` | `extensions/chrome/src/services/work/agentProfileUtils.cjs` |
| `A` | `extensions/chrome/src/services/work/chatHistory.cjs` |
| `A` | `extensions/chrome/src/services/work/companionClient.js` |
| `A` | `extensions/chrome/src/services/work/companionPermission.cjs` |
| `A` | `extensions/chrome/src/services/work/companionProtocol.cjs` |
| `A` | `extensions/chrome/src/services/work/growthInsights.cjs` |
| `A` | `extensions/chrome/src/services/work/mcpClient.js` |
| `A` | `extensions/chrome/src/services/work/reminderScheduler.js` |
| `M` | `extensions/chrome/src/services/work/workQueueUtils.cjs` |
| `A` | `extensions/chrome/tests/agentProfileUtils.test.cjs` |
| `A` | `extensions/chrome/tests/buildArtifactComparison.test.cjs` |
| `A` | `extensions/chrome/tests/chatHistory.test.cjs` |
| `A` | `extensions/chrome/tests/chatHistoryUtils.test.cjs` |
| `A` | `extensions/chrome/tests/chatRequestUtils.test.cjs` |
| `A` | `extensions/chrome/tests/chromeStorageUtils.test.cjs` |
| `A` | `extensions/chrome/tests/companionPermission.test.cjs` |
| `A` | `extensions/chrome/tests/companionProtocol.test.cjs` |
| `A` | `extensions/chrome/tests/connectorUtils.test.cjs` |
| `A` | `extensions/chrome/tests/documentArchiveUtils.test.cjs` |
| `A` | `extensions/chrome/tests/documentIngestion.test.cjs` |
| `A` | `extensions/chrome/tests/downloadVerifier.test.cjs` |
| `A` | `extensions/chrome/tests/fixtures/offline-evaluation.json` |
| `A` | `extensions/chrome/tests/freeApiDirectory.test.cjs` |
| `A` | `extensions/chrome/tests/generateSbom.test.cjs` |
| `A` | `extensions/chrome/tests/githubApiDiscovery.test.cjs` |
| `A` | `extensions/chrome/tests/goalUtils.test.cjs` |
| `A` | `extensions/chrome/tests/growthInsights.test.cjs` |
| `A` | `extensions/chrome/tests/imageAttachmentPolicy.test.cjs` |
| `A` | `extensions/chrome/tests/imagePayloads.test.cjs` |
| `A` | `extensions/chrome/tests/knowledgeArchive.test.cjs` |
| `A` | `extensions/chrome/tests/knowledgeChunking.test.cjs` |
| `A` | `extensions/chrome/tests/knowledgeProvenance.test.cjs` |
| `A` | `extensions/chrome/tests/knowledgeRanking.test.cjs` |
| `A` | `extensions/chrome/tests/knowledgeSourceView.test.cjs` |
| `A` | `extensions/chrome/tests/localSmokeTest.test.cjs` |
| `A` | `extensions/chrome/tests/mcpClient.test.cjs` |
| `A` | `extensions/chrome/tests/memoryUtils.test.cjs` |
| `A` | `extensions/chrome/tests/modelCapabilityTest.test.cjs` |
| `A` | `extensions/chrome/tests/modelIntelligence.test.cjs` |
| `A` | `extensions/chrome/tests/modelProfiles.test.cjs` |
| `A` | `extensions/chrome/tests/offlineEvaluation.test.cjs` |
| `A` | `extensions/chrome/tests/openAiResponses.test.cjs` |
| `A` | `extensions/chrome/tests/openApiDiscovery.test.cjs` |
| `A` | `extensions/chrome/tests/packageExtension.test.cjs` |
| `A` | `extensions/chrome/tests/profileBackupUtils.test.cjs` |
| `A` | `extensions/chrome/tests/profileSync.test.cjs` |
| `A` | `extensions/chrome/tests/projectUtils.test.cjs` |
| `A` | `extensions/chrome/tests/providerCapabilities.test.cjs` |
| `A` | `extensions/chrome/tests/providerEndpoint.test.cjs` |
| `A` | `extensions/chrome/tests/providerOriginPermission.test.cjs` |
| `A` | `extensions/chrome/tests/providerReadiness.test.cjs` |
| `A` | `extensions/chrome/tests/providerRouter.test.cjs` |
| `M` | `extensions/chrome/tests/providerUtils.test.cjs` |
| `A` | `extensions/chrome/tests/releaseFeed.test.cjs` |
| `A` | `extensions/chrome/tests/reminderScheduler.test.cjs` |
| `A` | `extensions/chrome/tests/scoutUtils.test.cjs` |
| `A` | `extensions/chrome/tests/settingsSchema.test.cjs` |
| `A` | `extensions/chrome/tests/siteAccess.test.cjs` |
| `A` | `extensions/chrome/tests/storageReliability.test.cjs` |
| `A` | `extensions/chrome/tests/trust5Chat.test.cjs` |
| `A` | `extensions/chrome/tests/voiceManager.test.cjs` |
| `A` | `extensions/chrome/tests/voiceUtils.test.cjs` |
| `M` | `extensions/chrome/tests/workQueue.test.cjs` |
| `M` | `extensions/chrome/webpack.config.js` |
| `A` | `tools/companion/INSTALL_WINDOWS.md` |
| `A` | `tools/companion/README.md` |
| `A` | `tools/companion/companion.cjs` |
| `A` | `tools/companion/companion.test.cjs` |
| `A` | `tools/companion/companionHttp.test.cjs` |
| `A` | `tools/companion/hostDiagnostics.cjs` |
| `A` | `tools/companion/hostDiagnostics.test.cjs` |
| `A` | `tools/companion/workspaceManager.cjs` |
| `A` | `tools/companion/workspaceManager.test.cjs` |
| `A` | `tools/github-builder/README.md` |
| `A` | `tools/github-builder/agent.mjs` |
| `A` | `tools/github-builder/policy.mjs` |
| `A` | `tools/github-builder/policy.test.mjs` |
| `M` | `tools/live-voice-server/README.md` |
| `A` | `tools/live-voice-server/auth.cjs` |
| `A` | `tools/live-voice-server/auth.test.cjs` |
| `M` | `tools/live-voice-server/server.mjs` |
| `M` | `tools/trust5-companion/README.md` |
| `M` | `tools/trust5-companion/install-startup.ps1` |
| `A` | `tools/trust5-companion/package-lock.json` |
| `M` | `tools/trust5-companion/package.json` |
| `A` | `tools/trust5-companion/packageWindowsBundle.cjs` |
| `A` | `tools/trust5-companion/packageWindowsBundle.test.cjs` |
| `A` | `tools/trust5-companion/src/desktopControl.js` |
| `A` | `tools/trust5-companion/src/desktopControl.test.cjs` |
| `A` | `tools/trust5-companion/src/portableVault.cjs` |
| `A` | `tools/trust5-companion/src/portableVault.test.cjs` |
| `A` | `tools/trust5-companion/src/profileVault.js` |
| `A` | `tools/trust5-companion/src/profileVault.test.cjs` |
| `M` | `tools/trust5-companion/src/server.js` |
| `M` | `tools/trust5-companion/src/server.test.cjs` |
| `M` | `tools/trust5-companion/src/store.js` |
| `M` | `tools/trust5-companion/src/store.test.cjs` |
| `A` | `tools/trust5-companion/src/store.worker.test.cjs` |
| `A` | `tools/trust5-companion/src/systemScan.api.test.cjs` |
| `A` | `tools/trust5-companion/src/systemScan.js` |
| `A` | `tools/trust5-companion/src/systemScan.test.cjs` |
| `A` | `tools/trust5-companion/src/worker.js` |
| `A` | `tools/trust5-companion/src/worker.test.cjs` |
| `A` | `tools/trust5-companion/src/workspace.js` |
| `A` | `tools/trust5-companion/src/workspace.test.cjs` |
| `A` | `tools/trust5-companion/src/workspaceChanges.js` |
| `A` | `tools/trust5-companion/src/workspaceChanges.test.cjs` |
| `M` | `tools/trust5-companion/uninstall-startup.ps1` |

## Classification summary

- **Retain:** branch-only work still contributing to the net tree delta, subject to semantic review. Preserve uncommitted work separately.
- **Port from main:** none by ancestry; main has no commits absent from HEAD.
- **Superseded:** commits whose touched paths have no net delta vs main; this does not mean the commit had no effect in other paths.
- **Duplicated:** this mechanical comparison cannot establish semantic duplication; repeated paths/topics are candidates for review, not proof.

This is a reproducible file-level first pass, not a line-by-line semantic audit. No cherry-picks or branch changes were performed.

## Duplicate and overlap signals

- Exact duplicate textual commit patches by `git patch-id --stable`: **none detected** among the 74 first-parent Arena-only commits.
- This check does not detect semantically equivalent implementations and does not fully compare binary archives.
- The most frequently touched paths are generated ZIP snapshots (`artifacts/Trust5-Chrome-Extension-Test.zip`, 51 commits; `artifacts/Trust5-Chrome-Extension.zip`, 9 commits) and evolving integration files (`Options.jsx`, 41; `storage/schema.js`, 21; `providerRouter.js`, 20; `providerRouter.test.cjs`, 19; `ChatApp.jsx`, 18; `Options.css`, 17; `ChatBox.jsx`, 16; `README.md`, 16). These repeated changes are not duplicates by themselves. The ZIP histories should be reviewed against the current source-build artifact policy; generated binaries are likely candidates for removal from future source commits, but no tracked artifacts were removed.

## Other locally available refs checked

Local refs at audit time: `main`, `origin/main`, `origin/arena/7c0ab763-trust5-ai`, and `origin/pr-23` (plus `origin/HEAD`). The `origin/pr-23` history is an ancestor of the current Arena HEAD (`git rev-list origin/pr-23...HEAD` reports 0 left-only and 217 right-only commits); relative to `main`, it has 110 reachable commits and no main-only commits. Its intelligent model-routing/Ollama privacy work is therefore already present in the current Arena ancestry; there was no separate cherry-pick/port performed. No other local feature/development branch refs were available to inspect. Remote branches not fetched into local refs were not exhaustively enumerated.
