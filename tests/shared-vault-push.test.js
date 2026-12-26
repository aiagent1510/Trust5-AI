// Extension provider keys go into the shared vault too, so one encrypted
// vault holds every key (extension, scanner, router dashboard).
import test from "node:test";
import assert from "node:assert/strict";
import { missingSharedVaultProviders, pushSharedVaultJob } from "../src/common/auto-scan.js";

const KEY_GOOGLE = "AIza-ext-1234567890";

test("missingSharedVaultProviders picks extension keys the shared vault does not have", () => {
  const providers = [
    { id: "builtin-free-router", catalogId: "free-llm-router", baseUrl: "http://127.0.0.1:4000/v1", apiKey: "local-router-key", builtin: true },
    { id: "p1", catalogId: "google", name: "Google AI Studio (Gemini)", type: "openai", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", apiKey: KEY_GOOGLE, model: "gemini-2.5-flash" },
    { id: "p2", catalogId: "openai", baseUrl: "https://api.openai.com/v1", apiKey: "sk-already-in-vault-1234" },
    { id: "p3", catalogId: "groq", baseUrl: "https://api.groq.com/openai/v1", apiKey: "" },
  ];
  const shared = [{ id: "openai", apiKey: "sk-already-in-vault-1234" }];
  const out = missingSharedVaultProviders(providers, shared);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, "google");
  assert.equal(out[0].apiKey, KEY_GOOGLE);
  assert.equal(out[0].baseUrl, "https://generativelanguage.googleapis.com/v1beta/openai");
  assert.equal(out[0].model, "gemini-2.5-flash");
  assert.equal(JSON.stringify(out).includes("local-router-key"), false, "the local router key is not pushed as a provider key");
  // Nothing new when the vault already has every key.
  const none = missingSharedVaultProviders(providers, [...shared, { id: "google", apiKey: KEY_GOOGLE }]);
  assert.deepEqual(none, []);
});

test("pushSharedVaultJob saves only missing keys and never returns key values", async () => {
  const saved = [];
  const res = await pushSharedVaultJob({
    loadConfig: async () => ({
      providers: [
        { id: "p1", catalogId: "google", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", apiKey: KEY_GOOGLE },
      ],
    }),
    pullProviders: async () => ({ ok: true, providers: [{ id: "openai", apiKey: "sk-x" }] }),
    saveProvider: async (p) => {
      saved.push(p);
      return { ok: true };
    },
  });
  assert.equal(res.ok, true);
  assert.equal(res.pushed, 1);
  assert.deepEqual(res.providers, ["google"]);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].id, "google");
  assert.equal(JSON.stringify(res).includes(KEY_GOOGLE), false);

  const locked = await pushSharedVaultJob({
    loadConfig: async () => {
      throw new Error("must not load config for a locked vault");
    },
    pullProviders: async () => ({ ok: false, locked: true }),
    saveProvider: async () => ({ ok: true }),
  });
  assert.equal(locked.ok, false);
  assert.equal(locked.locked, true);
  assert.equal(locked.pushed, 0);

  const noBridge = await pushSharedVaultJob({
    loadConfig: async () => ({ providers: [] }),
    pullProviders: async () => ({ ok: false, error: "bridge not installed" }),
    saveProvider: async () => ({ ok: true }),
  });
  assert.equal(noBridge.ok, false);
  assert.equal(noBridge.pushed, 0);
});
