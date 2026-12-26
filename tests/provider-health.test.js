// Tests for the one-request provider health check (common/provider-health.js).
import { test } from "node:test";
import assert from "node:assert/strict";

import { checkProviderHealth, redactHealthDetail } from "../src/common/provider-health.js";

const OK_RES = { ok: true, status: 200, body: { cancel() {} } };

function recordFetch(res, calls) {
  return async (url, init) => {
    calls.push({ url, init });
    if (res instanceof Error) throw res;
    return res;
  };
}

test("health check pings an OpenAI-compatible provider with the stored key and reports latency", async () => {
  const calls = [];
  let t = 1000;
  const now = () => (t += 50); // started at 1050, finished at 1100 → 50 ms
  const r = await checkProviderHealth(
    { type: "openai", baseUrl: "https://api.example.test/v1/", apiKey: "sk-test-secret-1234567890", model: "gpt-small" },
    { fetchImpl: recordFetch(OK_RES, calls), now, timeoutMs: 1000 },
  );
  assert.equal(r.ok, true);
  assert.equal(r.status, "ok");
  assert.equal(r.latencyMs, 50);
  assert.equal(r.httpStatus, undefined);
  assert.match(r.detail, /OK|Answered/);
  assert.match(r.detail, /50 ms/);
  assert.match(r.detail, /gpt-small/);
  assert.equal(r.keyless, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.example.test/v1/chat/completions");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers.authorization, "Bearer sk-test-secret-1234567890");
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.model, "gpt-small");
  assert.equal(body.stream, false);
  assert.ok(body.max_tokens <= 16);
  assert.equal(body.messages[0].content, "ping");
});

test("health check uses the Anthropic messages route and header", async () => {
  const calls = [];
  const r = await checkProviderHealth(
    { type: "anthropic", baseUrl: "https://api.anthropic.test/v1", apiKey: "sk-ant-secret-1234567890", model: "claude-test" },
    { fetchImpl: recordFetch(OK_RES, calls), now: () => 10 },
  );
  assert.equal(r.ok, true);
  assert.equal(calls[0].url, "https://api.anthropic.test/v1/messages");
  assert.equal(calls[0].init.headers["x-api-key"], "sk-ant-secret-1234567890");
  assert.equal(calls[0].init.headers.authorization, undefined);
  assert.equal(JSON.parse(calls[0].init.body).model, "claude-test");
});

test("health check without a model lists models instead of sending a chat request", async () => {
  const calls = [];
  const r = await checkProviderHealth(
    { type: "openai", baseUrl: "http://localhost:11434/v1", apiKey: "", model: "" },
    { fetchImpl: recordFetch(OK_RES, calls), now: (() => { let n = 0; return () => (n += 30); })() },
  );
  assert.equal(r.ok, true);
  assert.equal(r.keyless, true);
  assert.match(r.detail, /model list/);
  assert.equal(calls[0].url, "http://localhost:11434/v1/models");
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.headers.authorization, undefined);
  assert.equal(calls[0].init.body, undefined);
});

test("keyless provider is tried without a key and reported as keyless", async () => {
  const calls = [];
  const r = await checkProviderHealth(
    { type: "openai", baseUrl: "https://text.pollinations.ai/openai", apiKey: "", model: "openai" },
    { fetchImpl: recordFetch(OK_RES, calls), now: () => 5 },
  );
  assert.equal(r.ok, true);
  assert.equal(r.keyless, true);
  assert.equal(calls[0].init.headers.authorization, undefined);
  assert.equal(JSON.parse(calls[0].init.body).model, "openai");
});

test("an HTTP error reports the status and reason, hides the key, and hints for keyless", async () => {
  const calls = [];
  const key = "sk-live-supersecret-abcdef123456";
  const res = {
    ok: false,
    status: 401,
    async text() {
      return JSON.stringify({ error: { message: `Incorrect API key provided: ${key}` } });
    },
  };
  const r = await checkProviderHealth(
    { type: "openai", baseUrl: "https://api.example.test/v1", apiKey: key, model: "m" },
    { fetchImpl: recordFetch(res, calls), now: () => 1 },
  );
  assert.equal(r.ok, false);
  assert.equal(r.status, "fail");
  assert.equal(r.httpStatus, 401);
  assert.match(r.detail, /HTTP 401/);
  assert.match(r.detail, /Check the API key/);
  assert.ok(!r.detail.includes(key), "stored key must not appear in the result");
  assert.ok(r.detail.includes("[key]"));

  const keylessRes = {
    ok: false,
    status: 401,
    async text() {
      return JSON.stringify({ error: { message: "Missing API key" } });
    },
  };
  const r2 = await checkProviderHealth(
    { type: "openai", baseUrl: "https://api.example.test/v1", apiKey: "", model: "m" },
    { fetchImpl: recordFetch(keylessRes, calls), now: () => 1 },
  );
  assert.equal(r2.keyless, true);
  assert.match(r2.detail, /needs a key/);
  assert.ok(calls[1].init.headers.authorization === undefined);
});

test("network failure, timeout and bad URL give clear failure reasons without throwing", async () => {
  const offline = await checkProviderHealth(
    { type: "openai", baseUrl: "https://api.example.test/v1", apiKey: "key-12345", model: "m" },
    { fetchImpl: async () => { throw new Error("connect ECONNREFUSED key-12345"); }, now: () => 1 },
  );
  assert.equal(offline.ok, false);
  assert.equal(offline.status, "fail");
  assert.match(offline.detail, /Network error/);
  assert.ok(!offline.detail.includes("key-12345"));

  const hanging = (url, init) =>
    new Promise((_, reject) => {
      init.signal.addEventListener("abort", () => reject(new Error("aborted")));
    });
  const timedOut = await checkProviderHealth(
    { type: "openai", baseUrl: "https://api.example.test/v1", apiKey: "k-12345", model: "m" },
    { fetchImpl: hanging, now: () => 1, timeoutMs: 20 },
  );
  assert.equal(timedOut.ok, false);
  assert.match(timedOut.detail, /No answer within/);

  let called = false;
  const badUrl = await checkProviderHealth(
    { type: "openai", baseUrl: "not a url", apiKey: "", model: "" },
    { fetchImpl: async () => { called = true; return OK_RES; } },
  );
  assert.equal(badUrl.ok, false);
  assert.match(badUrl.detail, /Base URL/);
  assert.equal(called, false);

  const noUrl = await checkProviderHealth({ type: "openai", baseUrl: "", apiKey: "", model: "m" });
  assert.equal(noUrl.ok, false);
  assert.match(noUrl.detail, /Base URL/);
});

test("redactHealthDetail removes the key and key-shaped tokens", () => {
  const out = redactHealthDetail("bad sk-abcdefgh12345678 and my-secret-key", "my-secret-key");
  assert.ok(!out.includes("sk-abcdefgh12345678"));
  assert.ok(!out.includes("my-secret-key"));
  assert.ok(out.includes("[key]"));
});
