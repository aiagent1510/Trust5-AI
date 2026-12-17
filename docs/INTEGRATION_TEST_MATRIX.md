# Trust5 integration test matrix

This matrix distinguishes deterministic automated checks from manual/live verification. Passing a mock test does not prove a provider, browser, local server, or operating system works in production.

| Area | Automated coverage | Manual/live status | Next validation |
|---|---|---|---|
| Chrome MV3 package | Production webpack build; ZIP integrity; root `manifest.json` and bundle paths | Not run in Chrome during this coding session | Load unpacked and install ZIP in supported Chrome; inspect permissions and service-worker console |
| Site permissions | Unit tests for HTTP(S)-only origins, allowlist decisions, revoked permissions, active tabs, navigation/panel-close wiring | Not run in a real browser | Grant one origin, navigate same and cross-origin, revoke in Chrome controls, edit allowlist, close/reopen panel; verify debugger detach and UI state |
| OpenAI Responses MCP | Mocked SSE tests for approved, denied, cancelled, multiple, truncated, duplicate/missing-ID and oversized calls | No live API request | Test only with a user-supplied development account and non-destructive MCP fixture; confirm per-call dialog and cancellation |
| Other model adapters | Deterministic request/response and error mocks for implemented adapters | No cloud provider live tests | Use the explicit `npm run smoke:local` harness only for loopback Ollama/OpenAI-compatible models; never put secrets in CI |
| Ollama | Mocked routing, missing-server diagnostics, CORS guidance and loopback companion worker tests | No live Ollama inference verified | Windows and Linux Chrome tests using user's configured loopback port/model; check actual extension ID in CORS configuration |
| LM Studio | Mocked endpoint routing and connection diagnostics | No live LM Studio inference verified | Verify configured `http://localhost:1235/v1`, CORS, model listing, streaming and shutdown behavior on Windows |
| Documents and knowledge | Unit fixtures for PDF/OCR, workbook charts/formulas, chunk provenance, and citation formatting | No representative user document corpus reviewed | Test large/malformed files, quota exhaustion, mixed success/failure batch, tables, formulas with/without cached results, source evidence usefulness |
| Resumable companion | Mocked local generation, pause/resume/cancel/retry, persisted checkpoints, process restart and recovery tests | No Windows Task Scheduler/live local model run | Test restart while a step is running, user pause/resume, attempt cap, file permissions and loopback-only binding on Windows |
| Release security | Production dependency audit threshold; tests; documented threat model | No independent audit or reproducible-build proof | Generate SBOM, review licenses/transitive dependencies, verify clean-build hashes, perform focused security review |
| Product safety/quality | Regression tests for approval gates, limits, provenance and fail-closed behavior | No broad benchmark yet | Create a small offline adversarial prompt-injection/tool-approval/retrieval corpus and publish known limitations |

## Recording a manual run

For every manual run record the date, OS, Chrome version, extension version/commit, provider/model, relevant non-secret settings, expected result, actual result, and any console/network error. Never paste API keys, MCP bearer tokens, private page contents, or user documents into the report.
