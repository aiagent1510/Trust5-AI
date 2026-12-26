// Trust5 Cloud production pieces: rate limits, email verification, password
// reset, signed billing webhook and the hosted worker. All run locally over
// the real HTTP server and a temporary SQLite file.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCloudService } from "../service/cloud-server.mjs";
import { CloudStore, CloudError } from "../service/cloud-store.mjs";
import { createCloudWorker } from "../service/cloud-worker.mjs";
import { signWebhook, verifyWebhookSignature, planChangeFromEvent, WEBHOOK_TOLERANCE_SEC } from "../service/cloud-billing.mjs";

const SECRET = "test-cloud-secret-at-least-16";
const ADMIN = "admin-test-token";
const HOOK_SECRET = "whsec_test_secret_value_1234567890";

function tmpDir() {
  return mkdtempSync(join(tmpdir(), "trust5-cloud-prod-"));
}

async function start(t, opts = {}) {
  const dir = opts.dataDir || tmpDir();
  const app = createCloudService({
    dataDir: dir,
    secret: SECRET,
    adminToken: opts.adminToken ?? ADMIN,
    webhookSecret: opts.webhookSecret ?? HOOK_SECRET,
    mailer: opts.mailer,
    requireEmailVerification: opts.requireEmailVerification || false,
    devTokens: opts.devTokens || false,
    rateLimit: opts.rateLimit || {},
    quiet: true,
  });
  const info = await app.listen(0);
  t.after(async () => { await app.close(); if (!opts.keep) rmSync(dir, { recursive: true, force: true }); });
  const call = async (method, path, body, token, extra = {}) => {
    const res = await fetch(`${info.url}${path}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...extra,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json(), headers: res.headers };
  };
  return { app, dir, url: info.url, call };
}

async function postWebhook(url, rawBody, header) {
  const res = await fetch(`${url}/v1/billing/webhook`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(header ? { "stripe-signature": header } : {}) },
    body: rawBody,
  });
  return { status: res.status, body: await res.json() };
}

function mailCapture() {
  const sent = [];
  const mailer = async (msg) => { sent.push(msg); };
  return { sent, mailer };
}

test("cloud rate limit: auth routes refuse excess requests with retry-after", async (t) => {
  const { call } = await start(t, { rateLimit: { max: 3, emailMax: 2 } });
  const body = { email: "limit@example.com", password: "correct horse battery" };
  for (let i = 0; i < 2; i++) {
    const r = await call("POST", "/v1/auth/signup", body);
    assert.equal(r.status === 201 || r.status === 409, true, "first two requests are handled");
  }
  // A third signup from the same address, different path budget is fine; a
  // fourth is stopped by the per-path limit.
  const third = await call("POST", "/v1/auth/signup", body);
  assert.equal(third.status === 409 || third.status === 429, true);
  const fourth = await call("POST", "/v1/auth/signup", body);
  assert.equal(fourth.status, 429);
  assert.equal(fourth.body.error.code, "rate_limited");
  assert.ok(Number(fourth.headers.get("retry-after")) >= 1);
  // Per-email limit on login: 2 attempts for the same email, then 429.
  await call("POST", "/v1/auth/login", { email: "limit@example.com", password: "wrong password!" });
  await call("POST", "/v1/auth/login", { email: "limit@example.com", password: "wrong password!" });
  const blocked = await call("POST", "/v1/auth/login", { email: "limit@example.com", password: "wrong password!" });
  assert.equal(blocked.status, 429);
});

test("cloud email verification: token works once, resend and verified state", async (t) => {
  const { sent, mailer } = mailCapture();
  const { call } = await start(t, { mailer });
  const res = await call("POST", "/v1/auth/signup", { email: "verify@example.com", password: "correct horse battery" });
  assert.equal(res.status, 201);
  assert.equal(res.body.account.emailVerified, false);
  assert.equal(res.body.emailSent, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].kind, "verify");
  assert.equal(sent[0].to, "verify@example.com");
  assert.ok(sent[0].text.includes(res.body.devToken || sent[0].token));
  const verifyToken = sent[0].token;

  // The raw token never lives in the database.
  assert.equal(res.body.devToken, undefined, "dev tokens are off by default");
  const verified = await call("POST", "/v1/auth/verify-email", { token: verifyToken });
  assert.equal(verified.status, 200);
  assert.equal(verified.body.account.emailVerified, true);
  const me = await call("GET", "/v1/me", undefined, res.body.token);
  assert.equal(me.body.account.emailVerified, true);

  assert.equal((await call("POST", "/v1/auth/verify-email", { token: verifyToken })).status, 400, "token is single-use");
  assert.equal((await call("POST", "/v1/auth/verify-email", { token: "not-a-token" })).status, 400);
  const resend = await call("POST", "/v1/auth/resend-verification", undefined, res.body.token);
  assert.equal(resend.status, 400);
  assert.equal(resend.body.error.code, "already_verified");
});

test("cloud require-verification mode: no session until verified, then login works", async (t) => {
  const { sent, mailer } = mailCapture();
  const { call } = await start(t, { mailer, requireEmailVerification: true });
  const res = await call("POST", "/v1/auth/signup", { email: "strict@example.com", password: "correct horse battery" });
  assert.equal(res.status, 201);
  assert.equal(res.body.verificationRequired, true);
  assert.equal(res.body.token, undefined, "no session token before verification");
  const early = await call("POST", "/v1/auth/login", { email: "strict@example.com", password: "correct horse battery" });
  assert.equal(early.status, 403);
  assert.equal(early.body.error.code, "email_not_verified");

  const verified = await call("POST", "/v1/auth/verify-email", { token: sent[0].token });
  assert.equal(verified.status, 200);
  const login = await call("POST", "/v1/auth/login", { email: "strict@example.com", password: "correct horse battery" });
  assert.equal(login.status, 200);
  assert.ok(login.body.token);
});

test("cloud password reset: no account probe, single-use token, old sessions end", async (t) => {
  const { sent, mailer } = mailCapture();
  const { call } = await start(t, { mailer });
  const signup = await call("POST", "/v1/auth/signup", { email: "reset@example.com", password: "correct horse battery" });
  const oldToken = signup.body.token;
  assert.equal(sent.length, 1, "signup sends the verification mail");
  sent.length = 0;

  const unknown = await call("POST", "/v1/auth/forgot-password", { email: "nobody@example.com" });
  assert.equal(unknown.status, 202);
  assert.equal(unknown.body.ok, true);
  assert.equal(unknown.body.emailSent, false);
  assert.equal(sent.length, 0, "no mail for unknown account");

  const forgot = await call("POST", "/v1/auth/forgot-password", { email: "reset@example.com" });
  assert.equal(forgot.status, 202);
  assert.equal(forgot.body.emailSent, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].kind, "reset");
  const resetToken = sent[0].token;

  assert.equal((await call("POST", "/v1/auth/reset-password", { token: resetToken, password: "short" })).status, 400);
  assert.equal((await call("POST", "/v1/auth/reset-password", { token: "wrong-token-value", password: "brand new long password" })).status, 400);
  const done = await call("POST", "/v1/auth/reset-password", { token: resetToken, password: "brand new long password" });
  assert.equal(done.status, 200);
  assert.equal((await call("POST", "/v1/auth/reset-password", { token: resetToken, password: "another long password" })).status, 400, "reset token is single-use");

  // Every old session is signed out, and only the new password works.
  assert.equal((await call("GET", "/v1/me", undefined, oldToken)).status, 401);
  assert.equal((await call("POST", "/v1/auth/login", { email: "reset@example.com", password: "correct horse battery" })).status, 401);
  const login = await call("POST", "/v1/auth/login", { email: "reset@example.com", password: "brand new long password" });
  assert.equal(login.status, 200);
});

test("cloud billing signature: valid, wrong secret, stale and tampered are separated", () => {
  const raw = JSON.stringify({ id: "evt_1", type: "checkout.session.completed" });
  const nowSec = 1_800_000_000;
  const header = signWebhook(raw, HOOK_SECRET, nowSec);
  assert.equal(verifyWebhookSignature(raw, header, HOOK_SECRET, { now: nowSec * 1000 }).timestamp, nowSec);
  assert.throws(() => verifyWebhookSignature(raw + " ", header, HOOK_SECRET, { now: nowSec * 1000 }), (e) => e.code === "bad_signature");
  assert.throws(() => verifyWebhookSignature(raw, header, "another-secret", { now: nowSec * 1000 }), (e) => e.code === "bad_signature");
  assert.throws(() => verifyWebhookSignature(raw, header, HOOK_SECRET, { now: (nowSec + WEBHOOK_TOLERANCE_SEC + 1) * 1000 }), (e) => e.code === "stale_signature");
  assert.throws(() => verifyWebhookSignature(raw, "", HOOK_SECRET, { now: nowSec * 1000 }), (e) => e.code === "bad_signature");
  assert.throws(() => verifyWebhookSignature(raw, header, "", { now: nowSec * 1000 }), (e) => e.code === "billing_not_configured");
});

test("cloud billing webhook: checkout sets Pro, replay is ignored, cancellation returns to Free", async (t) => {
  const { call, url } = await start(t);
  const signup = await call("POST", "/v1/auth/signup", { email: "buyer@example.com", password: "correct horse battery" });
  const workspaceId = signup.body.workspace.id;
  assert.equal(signup.body.workspace.entitlements.plan, "free");

  const checkout = { id: "evt_checkout_1", type: "checkout.session.completed", data: { object: { mode: "subscription", metadata: { workspaceId, plan: "pro" } } } };
  const raw = JSON.stringify(checkout);
  // No signature and a wrong signature are refused.
  assert.equal((await postWebhook(url, raw)).status, 400);
  assert.equal((await postWebhook(url, raw, signWebhook(raw, "wrong-secret"))).status, 400);

  const ok = await postWebhook(url, raw, signWebhook(raw, HOOK_SECRET));
  assert.equal(ok.status, 200);
  assert.equal(ok.body.workspace.plan, "pro");
  const me = await call("GET", "/v1/me", undefined, signup.body.token);
  assert.equal(me.body.workspaces[0].plan, "pro");
  assert.equal(me.body.workspaces[0].entitlements.premium, true);

  // Replaying the same event id does nothing.
  const dup = await postWebhook(url, raw, signWebhook(raw, HOOK_SECRET));
  assert.equal(dup.status, 200);
  assert.equal(dup.body.duplicate, true);

  // A subscription update to canceled puts the workspace back on Free.
  const canceled = { id: "evt_sub_2", type: "customer.subscription.updated", data: { object: { status: "canceled", metadata: { workspaceId } } } };
  const raw2 = JSON.stringify(canceled);
  const down = await postWebhook(url, raw2, signWebhook(raw2, HOOK_SECRET));
  assert.equal(down.status, 200);
  assert.equal(down.body.workspace.plan, "free");

  // Deletion is also Free, and an unknown event type is ignored.
  const del = { id: "evt_sub_3", type: "customer.subscription.deleted", data: { object: { metadata: { workspaceId } } } };
  const raw3 = JSON.stringify(del);
  assert.equal((await postWebhook(url, raw3, signWebhook(raw3, HOOK_SECRET))).body.workspace.plan, "free");
  const other = { id: "evt_other_4", type: "invoice.paid", data: { object: {} } };
  const raw4 = JSON.stringify(other);
  const ignored = await postWebhook(url, raw4, signWebhook(raw4, HOOK_SECRET));
  assert.equal(ignored.status, 200);
  assert.equal(ignored.body.ignored, true);

  // An event for a workspace that does not exist is refused and not recorded.
  const missing = { id: "evt_missing_5", type: "checkout.session.completed", data: { object: { metadata: { workspaceId: "no-such-workspace" } } } };
  const raw5 = JSON.stringify(missing);
  assert.equal((await postWebhook(url, raw5, signWebhook(raw5, HOOK_SECRET))).status, 404);
  assert.equal(planChangeFromEvent({ type: "checkout.session.completed", data: { object: { metadata: {} } } }), null);
});

test("cloud billing webhook: disabled when no secret is configured", async (t) => {
  const { url } = await start(t, { webhookSecret: "" });
  const raw = JSON.stringify({ id: "evt_x", type: "checkout.session.completed" });
  const res = await postWebhook(url, raw, "t=1,v1=" + "0".repeat(64));
  assert.equal(res.status, 503);
  assert.equal(res.body.error.code, "billing_not_configured");
  const health = await (await fetch(`${url}/health`)).json();
  assert.equal(health.payments, "not-configured");
});

function fakeModel({ answer = "Here is the answer.", tokensIn = 100, tokensOut = 20, fail = false } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    if (fail) return { ok: false, status: 500, text: async () => "upstream exploded" };
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        choices: [{ message: { role: "assistant", content: answer } }],
        usage: { prompt_tokens: tokensIn, completion_tokens: tokensOut },
      }),
    };
  };
  return { calls, fetchImpl };
}

test("cloud worker: hosted task calls the model, records metered usage and finishes", async (t) => {
  const { call, app } = await start(t);
  const signup = await call("POST", "/v1/auth/signup", { email: "worker@example.com", password: "correct horse battery" });
  const token = signup.body.token;
  const workspaceId = signup.body.workspace.id;
  const created = await call("POST", `/v1/workspaces/${workspaceId}/tasks`, { title: "Hosted", prompt: "What is Trust5?", runner: "hosted" }, token);
  assert.equal(created.status, 201);
  const taskId = created.body.task.id;

  const model = fakeModel({ answer: "Trust5 is a browser agent.", tokensIn: 120, tokensOut: 30 });
  const worker = createCloudWorker({
    store: app.store,
    workerId: "test-hosted",
    hosted: { baseUrl: "https://hosted.example/v1/", apiKey: "hosted-key", model: "hosted-model-1" },
    fetchImpl: model.fetchImpl,
  });
  const results = await worker.drain();
  assert.equal(results.length, 1);
  assert.equal(results[0].status, "done");
  assert.equal(model.calls.length, 1);
  assert.equal(model.calls[0].url, "https://hosted.example/v1/chat/completions");
  assert.equal(model.calls[0].init.headers.authorization, "Bearer hosted-key");
  assert.equal(model.calls[0].body.model, "hosted-model-1");

  const task = await call("GET", `/v1/tasks/${taskId}`, undefined, token);
  assert.equal(task.body.task.status, "done");
  assert.equal(task.body.task.result, "Trust5 is a browser agent.");
  assert.equal(task.body.task.worker, "test-hosted");
  const usage = await call("GET", `/v1/workspaces/${workspaceId}/usage`, undefined, token);
  assert.equal(usage.body.events.length, 1);
  assert.equal(usage.body.events[0].chargedTokens, 150);
  assert.equal(usage.body.events[0].tokensIn, 120);
  assert.equal(usage.body.events[0].provider, "hosted");
  assert.equal(usage.body.entitlements.usage.hostedTokensUsed, 150);
  // Queue is empty now.
  assert.deepEqual(await worker.drain(), []);
});

test("cloud worker: BYOK task uses the decrypted key and is not charged hosted tokens", async (t) => {
  const { call, app } = await start(t);
  const signup = await call("POST", "/v1/auth/signup", { email: "byok@example.com", password: "correct horse battery" });
  const token = signup.body.token;
  const workspaceId = signup.body.workspace.id;
  await call("PUT", `/v1/workspaces/${workspaceId}/byok`, {
    provider: "openai", apiKey: "sk-owner-key-12345678", baseUrl: "https://byok.example/v1", model: "owner-model",
  }, token);
  const created = await call("POST", `/v1/workspaces/${workspaceId}/tasks`, { prompt: "Use my own key", runner: "byok" }, token);
  const taskId = created.body.task.id;

  const model = fakeModel({ answer: "BYOK answer", tokensIn: 5000, tokensOut: 1000 });
  const worker = createCloudWorker({
    store: app.store,
    hosted: null, // no hosted model configured; BYOK must still work
    fetchImpl: model.fetchImpl,
  });
  const [result] = await worker.drain();
  assert.equal(result.status, "done");
  assert.equal(model.calls[0].url, "https://byok.example/v1/chat/completions");
  assert.equal(model.calls[0].init.headers.authorization, "Bearer sk-owner-key-12345678");
  assert.equal(model.calls[0].body.model, "owner-model");

  const task = await call("GET", `/v1/tasks/${taskId}`, undefined, token);
  assert.equal(task.body.task.status, "done");
  assert.equal(task.body.task.result, "BYOK answer");
  const usage = await call("GET", `/v1/workspaces/${workspaceId}/usage`, undefined, token);
  assert.equal(usage.body.events[0].chargedTokens, 0);
  assert.equal(usage.body.events[0].runner, "byok");
  assert.equal(usage.body.entitlements.usage.byokTokensUsed, 6000);
  assert.equal(usage.body.entitlements.usage.hostedTokensUsed, 0);
});

test("cloud worker: missing hosted model and model errors fail the task with a clear reason", async (t) => {
  const { call, app } = await start(t);
  const signup = await call("POST", "/v1/auth/signup", { email: "fail@example.com", password: "correct horse battery" });
  const token = signup.body.token;
  const workspaceId = signup.body.workspace.id;
  const first = await call("POST", `/v1/workspaces/${workspaceId}/tasks`, { prompt: "No hosted model", runner: "hosted" }, token);
  const noModel = createCloudWorker({ store: app.store, hosted: null, fetchImpl: async () => { throw new Error("must not be called"); } });
  const [r1] = await noModel.drain();
  assert.equal(r1.status, "failed");
  const t1 = await call("GET", `/v1/tasks/${first.body.task.id}`, undefined, token);
  assert.equal(t1.body.task.status, "failed");
  assert.match(t1.body.task.error, /Hosted model is not configured/);

  const second = await call("POST", `/v1/workspaces/${workspaceId}/tasks`, { prompt: "Upstream fails", runner: "hosted" }, token);
  const bad = fakeModel({ fail: true });
  const worker = createCloudWorker({
    store: app.store,
    hosted: { baseUrl: "https://hosted.example/v1", apiKey: "k", model: "m" },
    fetchImpl: bad.fetchImpl,
  });
  const [r2] = await worker.drain();
  assert.equal(r2.status, "failed");
  const t2 = await call("GET", `/v1/tasks/${second.body.task.id}`, undefined, token);
  assert.equal(t2.body.task.status, "failed");
  assert.match(t2.body.task.error, /Model call failed \(500\)/);
  const usage = await call("GET", `/v1/workspaces/${workspaceId}/usage`, undefined, token);
  assert.equal(usage.body.events.length, 0, "failed calls record no usage");
});

test("cloud schema migration: an old database without email_verified is upgraded in place", async () => {
  const dir = tmpDir();
  const { DatabaseSync } = await import("node:sqlite");
  const old = new DatabaseSync(join(dir, "cloud.db"));
  old.exec(`CREATE TABLE accounts (
    id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL DEFAULT '',
    password_hash TEXT NOT NULL, password_salt TEXT NOT NULL, created_at INTEGER NOT NULL
  )`);
  old.close();
  try {
    const store = new CloudStore(dir, { secret: SECRET });
    const cols = store.db.prepare("PRAGMA table_info(accounts)").all().map((c) => c.name);
    assert.ok(cols.includes("email_verified"));
    const { account } = store.createAccount({ email: "migrated@example.com", password: "correct horse battery" });
    assert.equal(account.emailVerified, false);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
