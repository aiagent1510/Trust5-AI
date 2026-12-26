// Trust5 Managed AI gateway: the cloud server exposes an OpenAI-compatible
// endpoint behind the customer's Cloud session, meters hosted tokens against
// the plan allowance, and the extension can check and provision it.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { createCloudService, estimateTokens } from "../service/cloud-server.mjs";

const SECRET = "test-cloud-secret-at-least-16";
const PASSWORD = "correct horse battery";

function tmpDir() {
  return mkdtempSync(join(tmpdir(), "trust5-cloud-ai-"));
}

async function startCloud(t, ai = undefined) {
  const dir = tmpDir();
  const app = createCloudService({ dataDir: dir, secret: SECRET, quiet: true, ai });
  const info = await app.listen(0);
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const call = async (method, path, body, token) => {
    const res = await fetch(`${info.url}${path}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, body: parsed, headers: res.headers, text };
  };
  return { app, url: info.url, call };
}

async function signup(call, email = "managed@example.com") {
  const res = await call("POST", "/v1/auth/signup", { email, password: PASSWORD });
  assert.equal(res.status, 201);
  return { token: res.body.token, account: res.body.account, workspaceId: res.body.workspace.id };
}

async function fakeUpstream(t) {
  const seen = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    seen.push({ url: req.url, auth: req.headers.authorization, body });
    if (req.headers.authorization !== "Bearer test-upstream-key") {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "bad key" } }));
      return;
    }
    if (body.stream) {
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Hello " } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "from Managed AI" } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 30, completion_tokens: 7, total_tokens: 37 } })}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      id: "chatcmpl-test",
      object: "chat.completion",
      model: body.model,
      choices: [{ index: 0, message: { role: "assistant", content: "Managed reply" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { baseUrl: `http://127.0.0.1:${port}/v1`, seen };
}

test("managed AI gateway: not configured means status not ready and clear errors", async (t) => {
  const { call } = await startCloud(t, { apiKey: "" });
  const { token } = await signup(call);

  // No bearer token: every gateway route needs a signed-in customer.
  assert.equal((await call("GET", "/v1/ai/status")).status, 401);
  assert.equal((await call("POST", "/v1/ai/chat/completions", { messages: [{ role: "user", content: "hi" }] })).status, 401);

  const status = await call("GET", "/v1/ai/status", undefined, token);
  assert.equal(status.status, 200);
  assert.equal(status.body.ready, false);
  assert.deepEqual(status.body.models, []);
  assert.equal(status.body.usage.period.length, 7);

  const models = await call("GET", "/v1/ai/models", undefined, token);
  assert.equal(models.status, 503);
  assert.equal(models.body.error.code, "hosted_not_configured");

  const chat = await call("POST", "/v1/ai/chat/completions", { messages: [{ role: "user", content: "hi" }] }, token);
  assert.equal(chat.status, 503);
  assert.equal(chat.body.error.code, "hosted_not_configured");
});

test("managed AI gateway: non-stream chat, usage metering and quota stop", async (t) => {
  const upstream = await fakeUpstream(t);
  const { app, call } = await startCloud(t, {
    baseUrl: upstream.baseUrl,
    apiKey: "test-upstream-key",
    model: "trust5-auto",
  });
  const { token, account } = await signup(call);

  const status = await call("GET", "/v1/ai/status", undefined, token);
  assert.equal(status.status, 200);
  assert.equal(status.body.ready, true);
  assert.deepEqual(status.body.models, ["trust5-auto"]);
  assert.equal(status.body.entitlements.hostedTokensPerMonth, 20000);
  assert.equal(status.body.usage.hostedTokens, 0);

  const models = await call("GET", "/v1/ai/models", undefined, token);
  assert.equal(models.status, 200);
  assert.deepEqual(models.body, { object: "list", data: [{ id: "trust5-auto", object: "model", owned_by: "trust5" }] });

  // Bad request: messages must be a non-empty array.
  const bad = await call("POST", "/v1/ai/chat/completions", { messages: [] }, token);
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, "bad_messages");

  const first = await call("POST", "/v1/ai/chat/completions", {
    model: "some-other-model",
    messages: [{ role: "user", content: "Say hello" }],
    temperature: 0.2,
  }, token);
  assert.equal(first.status, 200);
  assert.equal(first.body.choices[0].message.content, "Managed reply");
  // The server forces its own model and upstream key; the customer token is never forwarded.
  assert.equal(upstream.seen.length, 1);
  assert.equal(upstream.seen[0].url, "/v1/chat/completions");
  assert.equal(upstream.seen[0].auth, "Bearer test-upstream-key");
  assert.equal(upstream.seen[0].body.model, "trust5-auto");
  assert.equal(upstream.seen[0].body.stream, false);

  const after = await call("GET", "/v1/ai/status", undefined, token);
  assert.equal(after.body.usage.hostedTokens, 120);
  assert.equal(after.body.entitlements.hostedTokensRemaining, 19880);
  assert.equal(app.store.usageNumbers(app.store.primaryWorkspace(account.id).id).hostedTokensUsed, 120);

  // Usage summary for the workspace reports the same hosted tokens.
  const wsId = app.store.primaryWorkspace(account.id).id;
  const usage = await call("GET", `/v1/workspaces/${wsId}/usage`, undefined, token);
  assert.equal(usage.body.entitlements.usage.hostedTokensUsed, 120);

  // Use up the rest of the free monthly allowance, then the gateway refuses.
  app.store.recordGatewayUsage(account.id, { tokensIn: 19000, tokensOut: 880 });
  const over = await call("POST", "/v1/ai/chat/completions", { messages: [{ role: "user", content: "more" }] }, token);
  assert.equal(over.status, 402);
  assert.equal(over.body.error.code, "quota_exceeded");
  assert.match(over.body.error.message, /Upgrade to Pro or switch to Free mode/);
  assert.equal(upstream.seen.length, 1, "no upstream call is made after the allowance is gone");
});

test("managed AI gateway: streaming passes SSE through and records tokens", async (t) => {
  const upstream = await fakeUpstream(t);
  const { url, call } = await startCloud(t, {
    baseUrl: upstream.baseUrl,
    apiKey: "test-upstream-key",
    model: "trust5-auto",
  });
  const { token } = await signup(call);

  const res = await fetch(`${url}/v1/ai/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ messages: [{ role: "user", content: "Say hello" }], stream: true }),
  });
  assert.equal(res.status, 200);
  assert.match(String(res.headers.get("content-type")), /text\/event-stream/);
  const text = await res.text();
  assert.match(text, /Hello /);
  assert.match(text, /from Managed AI/);
  assert.match(text, /\[DONE\]/);
  assert.equal(upstream.seen.at(-1).body.stream, true);
  assert.equal(upstream.seen.at(-1).body.model, "trust5-auto");

  // Usage is recorded after the stream ends (reported usage wins over estimates).
  const status = await call("GET", "/v1/ai/status", undefined, token);
  assert.equal(status.body.usage.hostedTokens, 37);
});

test("managed AI gateway: upstream errors are clean 502s and keys stay hidden", async (t) => {
  const { call } = await startCloud(t, {
    baseUrl: "http://127.0.0.1:9/v1",
    apiKey: "secret-upstream-key-should-not-leak",
    model: "trust5-auto",
  });
  const { token } = await signup(call);
  const res = await call("POST", "/v1/ai/chat/completions", { messages: [{ role: "user", content: "hi" }] }, token);
  assert.equal(res.status, 502);
  assert.equal(res.body.error.code, "upstream_error");
  assert.ok(!JSON.stringify(res.body).includes("secret-upstream-key"));
});

test("estimateTokens is a small positive whole number", () => {
  assert.equal(estimateTokens(""), 1);
  assert.equal(estimateTokens("abcd"), 1);
  assert.equal(estimateTokens("abcde"), 2);
});

// ── Extension side ─────────────────────────────────────────────────────────

const store = {};
function resetStore() {
  for (const k of Object.keys(store)) delete store[k];
}

globalThis.chrome = {
  runtime: { getManifest: () => ({ version: "0.23.0" }) },
  storage: {
    local: {
      get: async (key) => {
        if (typeof key === "string") return key in store ? { [key]: structuredClone(store[key]) } : {};
        if (Array.isArray(key)) {
          const out = {};
          for (const k of key) if (k in store) out[k] = structuredClone(store[k]);
          return out;
        }
        return structuredClone(store);
      },
      set: async (obj) => {
        for (const [k, v] of Object.entries(obj)) store[k] = structuredClone(v);
      },
      remove: async (keys) => {
        for (const k of Array.isArray(keys) ? keys : [keys]) delete store[k];
      },
    },
  },
};

const features = await import("../src/background/features.js");
const { STORAGE_KEY, CLOUD_SESSION_KEY, MSG, DEFAULT_CONFIG } = await import("../src/common/constants.js");
const { loadConfig } = await import("../src/background/storage.js");

test("extension: new message names exist and aiMode has a default", () => {
  assert.equal(MSG.CLOUD_AI_STATUS, "cloudAiStatus");
  assert.equal(MSG.CLOUD_AI_PROVISION, "cloudAiProvision");
  assert.equal(DEFAULT_CONFIG.aiMode.mode, "free");
  assert.equal(DEFAULT_CONFIG.aiMode.autoFallback, true);
});

test("extension: cloudAiStatus is signed out when there is no session", async () => {
  resetStore();
  const res = await features.cloudAiStatus({ fetchImpl: async () => { throw new Error("should not fetch"); } });
  assert.equal(res.ok, true);
  assert.equal(res.signedIn, false);
  assert.equal(res.ready, false);
  assert.match(res.reason, /Sign in to Trust5 Cloud/);
});

test("extension: cloudAiProvision refuses when signed out", async () => {
  resetStore();
  const res = await features.cloudAiProvision({ mode: "managed" });
  assert.equal(res.ok, false);
  assert.match(res.error, /Sign in to Trust5 Cloud/);
});

test("extension: cloudAiStatus reads the gateway status with the session token", async () => {
  resetStore();
  store[CLOUD_SESSION_KEY] = { baseUrl: "http://127.0.0.1:47810", token: "tok-123", account: { id: "a1", email: "x@example.com" } };
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return { ok: true, status: 200, json: async () => ({ ok: true, ready: true, models: ["trust5-auto"], plan: "free", usage: { period: "2026-12", hostedTokens: 42 } }) };
  };
  const res = await features.cloudAiStatus({ fetchImpl });
  assert.equal(res.ok, true);
  assert.equal(res.signedIn, true);
  assert.equal(res.ready, true);
  assert.equal(res.usage.hostedTokens, 42);
  assert.equal(calls[0].url, "http://127.0.0.1:47810/v1/ai/status");
  assert.equal(calls[0].options.headers.authorization, "Bearer tok-123");

  // A 401 means the saved session ended.
  const expired = await features.cloudAiStatus({ fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ error: { code: "unauthorized", message: "Sign in first" } }) }) });
  assert.equal(expired.signedIn, false);
  assert.equal(expired.signedOut, true);
});

test("extension: cloudAiProvision adds the managed provider, makes it active and saves the mode", async () => {
  resetStore();
  store[CLOUD_SESSION_KEY] = { baseUrl: "http://127.0.0.1:47810", token: "tok-abc", account: { id: "a1", email: "x@example.com" } };
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ ok: true, ready: true, models: ["trust5-auto"], plan: "pro", entitlements: { hostedTokensPerMonth: 1000000, hostedTokensRemaining: 999000 }, usage: { period: "2026-12", hostedTokens: 1000 } }),
  });
  const res = await features.cloudAiProvision({ mode: "hybrid" }, { fetchImpl });
  assert.equal(res.ok, true);
  assert.equal(res.mode.mode, "hybrid");
  assert.equal(res.provider.id, "trust5-managed");
  assert.equal(res.provider.baseUrl, "http://127.0.0.1:47810/v1/ai");
  assert.equal(res.provider.apiKey, "tok-abc");
  assert.equal(res.provider.model, "trust5-auto");

  const config = await loadConfig();
  const managed = config.providers.find((p) => p.id === "trust5-managed");
  assert.ok(managed, "managed provider is saved");
  assert.equal(managed.managed, true);
  assert.equal(config.activeProviderId, "trust5-managed");
  assert.equal(config.activeModel, "trust5-auto");
  assert.equal(config.aiMode.mode, "hybrid");

  // Provisioning again updates the same provider instead of adding a duplicate.
  const again = await features.cloudAiProvision({ mode: "managed" }, { fetchImpl });
  assert.equal(again.ok, true);
  const saved = await loadConfig();
  assert.equal(saved.providers.filter((p) => p.id === "trust5-managed").length, 1);
  assert.equal(saved.aiMode.mode, "managed");
  assert.equal(store[STORAGE_KEY].activeProviderId, "trust5-managed");
});

test("extension: cloudAiProvision explains when the server has Managed AI switched off", async () => {
  resetStore();
  store[CLOUD_SESSION_KEY] = { baseUrl: "http://127.0.0.1:47810", token: "tok-abc", account: { id: "a1" } };
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, ready: false, models: [] }) });
  const res = await features.cloudAiProvision({ mode: "managed" }, { fetchImpl });
  assert.equal(res.ok, false);
  assert.match(res.error, /not switched on/);
  const config = await loadConfig();
  assert.equal(config.providers.some((p) => p.id === "trust5-managed"), false);
});
