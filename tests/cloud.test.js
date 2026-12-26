// Trust5 Cloud prototype tests: accounts, workspaces, BYOK encryption,
// tasks, metering and plan entitlements over the real HTTP service.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCloudService } from "../service/cloud-server.mjs";
import { CloudStore, PLANS, periodKey, planFor, CloudError } from "../service/cloud-store.mjs";

const SECRET = "test-cloud-secret-at-least-16";
const ADMIN = "admin-test-token";

function tmpDir() {
  return mkdtempSync(join(tmpdir(), "trust5-cloud-"));
}

async function start(t, opts = {}) {
  const dir = opts.dataDir || tmpDir();
  const app = createCloudService({ dataDir: dir, secret: opts.secret || SECRET, adminToken: opts.adminToken ?? ADMIN });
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
    return { status: res.status, body: await res.json() };
  };
  return { app, dir, url: info.url, call };
}

async function signup(call, email = "owner@example.com") {
  const res = await call("POST", "/v1/auth/signup", { email, password: "correct horse battery", name: "Owner" });
  assert.equal(res.status, 201);
  return { token: res.body.token, account: res.body.account, workspaceId: res.body.workspace.id };
}

test("cloud plans: free and pro limits and period key", () => {
  assert.equal(planFor("free").hostedTokensPerMonth, 20000);
  assert.equal(planFor("pro").premium, true);
  assert.equal(PLANS.pro.tasksPerMonth > PLANS.free.tasksPerMonth, true);
  assert.equal(periodKey(Date.UTC(2026, 11, 20)), "2026-12");
  assert.throws(() => planFor("gold"), (e) => e instanceof CloudError && e.code === "bad_plan");
});

test("cloud store needs a long secret", () => {
  const dir = tmpDir();
  try {
    assert.throws(() => new CloudStore(dir, { secret: "short" }), (e) => e.code === "bad_secret");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cloud auth: signup, login, logout and bad credentials", async (t) => {
  const { call } = await start(t);
  const { token, account } = await signup(call);
  assert.equal(account.email, "owner@example.com");
  const me = await call("GET", "/v1/me", undefined, token);
  assert.equal(me.status, 200);
  assert.equal(me.body.workspaces.length, 1);
  assert.equal(me.body.workspaces[0].entitlements.plan, "free");
  assert.equal(me.body.workspaces[0].entitlements.limits.hostedTokensPerMonth, 20000);

  assert.equal((await call("POST", "/v1/auth/signup", { email: "OWNER@example.com", password: "another long password" })).status, 409);
  assert.equal((await call("POST", "/v1/auth/signup", { email: "not-an-email", password: "another long password" })).status, 400);
  assert.equal((await call("POST", "/v1/auth/signup", { email: "x@example.com", password: "short" })).status, 400);
  assert.equal((await call("POST", "/v1/auth/login", { email: "owner@example.com", password: "wrong password!" })).status, 401);
  assert.equal((await call("GET", "/v1/me")).status, 401);

  const login = await call("POST", "/v1/auth/login", { email: "owner@example.com", password: "correct horse battery" });
  assert.equal(login.status, 200);
  assert.ok(login.body.token);
  assert.ok(login.body.token !== token);
  assert.equal((await call("POST", "/v1/auth/logout", undefined, login.body.token)).status, 200);
  assert.equal((await call("GET", "/v1/me", undefined, login.body.token)).status, 401);
  assert.equal((await call("GET", "/v1/me", undefined, token)).status, 200);
});

test("cloud workspaces: free limit, admin plan upgrade, pro limit and isolation", async (t) => {
  const { call } = await start(t);
  const a = await signup(call, "a@example.com");
  const b = await signup(call, "b@example.com");
  const blocked = await call("POST", "/v1/workspaces", { name: "Second" }, a.token);
  assert.equal(blocked.status, 402);
  assert.equal(blocked.body.error.code, "plan_limit");

  // Plan changes are admin-only; customers cannot upgrade themselves.
  const noAdmin = await call("POST", `/v1/admin/workspaces/${a.workspaceId}/plan`, { plan: "pro" });
  assert.equal(noAdmin.status, 403);
  const wrongAdmin = await call("POST", `/v1/admin/workspaces/${a.workspaceId}/plan`, { plan: "pro" }, undefined, { "x-admin-token": "nope" });
  assert.equal(wrongAdmin.status, 403);
  const upgrade = await call("POST", `/v1/admin/workspaces/${a.workspaceId}/plan`, { plan: "pro" }, undefined, { "x-admin-token": ADMIN });
  assert.equal(upgrade.status, 200);
  assert.equal(upgrade.body.workspace.entitlements.plan, "pro");
  assert.equal(upgrade.body.workspace.entitlements.premium, true);
  assert.equal(upgrade.body.workspace.entitlements.limits.maxConcurrentTasks, 3);

  const second = await call("POST", "/v1/workspaces", { name: "Second" }, a.token);
  assert.equal(second.status, 201);
  const wsB = await call("GET", `/v1/workspaces/${a.workspaceId}`, undefined, b.token);
  assert.equal(wsB.status, 404, "another account cannot read the workspace");
  assert.equal((await call("GET", `/v1/workspaces/${a.workspaceId}/entitlements`, undefined, b.token)).status, 404);
});

test("cloud BYOK: key is encrypted at rest, never returned, and can be read only server-side", async (t) => {
  const { call, app, dir } = await start(t, { keep: true });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { token, workspaceId } = await signup(call);
  const secretKey = "sk-live-plaintext-key-value-123456";
  const put = await call("PUT", `/v1/workspaces/${workspaceId}/byok`, {
    provider: "openai", apiKey: secretKey, baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini",
  }, token);
  assert.equal(put.status, 200);
  assert.equal(put.body.byok.configured, true);
  assert.equal(put.body.byok.provider, "openai");
  assert.ok(!JSON.stringify(put.body).includes(secretKey));

  const got = await call("GET", `/v1/workspaces/${workspaceId}/byok`, undefined, token);
  assert.equal(got.status, 200);
  assert.ok(got.body.byok.fingerprint);
  assert.ok(!JSON.stringify(got.body).includes(secretKey));

  const onDisk = readFileSync(join(dir, "cloud.db")).toString("latin1");
  assert.ok(!onDisk.includes(secretKey), "plaintext key must not be in the database file");
  assert.equal(app.store.getByokSecret(workspaceId).apiKey, secretKey);

  // Bad inputs are refused.
  assert.equal((await call("PUT", `/v1/workspaces/${workspaceId}/byok`, { provider: "openai", apiKey: "short" }, token)).status, 400);
  assert.equal((await call("PUT", `/v1/workspaces/${workspaceId}/byok`, { provider: "openai", apiKey: "long-enough-key", baseUrl: "ftp://bad" }, token)).status, 400);
  assert.equal((await call("PUT", `/v1/workspaces/${workspaceId}/byok`, { apiKey: "long-enough-key" }, token)).status, 400);
});

test("cloud tasks: free worker, claim, concurrency, progress, metering, complete", async (t) => {
  const { call } = await start(t);
  const { token, workspaceId } = await signup(call);

  assert.equal((await call("POST", `/v1/workspaces/${workspaceId}/tasks`, { prompt: "  " }, token)).status, 400);
  assert.equal((await call("POST", `/v1/workspaces/${workspaceId}/tasks`, { prompt: "x", runner: "magic" }, token)).status, 400);
  assert.equal((await call("POST", `/v1/workspaces/${workspaceId}/tasks`, { prompt: "Do a thing", runner: "byok" }, token)).status, 400, "BYOK runner needs a key");

  const created = await call("POST", `/v1/workspaces/${workspaceId}/tasks`, { title: "Research", prompt: "Research trains", runner: "free" }, token);
  assert.equal(created.status, 201);
  const taskId = created.body.task.id;
  assert.equal(created.body.task.status, "queued");

  const claimed = await call("POST", `/v1/workspaces/${workspaceId}/tasks/claim`, { worker: "free-1" }, token);
  assert.equal(claimed.status, 200);
  assert.equal(claimed.body.task.id, taskId);
  assert.equal(claimed.body.task.status, "running");
  assert.equal((await call("POST", `/v1/workspaces/${workspaceId}/tasks/claim`, { worker: "free-2" }, token)).body.task, null);

  // Second queued task cannot start while the free plan's one slot is busy.
  const second = await call("POST", `/v1/workspaces/${workspaceId}/tasks`, { prompt: "Second task" }, token);
  assert.equal(second.status, 201);
  const busy = await call("POST", `/v1/workspaces/${workspaceId}/tasks/claim`, { worker: "free-2" }, token);
  assert.equal(busy.status, 429);
  assert.equal(busy.body.error.code, "limit_concurrency");

  assert.equal((await call("POST", `/v1/tasks/${taskId}/progress`, { text: "Halfway" }, token)).body.task.progress, "Halfway");

  // Free worker with no BYOK key uses the hosted allowance.
  const usage = await call("POST", `/v1/tasks/${taskId}/usage`, { tokensIn: 1000, tokensOut: 500, provider: "trust5", model: "free-worker" }, token);
  assert.equal(usage.status, 200);
  assert.equal(usage.body.event.chargedTokens, 1500);
  assert.equal(usage.body.entitlements.usage.hostedTokensUsed, 1500);
  assert.equal(usage.body.entitlements.usage.hostedTokensRemaining, 18500);
  assert.equal(usage.body.entitlements.usage.tasksUsed, 2);
  assert.equal(usage.body.entitlements.usage.tasksRemaining, 18);

  const done = await call("POST", `/v1/tasks/${taskId}/complete`, { result: "Found three sources" }, token);
  assert.equal(done.status, 200);
  assert.equal(done.body.task.status, "done");
  assert.equal((await call("POST", `/v1/tasks/${taskId}/complete`, { result: "again" }, token)).status, 409);

  const list = await call("GET", `/v1/workspaces/${workspaceId}/tasks`, undefined, token);
  assert.equal(list.body.tasks.length, 2);
  const summary = await call("GET", `/v1/workspaces/${workspaceId}/usage`, undefined, token);
  assert.equal(summary.status, 200);
  assert.equal(summary.body.events.length, 1);
  assert.equal(summary.body.entitlements.usage.hostedTokensUsed, 1500);
  assert.equal((await call("GET", `/v1/workspaces/${workspaceId}/usage?period=bad`, undefined, token)).status, 400);
});

test("cloud metering: hosted allowance stops overspend; BYOK usage is metered but not charged", async (t) => {
  const { call } = await start(t);
  const { token, workspaceId } = await signup(call);
  await call("PUT", `/v1/workspaces/${workspaceId}/byok`, { provider: "openai", apiKey: "sk-own-key-12345678" }, token);

  const byokTask = await call("POST", `/v1/workspaces/${workspaceId}/tasks`, { prompt: "Use my key", runner: "byok" }, token);
  assert.equal(byokTask.status, 201);
  await call("POST", `/v1/workspaces/${workspaceId}/tasks/claim`, { taskId: byokTask.body.task.id, worker: "byok-1" }, token);
  const byokUsage = await call("POST", `/v1/tasks/${byokTask.body.task.id}/usage`, { tokensIn: 15000, tokensOut: 5000, provider: "openai", model: "gpt-4o-mini" }, token);
  assert.equal(byokUsage.status, 200);
  assert.equal(byokUsage.body.event.chargedTokens, 0);
  assert.equal(byokUsage.body.entitlements.usage.byokTokensUsed, 20000);
  assert.equal(byokUsage.body.entitlements.usage.hostedTokensUsed, 0);
  await call("POST", `/v1/tasks/${byokTask.body.task.id}/complete`, { result: "done" }, token);

  // Free worker with a BYOK key is also not charged to the hosted allowance.
  const freeTask = await call("POST", `/v1/workspaces/${workspaceId}/tasks`, { prompt: "Free worker", runner: "free" }, token);
  await call("POST", `/v1/workspaces/${workspaceId}/tasks/claim`, { taskId: freeTask.body.task.id, worker: "free-1" }, token);
  const freeUsage = await call("POST", `/v1/tasks/${freeTask.body.task.id}/usage`, { tokensIn: 12000, tokensOut: 3000 }, token);
  assert.equal(freeUsage.body.event.chargedTokens, 0);
  assert.equal(freeUsage.body.entitlements.usage.freeWorkerTokensUsed, 15000);
  assert.equal(freeUsage.body.entitlements.usage.hostedTokensUsed, 0);
  await call("POST", `/v1/tasks/${freeTask.body.task.id}/complete`, { result: "done" }, token);

  // Hosted runner has a 20,000 token free allowance and cannot exceed it.
  const hostedTask = await call("POST", `/v1/workspaces/${workspaceId}/tasks`, { prompt: "Hosted model", runner: "hosted" }, token);
  assert.equal(hostedTask.status, 201);
  await call("POST", `/v1/workspaces/${workspaceId}/tasks/claim`, { taskId: hostedTask.body.task.id, worker: "hosted-1" }, token);
  const over = await call("POST", `/v1/tasks/${hostedTask.body.task.id}/usage`, { tokensIn: 15000, tokensOut: 6000 }, token);
  assert.equal(over.status, 402);
  assert.equal(over.body.error.code, "allowance_exceeded");
  const exact = await call("POST", `/v1/tasks/${hostedTask.body.task.id}/usage`, { tokensIn: 15000, tokensOut: 5000 }, token);
  assert.equal(exact.status, 200);
  assert.equal(exact.body.entitlements.usage.hostedTokensRemaining, 0);
  const blocked = await call("POST", `/v1/workspaces/${workspaceId}/tasks`, { prompt: "Another hosted task", runner: "hosted" }, token);
  assert.equal(blocked.status, 402, "no hosted allowance left blocks new hosted tasks");
  // A BYOK task is still allowed when hosted allowance is empty.
  const stillOk = await call("POST", `/v1/workspaces/${workspaceId}/tasks`, { prompt: "BYOK still works", runner: "byok" }, token);
  assert.equal(stillOk.status, 201);
  // Bad usage values are refused.
  assert.equal((await call("POST", `/v1/tasks/${hostedTask.body.task.id}/usage`, { tokensIn: -1, tokensOut: 5 }, token)).status, 400);
  assert.equal((await call("POST", `/v1/tasks/${hostedTask.body.task.id}/usage`, { tokensIn: 0, tokensOut: 0 }, token)).status, 400);
});

test("cloud quotas: task quota and cancel/fail transitions; other accounts cannot touch tasks", async (t) => {
  const { call } = await start(t);
  const a = await signup(call, "a@example.com");
  const b = await signup(call, "b@example.com");

  for (let i = 0; i < 20; i++) {
    const res = await call("POST", `/v1/workspaces/${a.workspaceId}/tasks`, { prompt: "Task " + i, runner: "free" }, a.token);
    assert.equal(res.status, 201, "task " + i);
  }
  const over = await call("POST", `/v1/workspaces/${a.workspaceId}/tasks`, { prompt: "One too many" }, a.token);
  assert.equal(over.status, 402);
  assert.equal(over.body.error.code, "task_quota");

  const queued = (await call("GET", `/v1/workspaces/${a.workspaceId}/tasks?status=queued`, undefined, a.token)).body.tasks;
  const id = queued[0].id;
  assert.equal((await call("GET", `/v1/tasks/${id}`, undefined, b.token)).status, 404);
  assert.equal((await call("POST", `/v1/tasks/${id}/cancel`, {}, b.token)).status, 404);
  assert.equal((await call("POST", `/v1/tasks/${id}/cancel`, {}, a.token)).body.task.status, "cancelled");
  assert.equal((await call("POST", `/v1/tasks/${id}/fail`, { error: "x" }, a.token)).status, 409, "only running tasks can fail");

  const running = await call("POST", `/v1/workspaces/${a.workspaceId}/tasks/claim`, { worker: "w" }, a.token);
  assert.equal(running.status, 200);
  const failed = await call("POST", `/v1/tasks/${running.body.task.id}/fail`, { error: "model down" }, a.token);
  assert.equal(failed.body.task.status, "failed");
  assert.equal(failed.body.task.error, "model down");
});
