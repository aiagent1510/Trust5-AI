// Key pool: stacking several keys on one provider and rotating them on limits.
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  _resetKeyPoolForTest,
  addKeyToProvider,
  addWorkingKeysToProviders,
  callWithKeyPool,
  isKeyCooling,
  keyPoolOrder,
  normalizeKeyEntries,
  noteKeyFailure,
  providerKeyValues,
  removeKeyFromProvider,
} from "../src/common/key-pool.js";
import { callWithFallback } from "../src/common/free-pool.js";
import { _resetPoolPolicyForTest } from "../src/common/free-router-policy.js";

function provider(overrides = {}) {
  return { id: "p1", name: "Gemini", catalogId: "google", baseUrl: "https://example.test/v1", model: "gemini-2.0-flash", apiKey: "key-1", ...overrides };
}

test("addKeyToProvider stacks keys, dedupes and keeps the primary key", () => {
  const p = { id: "p1", apiKey: "key-one" };
  assert.deepEqual(providerKeyValues(p), ["key-one"]);

  const first = addKeyToProvider(p, "key-two", { addedAt: 1 });
  assert.deepEqual(first, { added: true, total: 2 });
  assert.equal(p.apiKey, "key-one", "primary key does not change when a second key is added");
  assert.deepEqual(providerKeyValues(p), ["key-one", "key-two"]);

  const dup = addKeyToProvider(p, "key-two");
  assert.equal(dup.added, false);
  assert.equal(dup.total, 2);

  const primaryDup = addKeyToProvider(p, "key-one");
  assert.equal(primaryDup.added, false);

  assert.equal(removeKeyFromProvider(p, "key-one"), false, "the primary key is not removed by the pool control");
  assert.equal(removeKeyFromProvider(p, "key-two"), true);
  assert.deepEqual(providerKeyValues(p), ["key-one"]);
});

test("a provider with no key can take a first pooled key", () => {
  const p = { id: "p1", apiKey: "" };
  const res = addKeyToProvider(p, "fresh-key");
  assert.equal(res.added, true);
  assert.equal(p.apiKey, "fresh-key");
  assert.deepEqual(providerKeyValues(p), ["fresh-key"]);
});

test("normalizeKeyEntries accepts legacy apiKey, string keys and objects", () => {
  const legacy = normalizeKeyEntries({ id: "a", apiKey: "legacy-key" });
  assert.deepEqual(legacy.map((k) => k.value), ["legacy-key"]);
  const mixed = normalizeKeyEntries({ id: "b", apiKey: "k1", keys: ["k2", { value: "k3", source: "env" }, "k1"] });
  assert.deepEqual(mixed.map((k) => k.value), ["k1", "k2", "k3"]);
  assert.equal(mixed[2].source, "env");
});

test("key pool rotates to the next key when a key hits a limit and stays on the healthy key", async () => {
  _resetKeyPoolForTest();
  const p = provider({ apiKey: "key-1" });
  addKeyToProvider(p, "key-2");
  addKeyToProvider(p, "key-3");
  const used = [];
  const call = async (prov) => {
    used.push(prov.apiKey);
    if (prov.apiKey === "key-1") throw Object.assign(new Error("rate limit exceeded"), { status: 429 });
    return { content: "ok from " + prov.apiKey };
  };

  const res = await callWithKeyPool(call, p, { model: "m" });
  assert.equal(res.content, "ok from key-2");
  assert.deepEqual(used, ["key-1", "key-2"]);
  assert.equal(isKeyCooling(p, "key-1"), true);
  assert.equal(isKeyCooling(p, "key-2"), false);

  // The next call starts on the healthy key, not the cooling one.
  used.length = 0;
  const res2 = await callWithKeyPool(call, p, { model: "m" });
  assert.equal(res2.content, "ok from key-2");
  assert.deepEqual(used, ["key-2"]);
});

test("key pool marks a limited key cooling and puts it last in the order", () => {
  _resetKeyPoolForTest();
  const p = provider({ apiKey: "key-1" });
  addKeyToProvider(p, "key-2");
  noteKeyFailure(p, "key-1", { status: 429 });
  assert.deepEqual(keyPoolOrder(p).map((k) => k.value), ["key-2", "key-1"]);
});

test("key pool rotates on auth errors only when failoverOn includes auth", async () => {
  _resetKeyPoolForTest();
  const p = provider({ apiKey: "bad-key" });
  addKeyToProvider(p, "good-key");
  const call = async (prov) => {
    if (prov.apiKey === "bad-key") throw Object.assign(new Error("invalid api key"), { status: 401 });
    return { content: "ok" };
  };
  await assert.rejects(callWithKeyPool(call, p, { failoverOn: ["quota"] }), /invalid api key/);
  _resetKeyPoolForTest();
  const res = await callWithKeyPool(call, p, { failoverOn: ["quota", "auth", "timeout", "server"] });
  assert.equal(res.content, "ok");
});

test("key pool does not switch keys after tokens have streamed", async () => {
  _resetKeyPoolForTest();
  const p = provider({ apiKey: "key-1" });
  addKeyToProvider(p, "key-2");
  const used = [];
  const call = async (prov, opts) => {
    used.push(prov.apiKey);
    opts.onDelta("partial ");
    throw Object.assign(new Error("rate limit"), { status: 429 });
  };
  await assert.rejects(
    callWithKeyPool(call, p, { onDelta: () => {}, failoverOn: ["quota", "auth", "timeout", "server"] }),
    /rate limit/,
  );
  assert.deepEqual(used, ["key-1"]);
});

test("callWithFallback rotates keys on the primary provider before touching an alternate", async () => {
  _resetKeyPoolForTest();
  _resetPoolPolicyForTest();
  const primary = provider({ apiKey: "key-1" });
  addKeyToProvider(primary, "key-2");
  const alt = provider({ id: "p2", catalogId: "groq", apiKey: "alt-key", model: "alt-model" });
  const calls = [];
  const call = async (p) => {
    calls.push(`${p.id}:${p.apiKey}`);
    if (p.apiKey === "key-1") throw Object.assign(new Error("quota exceeded"), { status: 429 });
    return { content: "ok from " + p.apiKey };
  };
  const res = await callWithFallback(call, primary, { model: "m" }, [alt]);
  assert.equal(res.content, "ok from key-2");
  assert.deepEqual(calls, ["p1:key-1", "p1:key-2"]);
});

test("callWithFallback moves to another provider only after all pooled keys fail", async () => {
  _resetKeyPoolForTest();
  _resetPoolPolicyForTest();
  const primary = provider({ apiKey: "key-1" });
  addKeyToProvider(primary, "key-2");
  const alt = provider({ id: "p2", catalogId: "groq", apiKey: "alt-key", model: "alt-model" });
  const calls = [];
  const call = async (p) => {
    calls.push(`${p.id}:${p.apiKey}`);
    if (p.id === "p1") throw Object.assign(new Error("rate limit hit"), { status: 429 });
    return { content: "ok from alternate" };
  };
  const res = await callWithFallback(call, primary, { model: "m" }, [alt]);
  assert.equal(res.content, "ok from alternate");
  assert.deepEqual(calls, ["p1:key-1", "p1:key-2", "p2:alt-key"]);
});

test("addWorkingKeysToProviders creates one card per provider and stacks repeated keys", () => {
  const catalog = {
    google: { id: "google", name: "Google AI Studio (Gemini)", type: "openai", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", defaultModel: "gemini-2.0-flash", keyUrl: "https://aistudio.google.com" },
    groq: { id: "groq", name: "Groq", type: "openai", baseUrl: "https://api.groq.com/openai/v1", defaultModel: "llama-3.3-70b-versatile", keyUrl: "https://console.groq.com" },
  };
  const working = [
    { value: "AIza-key-one", providerTested: "google", models: ["gemini-2.0-flash", "gemini-2.5-pro"], sources: ["env:GEMINI_API_KEY"] },
    { value: "AIza-key-two", providerTested: "google", models: ["gemini-2.0-flash"] },
    { value: "AIza-key-one", providerTested: "google" },
    { value: "gsk_key-three", providerTested: "groq", models: ["llama-3.3-70b-versatile"] },
    { value: "sk-unknown-key", providerTested: "not-a-provider" },
  ];
  const res = addWorkingKeysToProviders([], working, { catalogFor: (id) => catalog[id] || null, newId: (() => { let n = 0; return () => `id-${++n}`; })() });

  assert.equal(res.addedProviders, 2);
  assert.equal(res.updatedProviders, 0, "a card created in this batch is not counted as an update too");
  assert.equal(res.addedKeys, 3);
  assert.equal(res.providers.length, 2, "unknown providers are skipped and keys stack");

  const google = res.providers.find((p) => p.catalogId === "google");
  assert.equal(google.apiKey, "AIza-key-one");
  assert.deepEqual(providerKeyValues(google), ["AIza-key-one", "AIza-key-two"]);
  assert.equal(google.model, "gemini-2.0-flash");
  assert.deepEqual(google.models, ["gemini-2.0-flash", "gemini-2.5-pro"]);
  assert.equal(google.keys[0].source, "env:GEMINI_API_KEY");

  const groq = res.providers.find((p) => p.catalogId === "groq");
  assert.deepEqual(providerKeyValues(groq), ["gsk_key-three"]);

  // Running the same discovery again adds nothing and duplicates no keys.
  const again = addWorkingKeysToProviders(res.providers, working, { catalogFor: (id) => catalog[id] || null, newId: () => "unused" });
  assert.equal(again.addedProviders, 0);
  assert.equal(again.updatedProviders, 0);
  assert.equal(again.addedKeys, 0);
  assert.equal(again.providers.length, 2);
});

test("addWorkingKeysToProviders reuses a matching provider card by base URL", () => {
  const existing = [{ id: "custom-1", catalogId: null, name: "My Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/", apiKey: "old-key", model: "" }];
  const catalog = { google: { id: "google", name: "Gemini", type: "openai", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", defaultModel: "gemini-2.0-flash" } };
  const res = addWorkingKeysToProviders(existing, [{ value: "new-key", providerTested: "google", models: ["gemini-2.5-pro"] }], { catalogFor: (id) => catalog[id] || null });
  assert.equal(res.addedProviders, 0);
  assert.equal(res.updatedProviders, 1);
  assert.equal(res.providers.length, 1);
  assert.deepEqual(providerKeyValues(res.providers[0]), ["old-key", "new-key"]);
  assert.equal(res.providers[0].model, "gemini-2.0-flash", "a blank model is filled from the catalog default");
  assert.deepEqual(res.providers[0].models, ["gemini-2.5-pro"], "the discovered model list is filled in");
});
