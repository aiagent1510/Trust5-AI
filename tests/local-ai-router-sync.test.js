// Shared-vault keys go back into the local router through its admin API, and
// the helper's /local-ai/ensure route triggers that sync.
import test from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  importRouterKeysToVault,
  syncVaultKeysToRouter,
  vaultProvidersToWorking,
} from "../service/local-ai.mjs";
import { createService } from "../service/server.mjs";
import { Vault } from "../service/vault.mjs";
import { catalogEntry } from "../src/common/provider-catalog.js";

const GEMINI_KEY = "AIza-router-sync-key-123456";

test("vaultProvidersToWorking keeps only providers with a key and an id", () => {
  const working = vaultProvidersToWorking([
    { id: "google", apiKey: GEMINI_KEY },
    { id: "groq", apiKey: "" },
    { apiKey: "no-id" },
    { id: "OpenAI", apiKey: "sk-two-1234567890" },
  ]);
  assert.deepEqual(working, [
    { value: GEMINI_KEY, providerTested: "google", providers: ["google"] },
    { value: "sk-two-1234567890", providerTested: "openai", providers: ["openai"] },
  ]);
});

test("syncVaultKeysToRouter sends vault keys to the router with the mapped slugs", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-router-sync-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, auth: opts.headers.authorization, body: JSON.parse(opts.body) });
    return { ok: true, status: 200, async json() { return { ok: true }; } };
  };
  const env = { FREE_LLM_HOME: join(dir, "ffhome"), FREE_LLM_ROUTER_API_KEY: "router-key-123" };
  const res = await syncVaultKeysToRouter({
    rootDir: dir,
    providers: [
      { id: "google", apiKey: GEMINI_KEY },
      { id: "openai", apiKey: "sk-two-1234567890" },
      { id: "no-key", apiKey: "" },
    ],
    env,
    fetchImpl,
  });
  assert.equal(res.ok, true);
  assert.equal(res.added, 2);
  assert.deepEqual(res.providers, ["google-ai-studio", "openai"]);
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /\/admin\/api\/keys$/);
  assert.equal(calls[0].auth, "Bearer router-key-123");
  assert.equal(calls[0].body.provider, "google-ai-studio", "google maps to the Gemini router provider");
  assert.equal(calls[0].body.key, GEMINI_KEY);
  assert.equal(JSON.stringify(res).includes(GEMINI_KEY), false, "result never contains a key");
});

test("syncVaultKeysToRouter skips work when there are no keys and reports an offline router", async () => {
  const none = await syncVaultKeysToRouter({
    rootDir: "/tmp/does-not-matter",
    providers: [{ id: "google", apiKey: "" }],
    env: {},
    fetchImpl: async () => {
      throw new Error("must not call the router");
    },
  });
  assert.deepEqual(none, { ok: true, added: 0, providers: [], skipped: "no-keys" });

  const dir = mkdtempSync(join(tmpdir(), "trust5-router-offline-"));
  const offline = await syncVaultKeysToRouter({
    rootDir: dir,
    providers: [{ id: "google", apiKey: GEMINI_KEY }],
    env: { FREE_LLM_HOME: join(dir, "ffhome"), FREE_LLM_ROUTER_API_KEY: "router-key-123" },
    fetchImpl: async () => {
      throw new Error("offline");
    },
    timeoutMs: 500,
  });
  rmSync(dir, { recursive: true, force: true });
  assert.equal(offline.ok, false);
  assert.equal(offline.skipped, "router-offline");
});

// Build the router's own encrypted config shape: enc:v1:<iv>:<tag>:<data>
function routerEncrypt(masterKey, plain) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", masterKey, iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return `enc:v1:${iv.toString("base64")}:${c.getAuthTag().toString("base64")}:${ct.toString("base64")}`;
}

test("importRouterKeysToVault saves keys added in the router dashboard into the vault", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-router-import-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, "ffhome");
  mkdirSync(home, { recursive: true });
  const master = randomBytes(32);
  writeFileSync(join(home, "master.key"), master.toString("base64"));
  const configPath = join(home, "config.json");
  const writeRouterConfig = (geminiValue) =>
    writeFileSync(configPath, JSON.stringify({
      port: 4000,
      providers: {
        "google-ai-studio": { enabled: true, keys: [{ id: "k1", label: "dashboard", value: routerEncrypt(master, geminiValue) }] },
        "groq-cloud": { enabled: false, keys: [{ id: "k2", value: routerEncrypt(master, "gsk_disabled_key_1234") }] },
        "my-custom-router": { enabled: true, keys: [{ id: "k3", value: routerEncrypt(master, "custom-key-1234567890") }] },
      },
    }));
  writeRouterConfig(GEMINI_KEY);

  const env = { FREE_LLM_HOME: home };
  const vault = new Vault(join(dir, "vault"));
  vault.create("long enough passphrase");
  const res = importRouterKeysToVault({ vault, env, catalogFor: catalogEntry });
  assert.equal(res.ok, true);
  assert.equal(res.imported, 2);
  assert.deepEqual([...res.providers].sort(), ["google", "my-custom-router"]);
  assert.equal(vault.getProviderSecret("google").apiKey, GEMINI_KEY);
  assert.equal(vault.getProviderSecret("google").name, "Google AI Studio (Gemini)");
  assert.equal(vault.getProviderSecret("google").baseUrl, "https://generativelanguage.googleapis.com/v1beta/openai");
  assert.equal(vault.getProviderSecret("groq-cloud"), null, "a disabled router provider is skipped");
  assert.equal(vault.getProviderSecret("my-custom-router").apiKey, "custom-key-1234567890");
  assert.equal(JSON.stringify(res).includes(GEMINI_KEY), false, "result never contains a key");

  // Second run: nothing changes, so the vault is not written again.
  const again = importRouterKeysToVault({ vault, env, catalogFor: catalogEntry });
  assert.equal(again.imported, 0);
  assert.equal(again.updated, 0);

  // A new key added for the same provider in the router dashboard replaces
  // the old one in the vault.
  const NEW_KEY = "AIza-new-gemini-key-987654";
  writeRouterConfig(NEW_KEY);
  const changed = importRouterKeysToVault({ vault, env, catalogFor: catalogEntry });
  assert.equal(changed.updated, 1);
  assert.equal(changed.imported, 0);
  assert.equal(vault.getProviderSecret("google").apiKey, NEW_KEY);

  // A locked vault is reported, never thrown.
  vault.lock();
  const locked = importRouterKeysToVault({ vault, env, catalogFor: catalogEntry });
  assert.equal(locked.ok, false);
  assert.equal(locked.skipped, "vault_locked");
});

test("importRouterKeysToVault is empty when there is no router config yet", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-router-none-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const vault = new Vault(join(dir, "vault"));
  vault.create("long enough passphrase");
  const res = importRouterKeysToVault({ vault, env: { FREE_LLM_HOME: join(dir, "missing") }, catalogFor: catalogEntry });
  assert.deepEqual(res, { ok: true, imported: 0, updated: 0, providers: [] });
});

test("helper /local-ai/ensure syncs keys both ways between router and vault", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-ensure-sync-"));
  const seen = [];
  const imported = [];
  const app = createService({
    dataDir: dir,
    token: "test-token",
    localAi: async () => ({
      ok: true,
      running: true,
      baseUrl: "http://127.0.0.1:4000/v1",
      hasKey: true,
      apiKey: "router-key-123",
      ready: true,
      providers: [],
    }),
    localAiVaultSync: async (opts) => {
      seen.push(opts.providers.map((p) => p.id));
      return { ok: true, added: 1, providers: ["google-ai-studio"] };
    },
    routerKeyImport: async (opts) => {
      imported.push(typeof opts.vault.upsertProvider === "function");
      return { ok: true, imported: 0, updated: 0, providers: [] };
    },
  });
  const info = await app.listen(0);
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  app.vault.create("long enough passphrase");
  app.vault.upsertProvider({
    id: "google",
    name: "Google AI Studio (Gemini)",
    kind: "openai",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    apiKey: GEMINI_KEY,
  });
  const res = await fetch(`${info.url}/local-ai/ensure`, {
    method: "POST",
    headers: { authorization: "Bearer test-token", "content-type": "application/json" },
    body: "{}",
  });
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual(seen, [["google"]]);
  assert.equal(body.vaultSync.added, 1);
  assert.equal(body.vaultImport.ok, true);
  assert.equal(imported.length, 1, "router keys are imported before the vault keys go back");
  assert.equal(JSON.stringify(body).includes(GEMINI_KEY), false, "reply never contains a vault key");
});
