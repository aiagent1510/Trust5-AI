// Shared Trust5 vault: desktop client safety and desktop-server sync with the
// helper vault (metadata in registry, keys read from the vault on demand).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSharedVaultClient } from "../src/shared-vault.mjs";
import { createRegistry } from "../src/registry.mjs";
import { createCredentialStore } from "../src/credentials.mjs";
import { startPlatformServer } from "../src/server.mjs";

const KEY = "sk-shared-plaintext-123456789";
const KEY2 = "sk-desktop-added-987654321";
const hardware = () => ({ platform: "linux", osName: "Linux", osVersion: "1", hostname: "t", architecture: "x64", cpu: { model: "Test CPU", cores: 4, logical: 8 }, ramBytes: 16 * 1024 ** 3, gpus: [], gpu: { name: "", vramBytes: 0, vendor: "none" }, cuda: false, amd: false, cpuOnly: true, diskFreeBytes: 100 * 1024 ** 3, diskTotalBytes: 200 * 1024 ** 3 });

test("shared vault client never sends the token to a non-loopback helper URL", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-shared-client-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "token.txt"), "0123456789abcdef0123456789abcdef");
  let fetched = 0;
  const client = createSharedVaultClient({
    helperUrl: "https://remote.example",
    dataDir: dir,
    fetchImpl: async () => { fetched += 1; return { ok: true, json: async () => ({}) }; },
  });
  assert.equal(client.allowed, false);
  assert.deepEqual(await client.listProviders(), []);
  assert.equal(await client.exportProviders(), null);
  assert.equal(await client.upsertProvider({ id: "x", apiKey: KEY }), false);
  assert.equal(fetched, 0);
});

test("shared vault client reads the local token and calls loopback helper routes", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-shared-client-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "token.txt"), "0123456789abcdef0123456789abcdef");
  const calls = [];
  const client = createSharedVaultClient({
    helperUrl: "http://127.0.0.1:47800",
    dataDir: dir,
    fetchImpl: async (url, opts) => {
      calls.push({ url, opts });
      if (url.endsWith("/health")) return { ok: true, json: async () => ({ ok: true, service: "trust5-service", version: "0.1.0", vault: { exists: true, locked: false } }) };
      if (url.endsWith("/bridge/providers")) return { ok: true, json: async () => ({ providers: [{ id: "openai", apiKey: KEY }] }) };
      if (url.endsWith("/providers") && opts.method === "GET") return { ok: true, json: async () => ({ providers: [{ id: "openai", hasKey: true }] }) };
      if (url.endsWith("/providers") && opts.method === "POST") return { ok: true, json: async () => ({ provider: { id: "openai" } }) };
      if (url.endsWith("/providers/openai") && opts.method === "DELETE") return { ok: true, json: async () => ({ removed: "openai" }) };
      return { ok: false, status: 404, json: async () => ({}) };
    },
  });
  assert.equal(client.allowed, true);
  const st = await client.status();
  assert.equal(st.available, true);
  assert.equal(st.vault.locked, false);
  const list = await client.listProviders();
  assert.equal(list[0].id, "openai");
  assert.equal((await client.getProviderSecret("openai")).apiKey, KEY);
  assert.equal(await client.upsertProvider({ id: "openai", apiKey: KEY }), true);
  assert.equal(await client.removeProvider("openai"), true);
  assert.ok(calls.every((c) => c.opts.headers.authorization === "Bearer 0123456789abcdef0123456789abcdef"));
  assert.ok(!JSON.stringify(calls).includes(KEY) || calls.some((c) => c.url.endsWith("/providers") && c.opts.body && c.opts.body.includes(KEY)), "key is only in the write body");
});

function fakeSharedVault(initial = []) {
  const records = new Map(initial.map((p) => [p.id, { ...p }]));
  return {
    records,
    calls: [],
    async listProviders() {
      return [...records.values()].map(({ apiKey, ...rest }) => ({ ...rest, hasKey: !!apiKey }));
    },
    async exportProviders() { return [...records.values()].map((p) => ({ ...p })); },
    async getProviderSecret(id) { return records.get(String(id)) || null; },
    async upsertProvider(input) {
      this.calls.push({ op: "upsert", input });
      const prev = records.get(input.id) || {};
      records.set(input.id, { ...prev, ...input, apiKey: input.apiKey !== undefined ? input.apiKey : prev.apiKey || "" });
      return true;
    },
    async removeProvider(id) { this.calls.push({ op: "remove", id }); return records.delete(id); },
  };
}

test("desktop reads shared-vault providers, uses their keys and writes new providers back", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-desktop-shared-"));
  const dataDir = join(dir, "data");
  const registry = createRegistry({ filePath: join(dataDir, "registry.json") });
  const credentials = createCredentialStore({ dataDir, platform: "linux" });
  const shared = fakeSharedVault([
    { id: "openrouter", name: "OpenRouter", kind: "openai", baseUrl: "http://127.0.0.1:9/v1", apiKey: KEY, models: ["or-model"], hasKey: true },
  ]);
  const authHeaders = [];
  const fakeFetch = async (url, opts = {}) => {
    if (String(url).includes("/chat/completions")) {
      authHeaders.push(opts.headers && opts.headers.authorization);
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: "Shared answer" } }] }) };
    }
    if (String(url).includes("/models")) {
      authHeaders.push(opts.headers && opts.headers.authorization);
      return { ok: true, status: 200, json: async () => ({ data: [{ id: "or-model" }] }) };
    }
    return { ok: false, status: 0 };
  };
  const app = await startPlatformServer({
    dataDir, port: 0, token: "s".repeat(48), registry, credentials, sharedVault: shared,
    fetchImpl: fakeFetch, version: "0.49.0", hardware,
  });
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
  const H = { headers: { "x-trust5-token": "s".repeat(48), "content-type": "application/json" } };
  const providers = await fetch(`${app.url}/api/providers`, H).then((r) => r.json());
  const or = providers.providers.find((p) => p.id === "openrouter");
  assert.ok(or, "shared vault provider appears in the desktop registry");
  assert.equal(or.credentialRef, "shared:openrouter");
  assert.ok(!JSON.stringify(providers).includes(KEY), "provider list never exposes the key");
  assert.equal(credentials.has("openrouter"), false, "the key is not copied into desktop credentials");
  const chat = await fetch(`${app.url}/api/chat`, {
    method: "POST", headers: H.headers,
    body: JSON.stringify({ messages: [{ role: "user", content: "hi" }], stream: false, modelId: "or-model" }),
  }).then((r) => r.json());
  assert.equal(chat.text, "Shared answer");
  assert.ok(authHeaders.includes(`Bearer ${KEY}`), "chat read the key from the shared vault");
  const tested = await fetch(`${app.url}/api/providers/openrouter/test`, { method: "POST", headers: H.headers, body: "{}" }).then((r) => r.json());
  assert.equal(tested.ok, true);
  assert.equal(tested.result.ok, true);

  // A provider added in the desktop app goes into the shared vault.
  const added = await fetch(`${app.url}/api/providers`, {
    method: "POST", headers: H.headers,
    body: JSON.stringify({ id: "desk", name: "Desktop Provider", baseUrl: "http://127.0.0.1:10/v1", apiKey: KEY2, models: [{ id: "m1" }] }),
  }).then((r) => r.json());
  assert.equal(added.ok, true);
  assert.equal(added.sharedVault, true);
  assert.equal(shared.records.get("desk").apiKey, KEY2);
  assert.equal(added.provider.credentialRef, "shared:desk");
  assert.equal(credentials.has("desk"), false);
  const removed = await fetch(`${app.url}/api/providers/desk`, { method: "DELETE", headers: H.headers }).then((r) => r.json());
  assert.equal(removed.ok, true);
  assert.equal(shared.records.has("desk"), false);
});
