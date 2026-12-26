// Merge shared-vault providers into the extension config and Key Vault, and
// the service-worker sync job with injected storage/bridge.
import test from "node:test";
import assert from "node:assert/strict";
import {
  mergeSharedVaultProviders,
  syncSharedVaultJob,
} from "../src/common/auto-scan.js";

const KEY_A = "sk-proj-sharedaaaaaaaaaaaaaaaaaaaa1111";
const KEY_B = "sk-proj-sharedbbbbbbbbbbbbbbbbbbbb2222";

test("mergeSharedVaultProviders maps catalog and custom providers into cards and vault", () => {
  const providers = [
    { id: "openai", name: "OpenAI", kind: "openai", baseUrl: "https://api.openai.com/v1", apiKey: KEY_A, models: ["gpt-shared"] },
    { id: "my-proxy", name: "My Proxy", kind: "openai", baseUrl: "https://llm.example.test/v1", apiStyle: "openai", apiKey: KEY_B, model: "proxy-model" },
    { id: "no-key", name: "No Key", baseUrl: "https://api.deepseek.com/v1", apiKey: "" },
  ];
  const first = mergeSharedVaultProviders({ config: { providers: [] }, vault: [], providers, now: () => 10, newId: (() => { let n = 0; return () => `id-${++n}`; })() });
  assert.equal(first.workingCount, 2);
  assert.equal(first.addedProviders, 2);
  assert.equal(first.addedVault, 2);
  const openai = first.config.providers.find((p) => p.catalogId === "openai");
  const custom = first.config.providers.find((p) => p.catalogId === "my-proxy");
  assert.ok(openai && openai.apiKey === KEY_A);
  assert.equal(openai.models[0], "gpt-shared");
  assert.ok(custom && custom.apiKey === KEY_B);
  assert.equal(custom.baseUrl, "https://llm.example.test/v1");
  assert.equal(custom.model, "proxy-model");
  assert.equal(first.config.providers.some((p) => p.catalogId === "no-key"), false, "providers without a key are skipped");
  assert.equal(first.vault.length, 2);
  assert.ok(first.config.activeProviderId);
  assert.ok(!JSON.stringify({ ...first, config: undefined, vault: [] }).includes(KEY_A), "summary has no key values");

  const again = mergeSharedVaultProviders({ config: first.config, vault: first.vault, providers });
  assert.equal(again.addedKeys, 0);
  assert.equal(again.addedProviders, 0);
  assert.equal(again.addedVault, 0);
});

test("mergeSharedVaultProviders matches a custom id to the catalog by endpoint", () => {
  const providers = [
    { id: "openai-main", name: "OpenAI Main", kind: "openai", baseUrl: "https://api.openai.com/v1/", apiKey: KEY_A, models: ["gpt-x"] },
  ];
  const out = mergeSharedVaultProviders({ config: { providers: [] }, vault: [], providers });
  const card = out.config.providers[0];
  assert.equal(card.catalogId, "openai");
  assert.equal(card.apiKey, KEY_A);
});

test("syncSharedVaultJob merges through the bridge and saves only on change", async () => {
  let config = { providers: [], settings: {} };
  let vault = [];
  let saves = 0;
  const deps = {
    loadConfig: async () => JSON.parse(JSON.stringify(config)),
    saveConfig: async (next) => { config = next; saves += 1; },
    getVault: async () => JSON.parse(JSON.stringify(vault)),
    saveVault: async (next) => { vault = next; },
    pullProviders: async () => ({ ok: true, providers: [{ id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", apiKey: KEY_A, model: "gpt-x" }] }),
  };
  const first = await syncSharedVaultJob(deps);
  assert.equal(first.ok, true);
  assert.equal(first.providerCount, 1);
  assert.equal(first.addedVault, 1);
  assert.equal(first.addedKeys, 1);
  assert.equal(saves, 1);
  assert.equal(config.providers[0].apiKey, KEY_A);
  assert.equal(vault.length, 1);
  const second = await syncSharedVaultJob(deps);
  assert.equal(second.addedKeys, 0);
  assert.equal(saves, 1);
});

test("syncSharedVaultJob is a quiet no-op without a bridge or when locked", async () => {
  const missing = await syncSharedVaultJob({
    loadConfig: async () => { throw new Error("must not load config"); },
    pullProviders: async () => ({ ok: false, error: "The Trust5 bridge is not installed." }),
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.skipped, true);
  const locked = await syncSharedVaultJob({ loadConfig: async () => ({}), pullProviders: async () => ({ ok: false, locked: true, error: "locked" }) });
  assert.equal(locked.locked, true);
});
