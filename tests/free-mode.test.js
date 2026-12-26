// Free mode tests: Free-LLM catalogue snapshot, merged provider catalog,
// local router helper presets, and the adaptive free-pool route health.
import { test } from "node:test";
import assert from "node:assert/strict";

import { FREE_LLM_META, FREE_LLM_PROVIDERS, searchFreeLlmProviders } from "../src/common/free-llm-sources.js";
import { PROVIDER_CATALOG, catalogEntry, searchCatalog } from "../src/common/provider-catalog.js";
import {
  _resetPoolPolicyForTest,
  noteProviderSuccess,
  noteProviderQuotaFailure,
  isCoolingDown,
  scoreProvider,
  orderAlternates,
} from "../src/common/free-router-policy.js";
import { callWithFallback } from "../src/common/free-pool.js";

test("Free-LLM snapshot has valid, unique, public-only entries", () => {
  assert.equal(FREE_LLM_META.licence, "MIT");
  assert.ok(FREE_LLM_META.commit, "source commit recorded");
  assert.ok(FREE_LLM_PROVIDERS.length >= 50, `only ${FREE_LLM_PROVIDERS.length}`);
  const ids = FREE_LLM_PROVIDERS.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length, "unique ids");
  for (const p of FREE_LLM_PROVIDERS) {
    assert.ok(p.id.startsWith("fllm-"), p.id);
    assert.equal(p.type, "openai");
    assert.ok(/^https?:\/\//.test(p.baseUrl), `${p.id} base URL`);
    assert.ok(!p.keyUrl || /^https?:\/\//.test(p.keyUrl), `${p.id} key URL`);
    assert.ok(Array.isArray(p.models) && p.models.length > 0, `${p.id} models`);
    assert.ok(p.models.includes(p.defaultModel), `${p.id} default model is in its model list`);
    assert.ok(p.note.length > 5, `${p.id} note`);
    assert.ok(!("apiKey" in p), "no API key field in catalogue data");
  }
});

test("Free-LLM search matches name and free details, no-card first", () => {
  const all = searchFreeLlmProviders("");
  assert.equal(all.length, FREE_LLM_PROVIDERS.length);
  const named = searchFreeLlmProviders(FREE_LLM_PROVIDERS[0].name);
  assert.ok(named.some((p) => p.id === FREE_LLM_PROVIDERS[0].id));
  const noSignup = searchFreeLlmProviders("no signup needed");
  assert.ok(noSignup.length > 0);
  assert.ok(noSignup.every((p) => p.note.includes("No signup needed")));
  assert.equal(searchFreeLlmProviders("zzzz-no-such-provider").length, 0);
});

test("provider catalog merges Free-LLM entries and local router helpers without duplicate base URLs", () => {
  // Local helper presets may share a localhost port with a generic local
  // entry (for example LiteLLM on :4000), so exclude them from this check.
  const bases = PROVIDER_CATALOG.filter((p) => p.id !== "free-llm-router" && p.id !== "freellmapi")
    .map((p) => p.baseUrl.toLowerCase().replace(/\/+$/, ""))
    .filter(Boolean);
  assert.equal(new Set(bases).size, bases.length, "provider base URLs are unique outside local helpers");
  const ids = PROVIDER_CATALOG.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length, "ids are unique");
  const router = catalogEntry("free-llm-router");
  assert.ok(router);
  assert.equal(router.baseUrl, "http://localhost:4000/v1");
  assert.equal(router.defaultModel, "auto");
  const freellm = catalogEntry("freellmapi");
  assert.ok(freellm);
  assert.equal(freellm.baseUrl, "http://localhost:3001/v1");
  assert.equal(freellm.defaultModel, "auto");
  const imported = PROVIDER_CATALOG.find((p) => p.id.startsWith("fllm-"));
  assert.ok(imported, "at least one Free-LLM provider merged");
  assert.ok(searchCatalog(imported.name).some((p) => p.id === imported.id));
  assert.ok(catalogEntry("zai"), "existing catalog entries are retained");
});

test("free-pool policy: success clears cooldown and raises score; quota failure cools down", () => {
  _resetPoolPolicyForTest();
  const p = { id: "prov-a" };
  assert.equal(scoreProvider(p), 0.5, "no history starts at 0.5");
  noteProviderSuccess(p, { latencyMs: 500 });
  assert.ok(scoreProvider(p) > 0.5);
  assert.equal(isCoolingDown(p), false);
  noteProviderQuotaFailure(p);
  assert.equal(isCoolingDown(p), true);
  assert.ok(scoreProvider(p) < 0.5);
  noteProviderSuccess(p, { latencyMs: 400 });
  assert.equal(isCoolingDown(p), false);
  assert.ok(scoreProvider(p) > 0.5);
  _resetPoolPolicyForTest();
});

test("free-pool policy: cooling providers move to the back; healthy ones keep their ranking", () => {
  _resetPoolPolicyForTest();
  const now = 1000000;
  const a = { id: "a" };
  const b = { id: "b" };
  const c = { id: "c" };
  noteProviderSuccess(b, { latencyMs: 200, now });
  noteProviderQuotaFailure(a, { now });
  const ordered = orderAlternates([a, b, c], now + 1000);
  assert.equal(ordered[0].id, "b");
  assert.equal(ordered[ordered.length - 1].id, "a");
  assert.equal(ordered.length, 3);
  _resetPoolPolicyForTest();
});

test("callWithFallback prefers a healthy alternate over one that just ran out of quota", async () => {
  _resetPoolPolicyForTest();
  const primary = { id: "primary", model: "m" };
  const cooling = { id: "cooling", model: "m1" };
  const healthy = { id: "healthy", model: "m2" };
  noteProviderQuotaFailure(cooling);
  const calls = [];
  const call = async (p) => {
    calls.push(p.id);
    if (p.id === "primary") throw Object.assign(new Error("quota exceeded"), { status: 429 });
    return { content: "ok from " + p.id };
  };
  const res = await callWithFallback(call, primary, {}, [cooling, healthy]);
  assert.equal(res.content, "ok from healthy");
  assert.deepEqual(calls, ["primary", "healthy"]);
  _resetPoolPolicyForTest();
});
