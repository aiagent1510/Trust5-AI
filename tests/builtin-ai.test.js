// Built-in AI providers: local Free-LLM Router seeding, AI/ML API seeding,
// local key loading, model list merge and the "router not running" hint.
import test from "node:test";
import assert from "node:assert/strict";

import {
  BUILTIN_AI,
  BUILTIN_AI_PROVIDER_ID,
  BUILTIN_AIML,
  BUILTIN_AIML_PROVIDER_ID,
  BUILTIN_AIML_STARTING_MODELS,
  ensureBuiltinAi,
  readBuiltinKey,
  readBuiltinAimlKey,
  isBuiltinRouterBaseUrl,
  isBuiltinAimlBaseUrl,
  mergeBuiltinAimlModels,
  updateBuiltinAimlModels,
  builtinRouterOffError,
} from "../src/common/builtin-ai.js";
import { listModels } from "../src/background/providers.js";

const KEY = "fllm-test-0000000000000000000000000000000000000000";
const AIML_KEY = "aiml-test-000000000000000000000000";

test("fresh config gets the built-in local router, active and ready", () => {
  const out = ensureBuiltinAi({ providers: [], activeProviderId: null, activeModel: null }, { builtinKey: { apiKey: KEY }, now: () => 1234 });
  assert.equal(out.changed, true);
  assert.equal(out.config.providers.length, 1);
  const p = out.config.providers[0];
  assert.equal(p.id, BUILTIN_AI_PROVIDER_ID);
  assert.equal(p.catalogId, "free-llm-router");
  assert.equal(p.baseUrl, "http://127.0.0.1:4000/v1");
  assert.equal(p.model, "auto");
  assert.equal(p.type, "openai");
  assert.equal(p.apiKey, KEY);
  assert.deepEqual(p.keys.map((k) => k.value), [KEY]);
  assert.equal(out.config.activeProviderId, p.id);
  assert.equal(out.config.activeModel, "auto");

  // Idempotent: a second run changes nothing.
  const again = ensureBuiltinAi(out.config, { builtinKey: { apiKey: KEY } });
  assert.equal(again.changed, false);
  assert.equal(again.config.providers.length, 1);
  assert.equal(again.config.providers[0].keys.length, 1);
});

test("built-in provider is added without a key when no key file exists", () => {
  const out = ensureBuiltinAi({}, {});
  assert.equal(out.changed, true);
  const p = out.config.providers[0];
  assert.equal(p.id, BUILTIN_AI_PROVIDER_ID);
  assert.equal(p.apiKey, "");
  assert.deepEqual(p.keys, []);
  assert.equal(out.config.activeProviderId, p.id);
  assert.equal(out.config.activeModel, "auto");
});

test("an active user provider is kept; the built-in router is not forced", () => {
  const config = {
    providers: [{ id: "mine", catalogId: "groq", name: "Groq", baseUrl: "https://api.groq.com/openai/v1", apiKey: "gsk_xxxxxxxxxxxxxxxxxxxx", model: "m" }],
    activeProviderId: "mine",
    activeModel: "m",
  };
  const out = ensureBuiltinAi(config, { builtinKey: { apiKey: KEY } });
  // First run adds the enabled/priority defaults; nothing else changes.
  assert.equal(out.changed, true);
  assert.equal(out.config.providers.length, 1);
  assert.equal(out.config.providers[0].enabled, true);
  assert.equal(out.config.providers[0].priority, 100);
  assert.equal(out.config.activeProviderId, "mine");
  assert.equal(out.config.activeModel, "m");
  const again = ensureBuiltinAi(out.config, { builtinKey: { apiKey: KEY } });
  assert.equal(again.changed, false);
});

test("fresh config with an AI/ML API key gets both built-in providers; AI/ML API is active", () => {
  const out = ensureBuiltinAi({ providers: [], activeProviderId: null, activeModel: null }, { builtinKey: { apiKey: KEY, aimlapiKey: AIML_KEY }, aimlKey: { apiKey: KEY, aimlapiKey: AIML_KEY }, now: () => 99 });
  assert.equal(out.changed, true);
  assert.equal(out.config.providers.length, 2);
  const aiml = out.config.providers.find((p) => p.id === BUILTIN_AIML_PROVIDER_ID);
  assert.ok(aiml);
  assert.equal(aiml.catalogId, "aimlapi");
  assert.equal(aiml.baseUrl, "https://api.aimlapi.com/v1");
  assert.equal(aiml.type, "openai");
  assert.equal(aiml.model, "alibaba/qwen3.7-max");
  assert.equal(aiml.apiKey, AIML_KEY);
  assert.deepEqual(aiml.keys.map((k) => k.value), [AIML_KEY]);
  assert.equal(aiml.keys[0].source, "builtin");
  assert.deepEqual(aiml.models, [...BUILTIN_AIML_STARTING_MODELS]);
  assert.ok(aiml.models.includes("aimlapi/muse-glimmer-1.5-30b-uncensored"));
  assert.equal(out.config.activeProviderId, BUILTIN_AIML_PROVIDER_ID);
  assert.equal(out.config.activeModel, "alibaba/qwen3.7-max");
  const router = out.config.providers.find((p) => p.id === BUILTIN_AI_PROVIDER_ID);
  assert.equal(router.apiKey, KEY);

  // Idempotent.
  const again = ensureBuiltinAi(out.config, { aimlKey: { aimlapiKey: AIML_KEY }, builtinKey: { apiKey: KEY } });
  assert.equal(again.changed, false);
  assert.equal(again.config.providers.length, 2);
});

test("AI/ML API key fills a user card without overwriting their own key", () => {
  const existing = { id: "user-aiml", catalogId: "aimlapi", name: "AI/ML API", baseUrl: "https://api.aimlapi.com/v1", apiKey: "own-key-12345678", keys: [], model: "custom/model", models: ["custom/model"] };
  const out = ensureBuiltinAi({ providers: [existing], activeProviderId: "user-aiml", activeModel: "custom/model" }, { aimlKey: { aimlapiKey: AIML_KEY } });
  assert.equal(out.changed, true, "starting models and the key pool are updated");
  assert.equal(out.config.providers.length, 1, "no duplicate card");
  const p = out.config.providers[0];
  assert.equal(p.apiKey, "own-key-12345678");
  assert.deepEqual(p.keys.map((k) => k.value), [AIML_KEY]);
  assert.equal(p.model, "custom/model");
  assert.equal(p.models[0], "alibaba/qwen3.7-max");
  assert.ok(p.models.includes("custom/model"));
  assert.ok(p.models.includes("alibaba/qwen3.7-max"));
  assert.ok(p.models.includes("aimlapi/muse-glimmer-1.5-30b-uncensored"));
  assert.equal(out.config.activeProviderId, "user-aiml");
});

test("an active user provider stays active; AI/ML API card is added as an option", () => {
  const config = {
    providers: [{ id: "mine", catalogId: "groq", name: "Groq", baseUrl: "https://api.groq.com/openai/v1", apiKey: "gsk_xxxxxxxxxxxxxxxxxxxx", model: "m" }],
    activeProviderId: "mine",
    activeModel: "m",
  };
  const out = ensureBuiltinAi(config, { aimlKey: { aimlapiKey: AIML_KEY } });
  assert.equal(out.changed, true);
  assert.equal(out.config.providers.length, 2);
  assert.equal(out.config.activeProviderId, "mine");
  assert.equal(out.config.activeModel, "m");
});

test("built-in router active choice moves to AI/ML API when its key is added", () => {
  const first = ensureBuiltinAi({}, {}).config;
  assert.equal(first.activeProviderId, BUILTIN_AI_PROVIDER_ID);
  const out = ensureBuiltinAi(first, { aimlKey: { aimlapiKey: AIML_KEY } });
  assert.equal(out.changed, true);
  assert.equal(out.config.activeProviderId, BUILTIN_AIML_PROVIDER_ID);
  assert.equal(out.config.activeModel, "alibaba/qwen3.7-max");
  assert.ok(out.config.providers.some((p) => p.id === BUILTIN_AI_PROVIDER_ID), "router card is kept");
});

test("an existing local router card gets the built-in key and becomes active when none is set", () => {
  const existing = { id: "user-router", catalogId: "free-llm-router", name: "Free-LLM Router", baseUrl: "http://localhost:4000/v1", apiKey: "", keys: [], model: "" };
  const out = ensureBuiltinAi({ providers: [existing], activeProviderId: null, activeModel: null }, { builtinKey: KEY, now: () => 77 });
  assert.equal(out.changed, true);
  assert.equal(out.config.providers.length, 1, "no duplicate card");
  const p = out.config.providers[0];
  assert.equal(p.apiKey, KEY);
  assert.equal(p.keys.length, 1);
  assert.equal(p.keys[0].addedAt, 77);
  assert.equal(out.config.activeProviderId, "user-router");
  assert.equal(out.config.activeModel, "auto");
});

test("a user's own key on the router card is not overwritten", () => {
  const existing = { id: "user-router", catalogId: "free-llm-router", name: "Free-LLM Router", baseUrl: "http://localhost:4000/v1", apiKey: "own-key-12345678", keys: [] };
  const out = ensureBuiltinAi({ providers: [existing], activeProviderId: "user-router", activeModel: "auto" }, { builtinKey: KEY });
  assert.equal(out.changed, true, "the built-in key is added to the pool");
  assert.equal(out.config.providers[0].apiKey, "own-key-12345678");
  assert.deepEqual(out.config.providers[0].keys.map((k) => k.value), [KEY]);
});

test("key readers accept object or bare string and reject junk", () => {
  assert.equal(readBuiltinKey({ apiKey: "  " + KEY + "  " }), KEY);
  assert.equal(readBuiltinKey(KEY), KEY);
  assert.equal(readBuiltinKey({ apiKey: "short" }), "");
  assert.equal(readBuiltinKey(null), "");
  assert.equal(readBuiltinKey(""), "");
  assert.equal(readBuiltinAimlKey({ aimlapiKey: "  " + AIML_KEY + "  " }), AIML_KEY);
  assert.equal(readBuiltinAimlKey({ apiKey: KEY }), "");
  assert.equal(readBuiltinAimlKey({ aimlapiKey: "short" }), "");
  assert.equal(readBuiltinAimlKey(KEY), "");
  assert.equal(readBuiltinAimlKey(null), "");
  assert.equal(isBuiltinRouterBaseUrl("http://127.0.0.1:4000/v1/"), true);
  assert.equal(isBuiltinRouterBaseUrl("http://localhost:4000/v1"), true);
  assert.equal(isBuiltinRouterBaseUrl("http://localhost:11434/v1"), false);
  assert.equal(isBuiltinAimlBaseUrl("https://api.aimlapi.com/v1/"), true);
  assert.equal(isBuiltinAimlBaseUrl("https://api.openai.com/v1"), false);
});

test("AI/ML API model list keeps the starting models first and removes duplicates", () => {
  const merged = mergeBuiltinAimlModels(["z/model", "a/model", "z/model", "alibaba/qwen3.7-max", "aimlapi/muse-glimmer-1.5-30b-uncensored", ""]);
  assert.deepEqual(merged, ["alibaba/qwen3.7-max", "aimlapi/muse-glimmer-1.5-30b-uncensored", "a/model", "z/model"]);
  assert.deepEqual(mergeBuiltinAimlModels([]), [...BUILTIN_AIML_STARTING_MODELS]);
  assert.deepEqual(mergeBuiltinAimlModels(null), [...BUILTIN_AIML_STARTING_MODELS]);
});

test("updateBuiltinAimlModels saves the fetched list on the AI/ML API card once", () => {
  const base = ensureBuiltinAi({}, { aimlKey: { aimlapiKey: AIML_KEY } }).config;
  const fetched = ["z/model", "a/model", "z/model"];
  const out = updateBuiltinAimlModels(base, fetched, { now: () => 555 });
  assert.equal(out.changed, true);
  const p = out.config.providers.find((x) => x.id === BUILTIN_AIML_PROVIDER_ID);
  assert.deepEqual(p.models, ["alibaba/qwen3.7-max", "aimlapi/muse-glimmer-1.5-30b-uncensored", "a/model", "z/model"]);
  assert.equal(p.modelsFetchedAt, 555);
  const again = updateBuiltinAimlModels(out.config, fetched, { now: () => 999 });
  assert.equal(again.changed, false);
  assert.equal(updateBuiltinAimlModels({ providers: [] }, fetched).changed, false);
});

test("listModels removes duplicate ids from a router response", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      object: "list",
      data: [{ id: "b/model" }, { id: "a/model" }, { id: "b/model" }, { id: "alibaba/qwen3.7-max" }],
    }),
  });
  try {
    const models = await listModels({ type: "openai", baseUrl: BUILTIN_AIML.baseUrl, apiKey: AIML_KEY });
    assert.deepEqual(models, ["a/model", "alibaba/qwen3.7-max", "b/model"]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("router-off hint is only shown for the built-in router on a network failure", () => {
  const error = new TypeError("Failed to fetch");
  const hint = builtinRouterOffError({ baseUrl: BUILTIN_AI.baseUrl }, error);
  assert.match(hint, /Free-LLM Router is not running/);
  assert.match(hint, /Start-Trust5\.cmd/);
  assert.equal(builtinRouterOffError({ baseUrl: "https://api.openai.com/v1" }, error), null);
  assert.equal(builtinRouterOffError({ baseUrl: BUILTIN_AI.baseUrl }, new Error("Provider request failed (401): bad key")), null);
});


test("auto-added built-in LLM7 card from an old build is removed and the free router is active again", () => {
  const old = {
    providers: [
      { id: "builtin-free-router", catalogId: "free-llm-router", name: "Trust5 Built-in AI (Free-LLM Router)", type: "openai", baseUrl: "http://127.0.0.1:4000/v1", apiKey: KEY, keys: [{ value: KEY }], model: "auto", models: ["auto"], enabled: true, priority: 100, builtin: true },
      { id: "builtin-llm7", catalogId: "llm7", name: "Trust5 Built-in AI (LLM7)", type: "openai", baseUrl: "https://api.llm7.io/v1", apiKey: "llm7-test-key-12345678", keys: [{ value: "llm7-test-key-12345678" }], model: "default", models: ["default"], enabled: true, priority: 100, builtin: true },
    ],
    activeProviderId: "builtin-llm7",
    activeModel: "default",
  };
  const out = ensureBuiltinAi(old, { builtinKey: { apiKey: KEY, llm7Key: "llm7-test-key-12345678" } });
  assert.equal(out.changed, true);
  assert.equal(out.config.providers.some((p) => p.id === "builtin-llm7"), false, "auto LLM7 card is gone");
  assert.equal(out.config.activeProviderId, "builtin-free-router");
  assert.equal(out.config.activeModel, "auto");

  // A card the user added by hand is kept.
  const own = { id: "user-llm7", catalogId: "llm7", name: "LLM7", baseUrl: "https://api.llm7.io/v1", apiKey: "own-key-12345678", keys: [] };
  const kept = ensureBuiltinAi({ providers: [own], activeProviderId: "user-llm7", activeModel: "default" }, {});
  assert.equal(kept.config.providers.some((p) => p.id === "user-llm7"), true);
  assert.equal(kept.config.activeProviderId, "user-llm7");
});
