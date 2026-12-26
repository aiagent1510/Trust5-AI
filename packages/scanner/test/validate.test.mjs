import test from "node:test";
import assert from "node:assert/strict";
import { validateOne, validateCandidates, buildValidationRequest } from "../src/validate.js";
import { FAKE_OPENAI, FAKE_GOOGLE, FAKE_ANTHROPIC } from "./helpers.mjs";

function reply(status, body, statusText = "") {
  return { status, statusText, json: async () => body };
}

test("validation endpoints use each provider only", () => {
  const openai = buildValidationRequest("openai", FAKE_OPENAI);
  assert.equal(openai.url, "https://api.openai.com/v1/models");
  assert.equal(openai.headers.Authorization, `Bearer ${FAKE_OPENAI}`);
  const anthropic = buildValidationRequest("anthropic", FAKE_ANTHROPIC);
  assert.equal(anthropic.url, "https://api.anthropic.com/v1/models");
  assert.equal(anthropic.headers["x-api-key"], FAKE_ANTHROPIC);
  const google = buildValidationRequest("google", FAKE_GOOGLE);
  assert.ok(google.url.startsWith("https://generativelanguage.googleapis.com/v1beta/models?key="));
  assert.equal(buildValidationRequest("unknown", FAKE_OPENAI), null);
});

test("successful validation returns identity and scopes", async () => {
  const res = await validateOne({
    provider: "openai",
    value: FAKE_OPENAI,
    fetchImpl: async (url) => {
      assert.equal(url, "https://api.openai.com/v1/models");
      return reply(200, { id: "acct_123", scopes: ["models:read"] });
    },
    now: () => Date.UTC(2026, 11, 23, 12, 0, 0),
  });
  assert.equal(res.ok, true);
  assert.equal(res.status, 200);
  assert.equal(res.identity, "acct_123");
  assert.equal(res.validatedAt, "2026-12-23T12:00:00.000Z");
});

test("401 marks invalid_key and does not retry", async () => {
  let calls = 0;
  const res = await validateOne({
    provider: "openai",
    value: FAKE_OPENAI,
    fetchImpl: async () => { calls += 1; return reply(401, { error: { message: `bad key ${FAKE_OPENAI}` } }); },
  });
  assert.equal(calls, 1);
  assert.equal(res.ok, false);
  assert.equal(res.validationError, "401 invalid_key");
  assert.ok(!JSON.stringify(res).includes(FAKE_OPENAI));
});

test("429 backs off 2s, 4s, 8s and stops after 3 retries", async () => {
  const sleeps = [];
  let calls = 0;
  const res = await validateOne({
    provider: "openai",
    value: FAKE_OPENAI,
    fetchImpl: async () => { calls += 1; return reply(429, { error: { message: "slow down" } }); },
    sleep: async (ms) => { sleeps.push(ms); },
  });
  assert.equal(calls, 4);
  assert.deepEqual(sleeps, [2000, 4000, 8000]);
  assert.equal(res.ok, false);
  assert.equal(res.validationError, "429 rate_limited");
  assert.equal(res.attempts, 4);
});

test("a 429 followed by 200 succeeds after one backoff", async () => {
  const sleeps = [];
  let calls = 0;
  const res = await validateOne({
    provider: "openai",
    value: FAKE_OPENAI,
    fetchImpl: async () => {
      calls += 1;
      return calls === 1 ? reply(429, {}) : reply(200, { data: [] });
    },
    sleep: async (ms) => { sleeps.push(ms); },
  });
  assert.equal(res.ok, true);
  assert.deepEqual(sleeps, [2000]);
});

test("per-provider rate limit spaces requests by at least 2 seconds", async () => {
  let clock = 1000000;
  const sleeps = [];
  const res = await validateCandidates(
    [
      { provider: "openai", value: FAKE_OPENAI + "a", id: 1 },
      { provider: "openai", value: FAKE_OPENAI + "b", id: 2 },
    ],
    {
      fetchImpl: async () => reply(200, {}),
      now: () => clock,
      sleep: async (ms) => { sleeps.push(ms); clock += ms; },
    },
  );
  assert.equal(res.length, 2);
  assert.ok(sleeps.includes(2000));
  assert.ok(res.every((r) => r.ok));
});

test("at most 10 validations per provider per scan", async () => {
  const items = Array.from({ length: 12 }, (_, i) => ({ provider: "google", value: FAKE_GOOGLE.slice(0, 35) + String(i).padStart(4, "0"), id: i }));
  let calls = 0;
  const res = await validateCandidates(items, {
    fetchImpl: async () => { calls += 1; return reply(200, {}); },
    sleep: async () => {},
  });
  assert.equal(calls, 10);
  const skipped = res.filter((r) => r.skipped);
  assert.equal(skipped.length, 2);
  assert.ok(skipped.every((r) => r.reason === "per_provider_scan_limit"));
});
