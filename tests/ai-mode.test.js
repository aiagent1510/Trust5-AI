// Dual-mode AI helpers and the zero-key Chrome Built-in AI provider.
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  AI_MODES,
  DEFAULT_AI_MODE,
  normalizeAiMode,
  managedBaseUrlFor,
  managedProviderFromSession,
  describeAiMode,
  isManagedProvider,
} from "../src/common/ai-mode.js";
import { callModel, listModels } from "../src/background/providers.js";
import { isQuotaError } from "../src/common/free-pool.js";

test("AI_MODES lists the three modes and defaults are free", () => {
  assert.deepEqual(AI_MODES, ["free", "managed", "hybrid"]);
  assert.equal(DEFAULT_AI_MODE.mode, "free");
  assert.equal(DEFAULT_AI_MODE.managedModel, "trust5-auto");
  assert.equal(DEFAULT_AI_MODE.autoFallback, true);
});

test("normalizeAiMode tolerates garbage and trims fields", () => {
  assert.deepEqual(normalizeAiMode(null), DEFAULT_AI_MODE);
  assert.deepEqual(normalizeAiMode("nonsense"), DEFAULT_AI_MODE);
  assert.equal(normalizeAiMode({ mode: "MANAGED" }).mode, "managed");
  assert.equal(normalizeAiMode({ mode: "paid" }).mode, "free");
  const m = normalizeAiMode({ mode: "hybrid", managedBaseUrl: " https://ai.example/v1/// ", managedModel: "  ", autoFallback: false });
  assert.deepEqual(m, { mode: "hybrid", managedBaseUrl: "https://ai.example/v1", managedModel: "trust5-auto", autoFallback: false });
  assert.equal(normalizeAiMode({ managedModel: " custom-model " }).managedModel, "custom-model");
});

test("managedBaseUrlFor uses the override, else the cloud server + /v1/ai", () => {
  assert.equal(managedBaseUrlFor({ baseUrl: "https://cloud.example/" }, { mode: "managed" }), "https://cloud.example/v1/ai");
  assert.equal(managedBaseUrlFor(null, {}), "http://127.0.0.1:47810/v1/ai");
  assert.equal(
    managedBaseUrlFor({ baseUrl: "https://cloud.example" }, { managedBaseUrl: "https://ai.example/v1/" }),
    "https://ai.example/v1",
  );
});

test("managedProviderFromSession needs a token and a cloud server address", () => {
  assert.equal(managedProviderFromSession(null, {}), null);
  assert.equal(managedProviderFromSession({ baseUrl: "https://cloud.example" }, {}), null);
  assert.equal(managedProviderFromSession({ token: "tok" }, {}), null);
  const p = managedProviderFromSession(
    { baseUrl: "https://cloud.example/", token: "tok" },
    { mode: "managed", managedModel: "trust5-auto" },
  );
  assert.deepEqual(p, {
    id: "trust5-managed",
    name: "Trust5 Managed AI",
    type: "openai",
    baseUrl: "https://cloud.example/v1/ai",
    apiKey: "tok",
    model: "trust5-auto",
    managed: true,
  });
  assert.equal(isManagedProvider(p), true);
  assert.equal(isManagedProvider({ id: "other" }), false);
  assert.equal(isManagedProvider(null), false);
});

test("describeAiMode explains each mode and reports readiness", () => {
  const free = describeAiMode({ mode: "free" }, null);
  assert.equal(free.label, "Free mode");
  assert.equal(free.ready, true);
  assert.match(free.detail, /free/i);
  const managedOut = describeAiMode({ mode: "managed" }, null);
  assert.equal(managedOut.label, "Trust5 Managed");
  assert.equal(managedOut.ready, false);
  const managedIn = describeAiMode({ mode: "managed" }, { token: "tok" });
  assert.equal(managedIn.ready, true);
  assert.match(managedIn.detail, /plan/i);
  const hybrid = describeAiMode({ mode: "hybrid" }, { token: "tok" });
  assert.equal(hybrid.label, "Hybrid");
  assert.equal(hybrid.ready, true);
  assert.match(hybrid.detail, /fall/i);
});

test("builtin provider: streams answer through onDelta and destroys the session", async () => {
  const originalLM = globalThis.LanguageModel;
  const originalAi = globalThis.ai;
  let destroyed = 0;
  let created = 0;
  let seenPrompt = "";
  globalThis.LanguageModel = {
    availability: async () => "available",
    create: async ({ systemPrompt }) => {
      created += 1;
      assert.equal(systemPrompt, "Be brief.");
      return {
        promptStreaming: async (text) => {
          seenPrompt = text;
          return new ReadableStream({
            start(controller) {
              controller.enqueue("Hel");
              controller.enqueue("lo");
              controller.close();
            },
          });
        },
        destroy: () => { destroyed += 1; },
      };
    },
  };
  delete globalThis.ai;
  try {
    const deltas = [];
    const out = await callModel({ id: "builtin", type: "builtin" }, {
      system: "Be brief.",
      messages: [{ role: "user", content: "Hi" }],
      onDelta: (t) => deltas.push(t),
    });
    assert.deepEqual(out, { content: "Hello", toolCalls: [], stopReason: "stop", reasoning: "" });
    assert.deepEqual(deltas, ["Hel", "lo"]);
    assert.equal(created, 1);
    assert.equal(destroyed, 1);
    assert.match(seenPrompt, /User: Hi/);
    assert.deepEqual(await listModels({ type: "builtin", baseUrl: "builtin://chrome" }), ["chrome-builtin"]);
  } finally {
    if (originalLM === undefined) delete globalThis.LanguageModel;
    else globalThis.LanguageModel = originalLM;
    if (originalAi === undefined) delete globalThis.ai;
    else globalThis.ai = originalAi;
  }
});

test("builtin provider: cumulative chunks become deltas and ai.languageModel works", async () => {
  const originalLM = globalThis.LanguageModel;
  const originalAi = globalThis.ai;
  delete globalThis.LanguageModel;
  globalThis.ai = {
    languageModel: {
      availability: async () => "readily",
      create: async () => ({
        promptStreaming: async () => (async function* () {
          yield "One";
          yield "One two";
          yield "One two three";
        })(),
      }),
    },
  };
  try {
    const deltas = [];
    const out = await callModel({ id: "b2", type: "builtin" }, {
      messages: [{ role: "user", content: "Count" }],
      onDelta: (t) => deltas.push(t),
    });
    assert.equal(out.content, "One two three");
    assert.deepEqual(deltas, ["One", " two", " three"]);
  } finally {
    if (originalLM === undefined) delete globalThis.LanguageModel;
    else globalThis.LanguageModel = originalLM;
    if (originalAi === undefined) delete globalThis.ai;
    else globalThis.ai = originalAi;
  }
});

test("builtin provider: missing or not-ready AI marks error unavailable and triggers fallback", async () => {
  const originalLM = globalThis.LanguageModel;
  const originalAi = globalThis.ai;
  delete globalThis.LanguageModel;
  delete globalThis.ai;
  try {
    await assert.rejects(
      callModel({ id: "b", type: "builtin" }, { messages: [{ role: "user", content: "Hi" }] }),
      (err) => {
        assert.equal(err.unavailable, true);
        assert.match(err.message, /Built-in AI is not available/);
        assert.equal(isQuotaError(err), true);
        return true;
      },
    );
    globalThis.LanguageModel = { availability: async () => "downloadable", create: async () => { throw new Error("should not create"); } };
    await assert.rejects(
      callModel({ id: "b", type: "builtin" }, { messages: [{ role: "user", content: "Hi" }] }),
      (err) => err.unavailable === true,
    );
  } finally {
    if (originalLM === undefined) delete globalThis.LanguageModel;
    else globalThis.LanguageModel = originalLM;
    if (originalAi === undefined) delete globalThis.ai;
    else globalThis.ai = originalAi;
  }
});

test("isQuotaError treats ordinary errors as before", () => {
  assert.equal(isQuotaError({ status: 401 }), false);
  assert.equal(isQuotaError({ message: "Incorrect API key" }), false);
  assert.equal(isQuotaError({ status: 429 }), true);
  assert.equal(isQuotaError({ message: "rate limit" }), true);
});
