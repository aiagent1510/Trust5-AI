# Trust5 security threat model (working document)

**Scope:** Trust5 Chrome Manifest V3 extension, its optional loopback companion, provider adapters, browser agent, local knowledge store, and MCP client. This is an engineering threat model, not a security audit or a guarantee against browser, OS, provider, or dependency compromise.

## Assets and trust boundaries

- User API keys, MCP tokens, companion pairing token, and saved provider profiles.
- Chat history, memory notes, attached documents, knowledge chunks, and embeddings.
- Web-page contents and browser actions initiated through the agent.
- MCP tool schemas, tool arguments, tool results, API specs, and GitHub discovery metadata.
- Extension package, update channel, companion task queue, and model outputs.

Trust5 runs in distinct boundaries: extension UI/service worker; the separately injected page controller; third-party web pages; configured remote model/MCP endpoints; browser local storage/IndexedDB; and the optional loopback-only Node companion. Content from pages, files, API specs, repositories, providers, and MCP tools is untrusted input even when it contains instructions addressed to an assistant.

## Threats and current controls

| Threat | Current control | Residual risk / validation needed |
|---|---|---|
| Page content or files attempt prompt injection | Agent and knowledge prompts label external content untrusted; browser actions and MCP calls require explicit approvals | Prompt defenses are not a security boundary; evaluate with adversarial fixtures and user confirmation |
| Extension gains blanket access to every site | No static all-sites content script or required all-sites host permission; optional HTTP/HTTPS origin requested on Browser agent start; allowlist checked before injection and debugger commands | Chrome `debugger` permission is still install-time; per-origin request/revoke flow needs real Chrome testing |
| Site permission is revoked or allowlist changes during a run | Background revalidates active agent/debugger tabs on permission removal and preference updates; unsupported navigation and panel close stop controls | Race and lifecycle behavior needs manual Chrome testing across tabs, redirects, service-worker suspension, and panel reopen |
| Model invokes MCP tool without user consent | Tool schemas are limited to explicitly enabled servers; calls are validated, shown for per-call approval, denied if approval UI is unavailable, capped, and cancellable | User may approve a harmful tool; MCP server behavior and side effects remain outside Trust5's control |
| MCP or provider returns malicious or oversized data | Tool arguments/results are bounded; outputs are labeled untrusted; secrets are not intentionally placed in prompts or discovery URLs | Provider/server may still receive prompt data; review actual configured endpoint privacy and model retention policies |
| API spec or repository listing causes arbitrary API calls | Spec discovery is user-confirmed and read-only; operations are not executed from specs; GitHub discovery is scoped to an explicit public repository root | Future operation execution requires an allowlist, credential scope, per-operation approval, and independent validation |
| Companion performs unattended external action | Companion is loopback-only and local-model-only, with text planning/generation and no shell, browser, filesystem, purchase, or messaging tools | Local task text may still be inaccurate; never infer external permissions from a task instruction |
| Local data or credentials are exposed | Secrets are stored through the encrypted API-key category; companion uses bearer authentication, exact extension-origin CORS, loopback binding, and restrictive data-file permissions | Browser profile/OS compromise, weak user account permissions, backups, and provider-side handling remain out of scope |
| Malicious/compromised dependency or release artifact | Lockfiles, CI tests, production audit threshold, root-manifest ZIP validation | No complete SBOM, reproducible build, code signing, or independent security review yet |

## Release checks still required

1. Test permission grant, navigation across origins, revocation, allowlist edits, tab switching, panel close/reopen, and service-worker restart in supported Chrome versions.
2. Verify actual CSP/CORS and local loopback behavior on Windows with Ollama and LM Studio; never treat mocked network tests as live provider verification.
3. Review dependency changes, licenses, and production vulnerability alerts; generate and archive an SBOM.
4. Run offline prompt-injection, MCP approval, malformed/oversized input, and data-leakage fixtures; preserve failures as regression tests.
5. Rebuild the extension ZIP, verify `manifest.json` at archive root, inspect packaged permission declarations, and document all manual tests not run.

## Explicit non-goals

Trust5 does not promise universal provider/API compatibility, unlimited context or quota, immunity to prompt injection, safe behavior of arbitrary MCP servers, or protection from a compromised browser/OS. No external operation, browser action, or MCP call may be executed solely because a model, page, file, imported API spec, or repository requested it.
