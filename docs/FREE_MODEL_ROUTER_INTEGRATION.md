# Free model router integrations

Trust5 Settings now includes a **Run through a free local model router** section with one-click profile creation for the optional, separately installed Free-LLM Router and FreeLLMAPI local OpenAI-compatible endpoints.

- Free-LLM Router default API: `http://127.0.0.1:4000/v1`.
- FreeLLMAPI default API: `http://127.0.0.1:3001/v1`.
- Trust5 creates a normal `openai-compatible` local connection profile; the user must enter the local router's own API key, discover a model and test the connection. Trust5 does not download/install either app, access router keys, or send data to a router until the profile is explicitly used.
- The optional Free-LLM catalog load is user-initiated, sends no key or prompt, limits the response to 2 MiB, accepts HTTPS model endpoints only, and rejects future-dated catalogs. Directory “verified” and free-quota labels are claims from that third-party catalog and are not guarantees.
- Free inference is not unlimited: individual upstream providers set quotas, retention, training, privacy and commercial-use terms. The router sends prompts to the selected upstream provider, so users should avoid sensitive prompts unless they have verified the provider's terms.

## Reuse decision and license

The repositories are MIT-licensed and inspected at `main` during this implementation: [nejib1/Free-LLM](https://github.com/nejib1/Free-LLM) and [tashfeenahmed/freellmapi](https://github.com/tashfeenahmed/freellmapi). Trust5 integrates via their documented local OpenAI-compatible APIs instead of vendoring their substantial routers, installers, provider credentials, or update mechanisms. Free-LLM catalog metadata is fetched at runtime rather than checked into Trust5. Root `THIRD_PARTY_NOTICES.md` records provenance.

The linked Crush v1.1.0 repository uses a Functional Source License 1.1 with a future MIT grant and current competing-use restrictions. Trust5 did not copy or bundle its source; see `THIRD_PARTY_NOTICES.md`.

No live router process or upstream provider was installed or called in tests. To use the new section, the user must install and configure one of the local router applications independently, then enter its local API key. Endpoint compatibility, current quotas and Windows installations still need real-device verification.

## Agent activity transparency

The Companion now records bounded `tool-started`, `tool-succeeded`, and `tool-failed` events containing only the allowlisted tool name and timestamp—not tool arguments, file contents, or outputs. The Chrome task card can display the recent events alongside persisted progress/checkpoints. This is a Trust5-native implementation of the general observable-session pattern considered during the OpenWorker review; no OpenWorker code was copied.
