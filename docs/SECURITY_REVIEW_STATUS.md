# Security review status

**Status: internal, code-assisted review only; not an independent security audit.** Updated 2026-12-14. No browser session, Windows host, local inference service, or external provider credentials were available in this coding sandbox. No external party reviewed this change set.

## Checks completed in this workspace

- Regression suite: `npm test` in `extensions/chrome` (129 tests passed before the offline-evaluation scorer additions; rerun after changes).
- Production webpack build, extension ZIP generation, ZIP integrity/root-manifest check, and deterministic repeated-packaging test.
- `npm audit --omit=dev --audit-level=high`: no reported vulnerabilities at the time run.
- Production SPDX SBOM generation and declared-license metadata checks: 52 packages; identifiers Apache-2.0, BSD-2-Clause, MIT. This does not establish legal compatibility or completeness of upstream license notices.
- Targeted code review of site-origin permission checks, browser-agent lifecycle cleanup wiring, local companion loopback/auth boundaries, MCP per-call approval tests, and image attachment bounds/type checks. Tests are mostly unit/mocked and do not prove browser enforcement or provider behavior.
- Static tooling check found no `google-chrome`, `chromium`, or equivalent executable in PATH. Local probes to Ollama `127.0.0.1:11434` and LM Studio `127.0.0.1:1235` were connection-refused. No request/prompt was sent to either service.

## Remaining high-value independent checks

1. Have an extension security reviewer inspect permissions, site-grant lifecycle, message boundaries, CSP, persistent local data, provider/MCP flows, and packaged artifacts. Include a threat-model review and dependency/license notice review.
2. Exercise grant/revoke, same-origin and cross-origin navigation, protected pages, side-panel close, service-worker restart, and debugger detach in supported stable Chrome versions.
3. Run real Ollama and LM Studio tests on Windows and Linux using disposable non-sensitive prompts; inspect CORS and loopback behavior. Test cloud Responses/MCP only with a development account and a non-destructive fixture, checking every approval and denial path.
4. Compare package SHA-256 from separate clean checkouts on pinned Linux and Windows Node/npm versions. Existing deterministic ZIP unit coverage only verifies repeat packaging from the same file tree; it is not cross-environment reproducible-build proof.
5. Run the offline evaluation set with at least two human reviewers and a pinned model/provider configuration; publish the model/version, settings, per-case scores, disagreements and limitations. The scorer aggregates human-entered values and does not judge outputs automatically.

## Constraints / safe test procedure

- Never use production credentials, private user documents, real MCP write tools, or non-loopback local endpoints in smoke tests.
- Live local-model smoke tests require `TRUST5_LOCAL_SMOKE=1` and an explicit installed `TRUST5_SMOKE_MODEL`; they send a fixed short prompt only to credential-free loopback HTTP and cap response size/time.
- No clean checkout or cross-platform runner is available from this sandbox; CI should be used to collect independent-platform build hashes.
