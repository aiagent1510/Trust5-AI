import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createService } from "../service/server.mjs";
import { Vault, VaultError, encryptBundle, decryptBundle } from "../service/vault.mjs";

function tmpDir() {
  return mkdtempSync(join(tmpdir(), "trust5-service-"));
}

async function start(t, opts = {}) {
  const dir = opts.dataDir || tmpDir();
  const app = createService({ dataDir: dir, token: opts.token || "test-token" });
  const info = await app.listen(0);
  t.after(async () => { await app.close(); if (!opts.keep) rmSync(dir, { recursive: true, force: true }); });
  const api = async (method, path, body) => {
    const res = await fetch(`${info.url}${path}`, {
      method,
      headers: { authorization: "Bearer test-token", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json() };
  };
  return { app, url: info.url, dir, api };
}

// ── vault crypto unit tests ─────────────────────────────────────────────

test("vault: create, lock, unlock, wrong passphrase rejected", (t) => {
  const dir = tmpDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const v = new Vault(dir);
  assert.equal(v.exists, false);
  v.create("correct horse battery");
  assert.equal(v.locked, false);
  v.upsertProvider({ id: "openai", name: "OpenAI", kind: "openai", apiKey: "sk-secret-1234567890", baseUrl: "https://api.openai.com/v1" });
  v.lock();
  assert.equal(v.locked, true);
  assert.throws(() => v.listProviders(), (e) => e instanceof VaultError && e.code === "vault_locked");
  assert.throws(() => v.unlock("wrong passphrase!"), (e) => e instanceof VaultError && e.code === "bad_key");
  v.unlock("correct horse battery");
  const list = v.listProviders();
  assert.equal(list.length, 1);
  assert.equal(list[0].hasKey, true);
  assert.ok(!JSON.stringify(list).includes("sk-secret-1234567890"), "key must not leak in list output");
  assert.equal(v.getProviderSecret("openai").apiKey, "sk-secret-1234567890");
});

test("vault: file on disk never contains the plaintext key", (t) => {
  const dir = tmpDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const v = new Vault(dir);
  v.create("another good passphrase");
  v.upsertProvider({ id: "gem", name: "Gemini", kind: "openai", apiKey: "AIzaPLAINTEXTKEYVALUE" });
  const raw = readFileSync(join(dir, "vault.json"), "utf8");
  assert.ok(raw.includes("trust5.vault.v1"));
  assert.ok(!raw.includes("AIzaPLAINTEXTKEYVALUE"));
});

test("vault: short passphrase refused, empty provider id refused, bad url refused", (t) => {
  const dir = tmpDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const v = new Vault(dir);
  assert.throws(() => v.create("short"), (e) => e.code === "passphrase_too_short");
  v.create("long enough passphrase");
  assert.throws(() => v.upsertProvider({ baseUrl: "http://x" }), (e) => e.code === "bad_id");
  assert.throws(() => v.upsertProvider({ id: "x", baseUrl: "ftp://bad" }), (e) => e.code === "bad_url");
});

test("vault: update without apiKey keeps the stored key; empty string clears it", (t) => {
  const dir = tmpDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const v = new Vault(dir);
  v.create("long enough passphrase");
  v.upsertProvider({ id: "p", name: "P", apiKey: "sk-abcdefgh1234" });
  v.upsertProvider({ id: "p", model: "new-model" });
  assert.equal(v.getProviderSecret("p").apiKey, "sk-abcdefgh1234");
  assert.equal(v.getProviderSecret("p").model, "new-model");
  v.upsertProvider({ id: "p", apiKey: "" });
  assert.equal(v.getProviderSecret("p").apiKey, "");
  assert.equal(v.removeProvider("p"), true);
  assert.equal(v.removeProvider("p"), false);
});

test("portable backup envelope: round-trips, wrong passphrase fails, format checked", () => {
  const env = encryptBundle({ hello: "world", n: 42 }, "backup passphrase");
  assert.equal(env.format, "trust5.backup.v1");
  assert.ok(!JSON.stringify(env).includes("world"));
  assert.deepEqual(decryptBundle(env, "backup passphrase"), { hello: "world", n: 42 });
  assert.throws(() => decryptBundle(env, "wrong passphrase"), (e) => e.code === "bad_key");
  assert.throws(() => decryptBundle({ format: "nope" }, "backup passphrase"), (e) => e.code === "bad_format");
});

// ── HTTP service tests ──────────────────────────────────────────────────

test("service: pairing gives the token only with loopback Host, header and no CORS", async (t) => {
  const { url, app, dir } = await start(t);
  const noHeader = await fetch(`${url}/pair`);
  assert.equal(noHeader.status, 403);
  assert.equal((await noHeader.json()).error.code, "pair_forbidden");
  const wrongHeader = await fetch(`${url}/pair`, { headers: { "x-trust5-pair": "0" } });
  assert.equal(wrongHeader.status, 403);
  const preflight = await fetch(`${url}/pair`, { method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-headers": "x-trust5-pair" } });
  assert.equal(preflight.headers.get("access-control-allow-origin"), null, "no CORS allow for websites");
  const ok = await fetch(`${url}/pair`, { headers: { "x-trust5-pair": "1" } });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("access-control-allow-origin"), null, "pair reply is not open to websites");
  assert.equal(ok.headers.get("cache-control"), "no-store");
  const body = await ok.json();
  assert.equal(body.ok, true);
  assert.equal(body.service, "trust5-service");
  assert.equal(body.token, app.token);
  assert.equal(body.baseUrl, url);
  // A valid extension id is remembered for the Windows launcher; a bad one is ignored.
  const EXT = "abcdefghijklmnopabcdefghijklmnop";
  const withId = await fetch(`${url}/pair`, { headers: { "x-trust5-pair": "1", "x-trust5-extension-id": EXT } });
  assert.equal(withId.status, 200);
  assert.equal(readFileSync(join(dir, "extension-id.txt"), "utf8").trim(), EXT);
  const badId = await fetch(`${url}/pair`, { headers: { "x-trust5-pair": "1", "x-trust5-extension-id": "../../evil" } });
  assert.equal(badId.status, 200);
  assert.equal(readFileSync(join(dir, "extension-id.txt"), "utf8").trim(), EXT, "a bad id does not overwrite the saved one");
});

test("service: health is open, every other route needs the token", async (t) => {
  const { url } = await start(t);
  const health = await fetch(`${url}/health`).then((r) => r.json());
  assert.equal(health.ok, true);
  assert.equal(health.service, "trust5-service");
  assert.equal(health.vault.exists, false);
  const noAuth = await fetch(`${url}/projects`);
  assert.equal(noAuth.status, 401);
  const wrong = await fetch(`${url}/projects`, { headers: { authorization: "Bearer nope" } });
  assert.equal(wrong.status, 401);
});

test("service: vault locked blocks provider routes with 423, unlock restores them", async (t) => {
  const { api } = await start(t);
  assert.equal((await api("GET", "/providers")).status, 423);
  assert.equal((await api("POST", "/vault/unlock", { passphrase: "whatever123" })).status, 400);
  assert.equal((await api("POST", "/vault/create", { passphrase: "vault passphrase" })).status, 201);
  assert.equal((await api("POST", "/vault/create", { passphrase: "vault passphrase" })).status, 409);
  assert.equal((await api("POST", "/providers", { id: "local", name: "Ollama", kind: "openai", baseUrl: "http://localhost:11434/v1" })).status, 200);
  assert.equal((await api("POST", "/vault/lock")).status, 200);
  assert.equal((await api("GET", "/providers")).status, 423);
  assert.equal((await api("POST", "/vault/unlock", { passphrase: "wrong passphrase" })).status, 401);
  assert.equal((await api("POST", "/vault/unlock", { passphrase: "vault passphrase" })).status, 200);
  const list = await api("GET", "/providers");
  assert.equal(list.body.providers.length, 1);
  assert.equal(list.body.providers[0].id, "local");
});

test("service: provider add, update, delete over HTTP", async (t) => {
  const { api, app } = await start(t);
  await api("POST", "/vault/create", { passphrase: "vault passphrase" });
  const added = await api("POST", "/providers", { id: "OpenAI Main", name: "OpenAI Main", apiKey: "sk-test-12345678", baseUrl: "https://api.openai.com/v1" });
  assert.equal(added.status, 200);
  assert.equal(added.body.provider.id, "openai-main");
  assert.equal(added.body.provider.hasKey, true);
  assert.ok(!JSON.stringify(added.body).includes("sk-test-12345678"));
  const upd = await api("POST", "/providers", { id: "openai-main", model: "gpt-x" });
  assert.equal(upd.body.provider.model, "gpt-x");
  assert.equal(app.vault.getProviderSecret("openai-main").apiKey, "sk-test-12345678");
  assert.equal((await api("DELETE", "/providers/openai-main")).status, 200);
  assert.equal((await api("DELETE", "/providers/openai-main")).status, 404);
});

test("service: projects and memories persist and filter by project", async (t) => {
  const { api } = await start(t);
  const p = await api("POST", "/projects", { name: "Trust5", instructions: "Keep it local-first." });
  assert.equal(p.status, 201);
  const pid = p.body.project.id;
  assert.equal((await api("POST", "/projects", { name: "  " })).status, 400);
  assert.equal((await api("PATCH", `/projects/${pid}`, { instructions: "Updated." })).body.project.instructions, "Updated.");
  await api("POST", "/memories", { text: "User prefers short answers", projectId: pid });
  await api("POST", "/memories", { text: "Global note" });
  assert.equal((await api("GET", `/memories?projectId=${pid}`)).body.memories.length, 1);
  assert.equal((await api("GET", "/memories")).body.memories.length, 2);
  const mid = (await api("GET", "/memories")).body.memories[0].id;
  assert.equal((await api("DELETE", `/memories/${mid}`)).status, 200);
  assert.equal((await api("DELETE", `/memories/${mid}`)).status, 404);
  assert.equal((await api("DELETE", `/projects/${pid}`)).status, 200);
  assert.equal((await api("GET", `/projects/${pid}`)).status, 404);
});

test("service: task queue flow (enqueue, claim, progress, complete, cancel)", async (t) => {
  const { api } = await start(t);
  const a = (await api("POST", "/tasks", { title: "Fix tests", prompt: "Run tests and fix failures" })).body.task;
  const b = (await api("POST", "/tasks", { prompt: "Second task" })).body.task;
  assert.equal(a.status, "queued");
  const claimed = (await api("POST", "/tasks/claim", { worker: "engineer-1" })).body.task;
  assert.equal(claimed.id, a.id);
  assert.equal(claimed.status, "running");
  assert.equal((await api("POST", "/tasks/claim", { taskId: a.id })).status, 409, "running task cannot be claimed twice");
  await api("POST", `/tasks/${a.id}/progress`, { text: "3 of 5 tests fixed" });
  const done = (await api("POST", `/tasks/${a.id}/complete`, { result: "All green" })).body.task;
  assert.equal(done.status, "done");
  assert.equal(done.result, "All green");
  assert.equal(done.progress, "3 of 5 tests fixed");
  assert.equal((await api("POST", `/tasks/${b.id}/cancel`)).body.task.status, "cancelled");
  assert.equal((await api("POST", "/tasks/claim")).body.task, null, "no queued task left");
  assert.equal((await api("GET", "/tasks?status=done")).body.tasks.length, 1);
  assert.equal((await api("POST", "/tasks", { prompt: "" })).status, 400);
});

test("service: backup export and restore moves a full profile to a fresh data folder", async (t) => {
  const one = await start(t);
  await one.api("POST", "/vault/create", { passphrase: "laptop passphrase" });
  await one.api("POST", "/providers", { id: "openai", apiKey: "sk-laptop-secret", baseUrl: "https://api.openai.com/v1" });
  const pid = (await one.api("POST", "/projects", { name: "Home" })).body.project.id;
  await one.api("POST", "/memories", { text: "Remember the milk", projectId: pid });
  const task = (await one.api("POST", "/tasks", { prompt: "Build it" })).body.task;
  const exported = await one.api("POST", "/backup/export", { passphrase: "backup passphrase" });
  assert.equal(exported.status, 200);
  assert.ok(!JSON.stringify(exported.body).includes("sk-laptop-secret"), "backup must not contain plaintext keys");

  const two = await start(t);
  await two.api("POST", "/vault/create", { passphrase: "desktop passphrase" });
  assert.equal((await two.api("POST", "/backup/restore", { backup: exported.body.backup, passphrase: "wrong one!!" })).status, 401);
  const restored = await two.api("POST", "/backup/restore", { backup: exported.body.backup, passphrase: "backup passphrase" });
  assert.equal(restored.status, 200);
  assert.equal(restored.body.projects, 1);
  assert.equal(two.app.vault.getProviderSecret("openai").apiKey, "sk-laptop-secret");
  assert.equal(two.app.store.getTask(task.id).prompt, "Build it");
  assert.equal((await two.api("GET", "/memories")).body.memories[0].text, "Remember the milk");
  // Survives a lock/unlock cycle on the new machine with the new local passphrase.
  await two.api("POST", "/vault/lock");
  assert.equal((await two.api("POST", "/vault/unlock", { passphrase: "desktop passphrase" })).status, 200);
  assert.equal(two.app.vault.getProviderSecret("openai").apiKey, "sk-laptop-secret");
});

test("service: token file is created with a random token on first run", (t) => {
  const dir = tmpDir();
  const app = createService({ dataDir: dir });
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
  assert.equal(app.token.length, 64);
  assert.equal(readFileSync(join(dir, "token.txt"), "utf8").trim(), app.token);
  assert.equal(existsSync(join(dir, "trust5.db")), true);
});
