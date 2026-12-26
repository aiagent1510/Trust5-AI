// Provider failure classification, failover policy and cost-aware route order.
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  FAILURE_KINDS,
  classifyProviderFailure,
  shouldFailover,
  providerCostTier,
  planProviderOrder,
  failoverRouteSummary,
  FREE_TIER_IDS,
} from "../src/common/provider-router.js";
import { callWithFallback } from "../src/common/free-pool.js";
import { _resetPoolPolicyForTest, noteProviderQuotaFailure } from "../src/common/free-router-policy.js";

function provider(overrides = {}) {
  return { id: "p1", name: "Primary", baseUrl: "https://a.example/v1", model: "m-1", apiKey: "k1", ...overrides };
}

test("classifyProviderFailure covers every failure kind", () => {
  assert.deepEqual(FAILURE_KINDS, ["quota", "auth", "timeout", "server", "bad_request", "aborted", "unknown"]);

  assert.equal(classifyProviderFailure({ status: 429 }), "quota");
  assert.equal(classifyProviderFailure({ status: 402 }), "quota");
  assert.equal(classifyProviderFailure({ message: "You exceeded your current quota" }), "quota");
  assert.equal(classifyProviderFailure({ message: "Service unavailable right now" }), "quota");
  assert.equal(classifyProviderFailure({ unavailable: true }), "quota");

  assert.equal(classifyProviderFailure({ status: 401 }), "auth");
  assert.equal(classifyProviderFailure({ status: 403, message: "forbidden" }), "auth");

  assert.equal(classifyProviderFailure({ status: 408 }), "timeout");
  assert.equal(classifyProviderFailure({ message: "Request timed out" }), "timeout");
  assert.equal(classifyProviderFailure({ name: "AbortError", message: "deadline exceeded" }), "timeout");
  assert.equal(classifyProviderFailure({ message: "connect ETIMEDOUT" }), "timeout");

  assert.equal(classifyProviderFailure({ status: 500 }), "server");
  assert.equal(classifyProviderFailure({ status: 503, message: "upstream down" }), "server");

  assert.equal(classifyProviderFailure({ status: 400 }), "bad_request");
  assert.equal(classifyProviderFailure({ status: 404 }), "bad_request");
  assert.equal(classifyProviderFailure({ message: "model not found" }), "bad_request");
  assert.equal(classifyProviderFailure({ message: "Invalid model id" }), "bad_request");

  assert.equal(classifyProviderFailure({ name: "AbortError", message: "" }), "aborted");
  assert.equal(classifyProviderFailure({ signalAborted: true, status: 500 }), "aborted");

  assert.equal(classifyProviderFailure({ status: 418 }), "unknown");
  assert.equal(classifyProviderFailure({ message: "something odd" }), "unknown");
  assert.equal(classifyProviderFailure(null), "unknown");
  assert.equal(classifyProviderFailure("plain quota exceeded text"), "quota");
});

test("shouldFailover uses quota by default and a wider set when asked", () => {
  assert.equal(shouldFailover({ status: 429 }), true);
  assert.equal(shouldFailover({ status: 401 }), false);
  assert.equal(shouldFailover({ status: 500 }), false);
  assert.equal(shouldFailover({ message: "timed out" }), false);

  const wide = { failoverOn: ["quota", "auth", "timeout", "server"] };
  assert.equal(shouldFailover({ status: 429 }, wide), true);
  assert.equal(shouldFailover({ status: 401 }, wide), true);
  assert.equal(shouldFailover({ message: "Request timed out" }, wide), true);
  assert.equal(shouldFailover({ status: 503 }, wide), true);
  assert.equal(shouldFailover({ message: "model not found" }, wide), false);
  assert.equal(shouldFailover({ status: 400 }, wide), false);

  // Never retry after text has streamed.
  assert.equal(shouldFailover({ status: 429 }, { ...wide, streamed: true }), false);

  // A user abort is not retried unless explicitly requested.
  assert.equal(shouldFailover({ name: "AbortError" }, wide), false);
  assert.equal(shouldFailover({ name: "AbortError" }, { failoverOn: ["all"] }), true);
  assert.equal(shouldFailover({ status: 418 }, { failoverOn: ["all"] }), true);
  assert.equal(shouldFailover({ name: "AbortError" }, { failoverOn: ["aborted"] }), true);
});

test("providerCostTier puts local and free routes ahead of paid ones", () => {
  assert.equal(providerCostTier({ baseUrl: "http://localhost:11434/v1", model: "m" }), "local");
  assert.equal(providerCostTier({ baseUrl: "http://127.0.0.1:1234/v1", model: "m" }), "local");
  assert.equal(providerCostTier({ baseUrl: "http://desk.local:8080/v1", model: "m" }), "local");

  assert.equal(providerCostTier({ type: "builtin", baseUrl: "builtin://chrome", model: "m" }), "free");
  assert.equal(providerCostTier({ noKey: true, baseUrl: "https://x.example/v1", model: "m" }), "free");
  assert.equal(providerCostTier({ id: "pollinations", baseUrl: "https://text.pollinations.ai/openai", model: "m" }), "free");
  assert.equal(providerCostTier({ id: "openrouter", baseUrl: "https://openrouter.ai/api/v1", model: "qwen/qwen3:free" }), "free");

  assert.equal(providerCostTier({ catalogId: "groq", baseUrl: "https://api.groq.com/openai/v1", model: "m" }), "free_tier");
  assert.equal(providerCostTier({ id: "google", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "m" }), "free_tier");
  assert.equal(providerCostTier({ freeTier: true, baseUrl: "https://x.example/v1", model: "m" }), "free_tier");
  for (const id of FREE_TIER_IDS) {
    assert.ok(FREE_TIER_IDS.includes(id));
  }

  assert.equal(providerCostTier({ id: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt" }), "paid");
  assert.equal(providerCostTier({ baseUrl: "https://api.anthropic.com/v1", model: "claude" }), "paid");
  assert.equal(providerCostTier({ id: "venice", baseUrl: "https://api.venice.ai/api/v1", model: "m" }), "paid");

  assert.equal(providerCostTier({ baseUrl: "https://example.org/v1", model: "m" }), "unknown");
  assert.equal(providerCostTier(null), "unknown");
});

test("planProviderOrder prefers profile, then active, then cheapest healthy route", () => {
  _resetPoolPolicyForTest();
  const paid = provider({ id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt" });
  const local = provider({ id: "ollama", name: "Ollama", baseUrl: "http://localhost:11434/v1", model: "qwen" });
  const free = provider({ id: "pollinations", name: "Pollinations", baseUrl: "https://text.pollinations.ai/openai", model: "openai" });
  const tier = provider({ id: "groq", name: "Groq", baseUrl: "https://api.groq.com/openai/v1", model: "llama" });
  const providers = [paid, local, free, tier];

  // No profile: active first, then local, free, free_tier, paid.
  const plain = planProviderOrder({ providers, activeProviderId: "openai", activeModel: "gpt" });
  assert.deepEqual(plain.map((r) => r.provider.id), ["openai", "ollama", "pollinations", "groq"]);
  assert.deepEqual(plain.map((r) => r.reason), ["active", "configured", "configured", "configured"]);
  assert.equal(plain[0].costTier, "paid");
  assert.equal(plain[1].costTier, "local");

  // Profile wins first even when it is a paid route; active comes next.
  const profiles = { coding: { providerId: "openai", model: "gpt" } };
  const withProfile = planProviderOrder({ capability: "coding", providers, profiles, activeProviderId: "groq", activeModel: "llama" });
  assert.deepEqual(withProfile.map((r) => r.provider.id), ["openai", "groq", "ollama", "pollinations"]);
  assert.equal(withProfile[0].reason, "profile:coding");
  assert.equal(withProfile[1].reason, "active");

  // No active provider: cheapest tier first.
  const noActive = planProviderOrder({ providers });
  assert.deepEqual(noActive.map((r) => r.provider.id), ["ollama", "pollinations", "groq", "openai"]);

  // Inputs are not changed.
  assert.deepEqual(providers.map((p) => p.id), ["openai", "ollama", "pollinations", "groq"]);
  assert.equal("costTier" in paid, false);
});

test("planProviderOrder demotes cooling-down providers inside the same tier and dedupes", () => {
  _resetPoolPolicyForTest();
  const now = 10_000_000;
  const groq = provider({ id: "groq", baseUrl: "https://api.groq.com/openai/v1", model: "llama" });
  const cerebras = provider({ id: "cerebras", baseUrl: "https://api.cerebras.ai/v1", model: "llama" });
  noteProviderQuotaFailure(cerebras, { now });

  const routes = planProviderOrder({ providers: [cerebras, groq], now });
  assert.deepEqual(routes.map((r) => r.provider.id), ["groq", "cerebras"]);
  assert.equal(routes.find((r) => r.provider.id === "cerebras").costTier, "free_tier");

  // Duplicate provider entries (same id + model) appear once.
  const dup = planProviderOrder({ providers: [groq, { ...groq }, cerebras], now });
  assert.deepEqual(dup.map((r) => r.provider.id), ["groq", "cerebras"]);

  // Unconfigured providers are skipped.
  const skipped = planProviderOrder({ providers: [groq, provider({ id: "nomodel", model: "" }), provider({ id: "nobase", baseUrl: "" })] });
  assert.deepEqual(skipped.map((r) => r.provider.id), ["groq"]);
});

test("failoverRouteSummary prints a short chain", () => {
  assert.equal(failoverRouteSummary([]), "");
  assert.equal(failoverRouteSummary(null), "");
  assert.equal(
    failoverRouteSummary([
      { providerName: "Primary", kind: "auth", ok: false },
      { providerName: "Backup", kind: "quota", ok: false },
      { providerName: "Third", ok: true },
    ]),
    "Primary (auth failed) → Backup (quota failed) → Third (ok)",
  );
  assert.equal(failoverRouteSummary([{ ok: true }]), "Provider (ok)");
});

const WIDE = ["quota", "auth", "timeout", "server"];

test("callWithFallback with wider failoverOn falls over on auth, server and timeout", async () => {
  for (const [label, err] of [
    ["auth", Object.assign(new Error("Incorrect API key provided"), { status: 401 })],
    ["server", Object.assign(new Error("upstream failed"), { status: 503 })],
    ["timeout", new Error("Request timed out")],
  ]) {
    _resetPoolPolicyForTest();
    const primary = provider();
    const alt = provider({ id: "p2", name: "Backup", model: "m-2" });
    const calls = [];
    const warnings = [];
    const call = async (p) => {
      calls.push(p.id);
      if (p.id === "p1") throw err;
      return { content: `ok from ${p.id} (${label})` };
    };
    const res = await callWithFallback(call, primary, { model: "m-1", failoverOn: WIDE }, [alt], (a, f, e) => warnings.push([a.id, f.id, e]));
    assert.equal(res.content, `ok from p2 (${label})`);
    assert.deepEqual(calls, ["p1", "p2"]);
    assert.equal(warnings.length, 1);
  }
});

test("callWithFallback wider failover still refuses bad-request errors and streaming retries", async () => {
  _resetPoolPolicyForTest();
  const primary = provider();
  const alt = provider({ id: "p2" });

  // model not found is the caller's mistake — do not retry elsewhere.
  let calls = [];
  const badCall = async (p) => {
    calls.push(p.id);
    throw Object.assign(new Error("model not found"), { status: 404 });
  };
  await assert.rejects(callWithFallback(badCall, primary, { model: "m-1", failoverOn: WIDE }, [alt]), /model not found/);
  assert.deepEqual(calls, ["p1"]);

  // Default (quota-only) still does not retry an auth error.
  calls = [];
  const authCall = async (p) => {
    calls.push(p.id);
    throw Object.assign(new Error("Incorrect API key provided"), { status: 401 });
  };
  await assert.rejects(callWithFallback(authCall, primary, { model: "m-1" }, [alt]), /Incorrect API key/);
  assert.deepEqual(calls, ["p1"]);

  // Once text streamed, an auth error is not retried.
  calls = [];
  const streamCall = async (p, opts) => {
    calls.push(p.id);
    opts.onDelta("partial ");
    throw Object.assign(new Error("bad key"), { status: 401 });
  };
  await assert.rejects(
    callWithFallback(streamCall, primary, { model: "m-1", failoverOn: WIDE, onDelta: () => {} }, [alt]),
    /bad key/,
  );
  assert.deepEqual(calls, ["p1"]);

  // Alternates that fail with auth keep walking; a bad-request alternate stops.
  _resetPoolPolicyForTest();
  const alt1 = provider({ id: "a1", model: "m-a1" });
  const alt2 = provider({ id: "a2", model: "m-a2" });
  calls = [];
  const walkCall = async (p) => {
    calls.push(p.id);
    if (p.id === "p1" || p.id === "a1") throw Object.assign(new Error("bad key"), { status: 401 });
    return { content: "third time lucky" };
  };
  const res = await callWithFallback(walkCall, primary, { model: "m-1", failoverOn: WIDE }, [alt1, alt2]);
  assert.equal(res.content, "third time lucky");
  assert.deepEqual(calls, ["p1", "a1", "a2"]);

  _resetPoolPolicyForTest();
  calls = [];
  const stopCall = async (p) => {
    calls.push(p.id);
    if (p.id === "p1") throw Object.assign(new Error("bad key"), { status: 401 });
    throw Object.assign(new Error("model not found"), { status: 404 });
  };
  await assert.rejects(callWithFallback(stopCall, primary, { model: "m-1", failoverOn: WIDE }, [alt1, alt2]), /model not found/);
  assert.deepEqual(calls, ["p1", "a1"]);
});

test("callWithFallback does not retry when the caller aborted", async () => {
  _resetPoolPolicyForTest();
  const primary = provider();
  const alt = provider({ id: "p2" });
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  const call = async () => {
    calls += 1;
    throw Object.assign(new Error("Request timed out"), { status: 401 });
  };
  await assert.rejects(callWithFallback(call, primary, { model: "m-1", failoverOn: WIDE, signal: controller.signal }, [alt]), /Request timed out/);
  assert.equal(calls, 1);
});
