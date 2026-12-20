# Third-party notices and integration provenance

## Orca bounded-concurrency helper

The bounded scheduling helpers in `tools/trust5-companion/src/concurrency.cjs` are adapted from `map-with-concurrency.ts` in [stablyai/orca](https://github.com/stablyai/orca), under the MIT License. Copyright (c) 2026 Lovecast Inc. Full required MIT notice is preserved in `tools/trust5-companion/THIRD_PARTY_NOTICES.md` and included in the Windows Companion bundle.

## Free-LLM provider catalog integration

Trust5 can fetch provider metadata on explicit user request from [`nejib1/Free-LLM`](https://github.com/nejib1/Free-LLM), whose repository declares the MIT License. Trust5 does not bundle or copy the provider dataset or router implementation; the adapter only reads the public catalog at runtime and validates its schema, timestamp, HTTPS endpoints and catalog size. Provider/free-tier statements remain third-party claims and are not guaranteed by Trust5.

## Optional local router integrations

The Settings section can create OpenAI-compatible connection profiles for the separately installed [Free-LLM Router](https://github.com/nejib1/Free-LLM) and [FreeLLMAPI](https://github.com/tashfeenahmed/freellmapi). No source code from either router is embedded or redistributed by Trust5. Each runs locally under its own license and forwards prompts to providers the user configures. Users must inspect upstream installation instructions, provider terms, privacy, quotas and release signatures/checksums before installing or using them.

## Crush

Trust5 does not copy or bundle code from [charmbracelet/crush](https://github.com/charmbracelet/crush). The v1.1.0 release includes code under Functional Source License 1.1 with a future MIT grant; its current restrictions include a competing-use limitation that is not suitable for copying into Trust5. Trust5 may independently implement general security concepts without copying source code.
