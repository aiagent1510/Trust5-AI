// Automatic API key scan helpers: network range parsing, request building,
// applying results to provider cards + Key Vault, and the startup job flow.
import test from "node:test";
import assert from "node:assert/strict";
import {
  parseNetworkCidrs,
  buildAutoScanRequest,
  applyAutoScanResults,
  summarizeAutoScan,
  runAutoScanJob,
  MAX_NETWORK_CIDRS,
} from "../src/common/auto-scan.js";

const KEY_A = "sk-proj-aaaaaaaaaaaaaaaaaaaaaaaa1111";
const KEY_B = "sk-proj-bbbbbbbbbbbbbbbbbbbbbbbb2222";
const KEY_C = "gsk_cccccccccccccccccccccccccccc3333";
const KEY_D = "gsk_dddddddddddddddddddddddddddd4444";
const SERVICE = { baseUrl: "http://127.0.0.1:47800/", token: "tok-123" };

test("parseNetworkCidrs accepts comma, space and newline lists and dedupes", () => {
  const out = parseNetworkCidrs("192.168.1.0/24, 10.0.0.0/24\n192.168.1.0/24  172.16.0.0/20");
  assert.deepEqual(out.cidrs, ["192.168.1.0/24", "10.0.0.0/24", "172.16.0.0/20"]);
  assert.deepEqual(out.invalid, []);
  assert.deepEqual(parseNetworkCidrs("  ").cidrs, []);
  assert.deepEqual(parseNetworkCidrs(null).cidrs, []);
});

test("parseNetworkCidrs rejects malformed and too large ranges", () => {
  const out = parseNetworkCidrs("10.0.0.0/8, 999.1.1.1/24, hello, 192.168.1.5, 192.168.1.0/33, 192.168.1.0/20");
  assert.deepEqual(out.cidrs, ["192.168.1.0/20"]);
  assert.deepEqual(out.invalid, ["10.0.0.0/8", "999.1.1.1/24", "hello", "192.168.1.5", "192.168.1.0/33"]);
});

test("parseNetworkCidrs caps the list at 8 ranges", () => {
  const many = Array.from({ length: MAX_NETWORK_CIDRS + 2 }, (_, i) => `10.0.${i}.0/24`).join(", ");
  const out = parseNetworkCidrs(many);
  assert.equal(out.cidrs.length, MAX_NETWORK_CIDRS);
  assert.deepEqual(out.invalid, ["10.0.8.0/24", "10.0.9.0/24"]);
});

test("buildAutoScanRequest needs service URL and token", () => {
  const missing = buildAutoScanRequest({ settings: {} }, {});
  assert.equal(missing.ok, false);
  assert.match(missing.error, /Click Scan again/);
  assert.match(missing.error, /Install-Trust5\.cmd/);
  const noToken = buildAutoScanRequest({ settings: {} }, { baseUrl: "http://127.0.0.1:47800", token: "" });
  assert.equal(noToken.ok, false);
});

test("buildAutoScanRequest scans PC, network and saved extra ranges", () => {
  const config = { settings: { autoScanNetwork: true, autoScanCidrs: "192.168.1.0/24, 10.0.0.0/24" } };
  const req = buildAutoScanRequest(config, SERVICE);
  assert.equal(req.ok, true);
  assert.equal(req.baseUrl, "http://127.0.0.1:47800");
  assert.equal(req.token, "tok-123");
  assert.deepEqual(req.body, {
    scanPc: true,
    autoNetwork: true,
    networkCidrs: ["192.168.1.0/24", "10.0.0.0/24"],
    roots: [],
    targets: [],
    test: true,
    delayMs: 100,
    saveToVault: true,
  });
  const off = buildAutoScanRequest({ settings: { autoScanNetwork: false } }, SERVICE);
  assert.equal(off.body.autoNetwork, false);
  const override = buildAutoScanRequest(config, SERVICE, { network: false, cidrs: [] });
  assert.equal(override.body.autoNetwork, false);
  assert.deepEqual(override.body.networkCidrs, []);
});

test("applyAutoScanResults fills the vault and the right provider cards, once", () => {
  const config = {
    providers: [{ id: "p1", catalogId: "groq", name: "Groq", baseUrl: "https://api.groq.com/openai/v1", apiKey: KEY_C, keys: [], model: "m" }],
    activeProviderId: "p1",
    activeModel: "m",
  };
  const result = {
    working: [
      { value: KEY_A, providerTested: "openai", providers: ["openai"], models: ["gpt-x"], sources: ["C:\\Users\\me\\.env"], httpStatus: 200 },
      { value: KEY_B, providerTested: "openai", providers: ["openai"], models: ["gpt-x"], sources: ["C:\\Users\\me\\app\\.env"], httpStatus: 200 },
      { value: KEY_C, providerTested: "groq", providers: ["groq"], models: ["llama"], sources: ["env"], httpStatus: 200 },
      { value: KEY_D, providerTested: "groq", providers: ["groq"], models: ["llama"], sources: ["C:\\Users\\me\\.env"], httpStatus: 200 },
      { value: "", providerTested: "openai" },
    ],
    summary: { working: 4 },
  };
  let n = 0;
  const id = () => `id-${++n}`;
  const applied = applyAutoScanResults({ config, vault: [], result, now: () => 1234, newId: id });
  assert.equal(applied.workingCount, 4);
  assert.equal(applied.addedVault, 4);
  assert.equal(applied.addedProviders, 1, "one new card for OpenAI");
  assert.equal(applied.updatedProviders, 1, "Groq card got an extra key");
  assert.equal(applied.addedKeys, 3, "the Groq key already on the card is not counted again");
  const openai = applied.config.providers.find((p) => p.catalogId === "openai");
  assert.ok(openai, "OpenAI card created");
  assert.equal(openai.apiKey, KEY_A);
  assert.deepEqual(openai.keys.map((k) => k.value), [KEY_A, KEY_B], "both OpenAI keys stacked on one card");
  const groq = applied.config.providers.find((p) => p.catalogId === "groq");
  assert.equal(groq.apiKey, KEY_C, "existing primary key stays first");
  assert.deepEqual(groq.keys.map((k) => k.value), [KEY_C, KEY_D], "new Groq key joins the same card");
  assert.equal(applied.config.providers.length, 2);
  assert.equal(applied.vault.length, 4);
  assert.ok(!JSON.stringify(applied.vault).includes("undefined"));

  // Running again with the same keys changes nothing.
  const again = applyAutoScanResults({ config: applied.config, vault: applied.vault, result, now: () => 1234, newId: id });
  assert.equal(again.addedVault, 0);
  assert.equal(again.addedKeys, 0);
  assert.equal(again.addedProviders, 0);
  assert.equal(again.updatedProviders, 0);
  assert.equal(again.config.providers.length, 2);
  assert.equal(again.vault.length, 4);
  assert.equal(again.config.providers.find((p) => p.catalogId === "openai").keys.length, 2);
});

test("applyAutoScanResults sets an active provider when none was set", () => {
  const applied = applyAutoScanResults({
    config: { providers: [] },
    vault: [],
    result: { working: [{ value: KEY_C, providerTested: "groq", providers: ["groq"] }] },
  });
  assert.equal(applied.config.providers.length, 1);
  assert.equal(applied.config.activeProviderId, applied.config.providers[0].id);
  assert.equal(applied.config.activeModel, applied.config.providers[0].model || null);
});

test("summarizeAutoScan never contains a key value", () => {
  const text = summarizeAutoScan({
    filesRead: 12,
    scanned: 4,
    working: 2,
    addedVault: 2,
    addedKeys: 2,
    addedProviders: 1,
    updatedProviders: 1,
    networkHosts: ["alice@laptop.local"],
  });
  assert.match(text, /Scanned 12 files/);
  assert.match(text, /Working: 2/);
  assert.match(text, /Key Vault/);
  assert.match(text, /provider card/);
  assert.match(text, /Network servers scanned: alice@laptop.local/);
  assert.ok(!text.includes(KEY_A) && !text.includes(KEY_B) && !text.includes(KEY_C));
  assert.match(summarizeAutoScan({ filesRead: 0, scanned: 0, working: 0 }), /No working keys found/);
});

function memJob({ initialConfig, serviceSettings, fetchImpl, timeoutMs = 5000 } = {}) {
  let config = JSON.parse(JSON.stringify(initialConfig));
  let vault = [];
  const saves = { config: 0, vault: 0 };
  const calls = [];
  const job = runAutoScanJob({
    loadConfig: async () => JSON.parse(JSON.stringify(config)),
    saveConfig: async (next) => { config = next; saves.config += 1; },
    getVault: async () => JSON.parse(JSON.stringify(vault)),
    saveVault: async (next) => { vault = next; saves.vault += 1; },
    getServiceSettings: async () => serviceSettings,
    fetchImpl: async (url, opts) => {
      calls.push({ url, opts, body: JSON.parse(opts.body) });
      return fetchImpl(url, opts, calls[calls.length - 1]);
    },
    now: () => 999,
    reason: "startup",
    timeoutMs,
  });
  return {
    job,
    get config() { return config; },
    get vault() { return vault; },
    saves,
    calls,
  };
}

test("runAutoScanJob scans, tests and fills providers and vault", async () => {
  const env = memJob({
    initialConfig: { providers: [], settings: {} },
    serviceSettings: SERVICE,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      async json() {
        return {
          filesRead: 7,
          scanned: 2,
          working: [{ value: KEY_A, providerTested: "openai", providers: ["openai"], models: ["gpt-x"], sources: ["env"] }],
          summary: { working: 1 },
          networkHosts: ["alice@laptop.local"],
        };
      },
    }),
  });
  const state = await env.job;
  assert.equal(state.ok, true);
  assert.equal(state.reason, "startup");
  assert.equal(state.working, 1);
  assert.equal(state.addedVault, 1);
  assert.equal(state.addedKeys, 1);
  assert.equal(state.addedProviders, 1);
  assert.match(state.text, /Added 1 key to the Key Vault/);
  assert.ok(!JSON.stringify(state).includes(KEY_A), "status never stores the full key");
  assert.equal(env.calls.length, 1);
  assert.equal(env.calls[0].url, "http://127.0.0.1:47800/scanner/run");
  assert.equal(env.calls[0].opts.headers.authorization, "Bearer tok-123");
  assert.equal(env.calls[0].body.scanPc, true);
  assert.equal(env.calls[0].body.autoNetwork, true);
  assert.equal(env.calls[0].body.test, true);
  assert.equal(env.config.providers.length, 1);
  assert.equal(env.config.providers[0].apiKey, KEY_A);
  assert.equal(env.vault.length, 1);
  assert.equal(env.vault[0].value, KEY_A);
  assert.equal(env.saves.config, 1);
  assert.equal(env.saves.vault, 1);
});

test("runAutoScanJob skips quietly when auto scan is off or service is not connected", async () => {
  const off = memJob({
    initialConfig: { providers: [], settings: { autoScanOnStart: false } },
    serviceSettings: SERVICE,
    fetchImpl: async () => { throw new Error("should not be called"); },
  });
  const offState = await off.job;
  assert.equal(offState.skipped, true);
  assert.equal(off.calls.length, 0);

  const missing = memJob({ initialConfig: { providers: [], settings: {} }, serviceSettings: {} });
  const missingState = await missing.job;
  assert.equal(missingState.skipped, true);
  assert.match(missingState.error, /Click Scan again/);
  assert.match(missingState.error, /Install-Trust5\.cmd/);
  assert.equal(missing.calls.length, 0);
});

test("runAutoScanJob reports reachability, wrong token and bad requests cleanly", async () => {
  const down = memJob({
    initialConfig: { providers: [], settings: {} },
    serviceSettings: SERVICE,
    fetchImpl: async () => { throw new Error("connect ECONNREFUSED secret-host"); },
  });
  const downState = await down.job;
  assert.equal(downState.ok, false);
  assert.match(downState.error, /Click Scan again/);
  assert.match(downState.error, /Install-Trust5\.cmd/);
  assert.ok(!downState.error.includes("secret-host"));

  const wrong = memJob({
    initialConfig: { providers: [], settings: {} },
    serviceSettings: SERVICE,
    fetchImpl: async () => ({ ok: false, status: 401, async json() { return { error: { message: "bad token" } }; } }),
  });
  const wrongState = await wrong.job;
  assert.equal(wrongState.ok, false);
  assert.match(wrongState.error, /Wrong service token/);

  const bad = memJob({
    initialConfig: { providers: [], settings: {} },
    serviceSettings: SERVICE,
    fetchImpl: async () => ({ ok: false, status: 400, async json() { return { error: { message: "bad range" } }; } }),
  });
  const badState = await bad.job;
  assert.equal(badState.ok, false);
  assert.match(badState.error, /bad range/);
});

test("runAutoScanJob saves nothing when no keys work and re-reads config before saving", async () => {
  const env = memJob({
    initialConfig: { providers: [], settings: {} },
    serviceSettings: SERVICE,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      async json() {
        return { filesRead: 3, scanned: 1, working: [], summary: { working: 0 } };
      },
    }),
  });
  const state = await env.job;
  assert.equal(state.ok, true);
  assert.equal(state.addedVault, 0);
  assert.equal(state.addedKeys, 0);
  assert.equal(env.saves.config, 0);
  assert.equal(env.saves.vault, 0);
  assert.match(state.text, /No working keys found/);
});

test("runAutoScanJob times out instead of hanging forever", async () => {
  const env = memJob({
    initialConfig: { providers: [], settings: {} },
    serviceSettings: SERVICE,
    timeoutMs: 1,
    fetchImpl: (_url, opts) => new Promise((_resolve, reject) => {
      opts.signal.addEventListener("abort", () => {
        const err = new Error("aborted");
        err.name = "AbortError";
        reject(err);
      });
    }),
  });
  // Keep the test quick: the job waits at least 1s by design.
  const state = await env.job;
  assert.equal(state.ok, false);
  assert.match(state.error, /took too long/);
}, { timeout: 5000 });
