// Free-pool fallback + Free Key Center data tests.
import { test } from "node:test";
import assert from "node:assert/strict";

import { isQuotaError, callWithFallback, fallbackPool } from "../src/common/free-pool.js";
import { freeProviderEntries, FREE_PROVIDERS } from "../src/common/free-providers.js";
import { PROVIDER_CATALOG } from "../src/common/provider-catalog.js";

test("isQuotaError recognises free-tier exhaustion, not other failures", () => {
  assert.ok(isQuotaError({ status: 429 }));
  assert.ok(isQuotaError({ status: 402 }));
  assert.ok(isQuotaError({ message: "You exceeded your current quota" }));
  assert.ok(isQuotaError({ message: "Rate limit reached for free tier" }));
  assert.ok(isQuotaError({ message: "Insufficient credits" }));
  assert.ok(!isQuotaError({ status: 401 }));
  assert.ok(!isQuotaError({ message: "Incorrect API key provided" }));
  assert.ok(!isQuotaError({ message: "model not found" }));
  assert.ok(!isQuotaError(null));
});

function makeProvider(overrides = {}) {
  return { id: "p1", name: "Primary", baseUrl: "https://a.example/v1", model: "m-1", apiKey: "k1", ...overrides };
}

test("callWithFallback retries the next provider on quota error", async () => {
  const primary = makeProvider();
  const alt = makeProvider({ id: "p2", name: "Backup", model: "m-2" });
  const calls = [];
  const call = async (p) => {
    calls.push(p.id);
    if (p.id === "p1") throw Object.assign(new Error("quota exceeded"), { status: 429 });
    return { content: "ok from " + p.id, model: p.model };
  };
  const res = await callWithFallback(call, primary, { model: "m-1" }, [alt]);
  assert.equal(res.content, "ok from p2");
  assert.deepEqual(calls, ["p1", "p2"]);
});

test("callWithFallback does not retry once tokens have streamed", async () => {
  const primary = makeProvider();
  const alt = makeProvider({ id: "p2" });
  const calls = [];
  const call = async (p, opts) => {
    calls.push(p.id);
    opts.onDelta("partial ");
    throw Object.assign(new Error("quota"), { status: 429 });
  };
  await assert.rejects(
    callWithFallback(call, primary, { model: "m-1", onDelta: () => {} }, [alt]),
    /quota/,
  );
  assert.deepEqual(calls, ["p1"], "no second call after streaming started");
});

test("callWithFallback rethrows non-quota errors untouched", async () => {
  const primary = makeProvider();
  const alt = makeProvider({ id: "p2" });
  const calls = [];
  const call = async (p) => {
    calls.push(p.id);
    throw new Error("Incorrect API key provided");
  };
  await assert.rejects(callWithFallback(call, primary, {}, [alt]), /Incorrect API key/);
  assert.deepEqual(calls, ["p1"]);
});

test("callWithFallback skips alternates that also fail with quota, keeps going", async () => {
  const primary = makeProvider();
  const alt1 = makeProvider({ id: "a1", model: "m-a1" });
  const alt2 = makeProvider({ id: "a2", model: "m-a2" });
  const calls = [];
  const call = async (p) => {
    calls.push(p.id);
    if (p.id === "p1" || p.id === "a1") throw new Error("rate limit hit");
    return { content: "third time lucky" };
  };
  const res = await callWithFallback(call, primary, {}, [alt1, alt2]);
  assert.equal(res.content, "third time lucky");
  assert.deepEqual(calls, ["p1", "a1", "a2"]);
});

test("fallbackPool picks other configured providers with base URL + model", () => {
  const config = {
    providers: [
      makeProvider({ id: "a" }),
      makeProvider({ id: "b", model: "" }), // no model chosen — useless
      makeProvider({ id: "c", baseUrl: "" }), // no base URL — useless
      makeProvider({ id: "d", apiKey: "" }), // keyless is fine
    ],
  };
  const pool = fallbackPool(config, "a");
  assert.deepEqual(pool.map((p) => p.id), ["d"]);
  // Active provider never in its own pool
  assert.ok(!fallbackPool(config, "d").some((p) => p.id === "d"));
});

test("Free Key Center entries all exist in the catalog, ranked, unique", () => {
  const entries = freeProviderEntries(PROVIDER_CATALOG);
  assert.ok(entries.length >= 20, "at least 20 free entries");
  const ids = entries.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length, "no duplicates");
  for (const e of entries) {
    assert.ok(e.freeWhat, `${e.id} has freeWhat`);
    assert.equal(typeof e.rank, "number");
    if (e.noKey) assert.ok(!e.keyUrl, "keyless entry has no signup link");
  }
  // Sorted by rank descending
  for (let i = 1; i < entries.length; i++) {
    assert.ok(entries[i - 1].rank >= entries[i].rank, "sorted by rank desc");
  }
  assert.equal(entries[0].id, "pollinations", "keyless provider listed first");
  // Every FREE_PROVIDERS id maps to a catalog entry (none silently dropped)
  const catalogIds = new Set(PROVIDER_CATALOG.map((p) => p.id));
  for (const f of FREE_PROVIDERS) assert.ok(catalogIds.has(f.id), `${f.id} in catalog`);
  assert.equal(entries.length, FREE_PROVIDERS.length, "none dropped");
});

test("Pollinations keyless entry is complete and testable", () => {
  const p = PROVIDER_CATALOG.find((x) => x.id === "pollinations");
  assert.ok(p, "catalog entry exists");
  assert.equal(p.baseUrl, "https://text.pollinations.ai/openai");
  assert.equal(p.type, "openai");
  assert.ok(!p.keyUrl, "no signup needed");
});
