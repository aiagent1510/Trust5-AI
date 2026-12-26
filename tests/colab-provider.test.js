// Google Colab · Muse provider: profile validation, endpoint validation,
// error messages, GET /models health check, chat completion, ordered failover,
// upgrade persistence and migration of existing Colab settings.
import test from "node:test";
import assert from "node:assert/strict";

import {
  COLAB_CATALOG_ID,
  COLAB_DEFAULT_MODEL,
  COLAB_PROVIDER_NAME,
  isColabProvider,
  validateColabEndpoint,
  validateColabProfile,
  colabErrorMessage,
  applyProviderDefaults,
  orderFailoverProviders,
  importColabSettings,
  providerPriority,
} from "../src/common/colab-provider.js";
import { catalogEntry } from "../src/common/provider-catalog.js";
import { checkProviderHealth } from "../src/common/provider-health.js";
import { callModel } from "../src/background/providers.js";
import { fallbackPool, callWithFallback } from "../src/common/free-pool.js";
import { applyMigrations } from "../src/background/migrations.js";

const ENDPOINT = "https://muse-demo.ngrok-free.app/v1";
const KEY = "trust5-colab-secret-key-123456";

function colab(extra = {}) {
  return {
    id: "colab-1",
    catalogId: COLAB_CATALOG_ID,
    name: COLAB_PROVIDER_NAME,
    type: "openai",
    baseUrl: ENDPOINT,
    apiKey: KEY,
    model: COLAB_DEFAULT_MODEL,
    enabled: true,
    priority: 1,
    ...extra,
  };
}

function sseResponse(text) {
  const body = `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`;
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function response(status, body = "") {
  return { ok: status >= 200 && status < 300, status, text: async () => body, body: { cancel: async () => {} } };
}

test("catalog has the Google Colab · Muse profile with no hard-coded endpoint", () => {
  const entry = catalogEntry(COLAB_CATALOG_ID);
  assert.ok(entry);
  assert.equal(entry.name, "Google Colab · Muse");
  assert.equal(entry.type, "openai");
  assert.equal(entry.baseUrl, "");
  assert.equal(entry.defaultModel, COLAB_DEFAULT_MODEL);
  assert.ok(entry.models.includes(COLAB_DEFAULT_MODEL));
  assert.match(entry.note, /HTTPS.*\/v1/i);
  assert.equal(isColabProvider({ catalogId: COLAB_CATALOG_ID }), true);
  assert.equal(isColabProvider({ name: "Google Colab · Muse" }), true);
  assert.equal(isColabProvider({ catalogId: "openai" }), false);
  assert.equal(isColabProvider(null), false);
});

test("Colab endpoint validation requires public HTTPS ending in /v1", () => {
  assert.equal(validateColabEndpoint(ENDPOINT).ok, true);
  assert.equal(validateColabEndpoint(ENDPOINT + "/").baseUrl, ENDPOINT);
  assert.match(validateColabEndpoint("").error, /Enter the Google Colab endpoint/);
  assert.match(validateColabEndpoint("not a url").error, /not a valid URL/);
  assert.match(validateColabEndpoint("http://muse.ngrok-free.app/v1").error, /HTTPS/);
  assert.match(validateColabEndpoint("https://muse.ngrok-free.app").error, /end in \/v1/);
  assert.match(validateColabEndpoint("https://muse.ngrok-free.app/v1?x=1").error, /query string/);
  assert.match(validateColabEndpoint("https://user:pass@muse.ngrok-free.app/v1").error, /username or password/);
  assert.match(validateColabEndpoint("https://127.0.0.1:8000/v1").error, /public HTTPS address/);
  assert.match(validateColabEndpoint("https://localhost/v1").error, /public HTTPS address/);
});

test("Colab profile validation checks endpoint, model and API key", () => {
  assert.deepEqual(validateColabProfile(colab()), { ok: true, errors: [], error: null });
  const bad = validateColabProfile({ baseUrl: "http://x/v1", model: "", apiKey: "" });
  assert.equal(bad.ok, false);
  assert.equal(bad.errors.length, 3);
  assert.match(bad.errors.join(" "), /HTTPS/);
  assert.match(bad.errors.join(" "), /model name/);
  assert.match(bad.errors.join(" "), /TRUST5_API_KEY/);
  // A key in the key pool also counts.
  assert.equal(validateColabProfile(colab({ apiKey: "", keys: [{ value: KEY }] })).ok, true);
});

test("Colab errors map to clear messages", () => {
  assert.match(colabErrorMessage({ status: 401 }), /rejected the API key/);
  assert.match(colabErrorMessage({ status: 403 }), /rejected the API key/);
  assert.match(colabErrorMessage({ status: 404 }), /model was not found/);
  assert.match(colabErrorMessage({ status: 502 }), /not available right now/);
  assert.match(colabErrorMessage({ message: "Failed to fetch" }), /Cannot reach the Colab server/);
  assert.match(colabErrorMessage({ status: 404, body: '{"error":{"message":"model not found"}}' }), /model was not found/);
  assert.match(colabErrorMessage({ status: 404, body: "<html>ngrok tunnel expired</html>" }), /address expired/);
  assert.equal(colabErrorMessage({ status: 400, message: "bad prompt" }), null);
});

test("Colab health check requests GET /models and checks the model name", async () => {
  const calls = [];
  const ok = await checkProviderHealth(colab(), {
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return response(200, JSON.stringify({ data: [{ id: COLAB_DEFAULT_MODEL }] }));
    },
  });
  assert.equal(ok.ok, true);
  assert.equal(calls[0].url, `${ENDPOINT}/models`);
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.headers.authorization, `Bearer ${KEY}`);
  assert.equal(calls[0].init.body, undefined);
  assert.match(ok.detail, /GET \/models/);
  assert.equal(ok.detail.includes(KEY), false);

  const missingModel = await checkProviderHealth(colab({ model: "missing-model.gguf" }), {
    fetchImpl: async () => response(200, JSON.stringify({ data: [{ id: COLAB_DEFAULT_MODEL }] })),
  });
  assert.equal(missingModel.ok, false);
  assert.match(missingModel.detail, /model.*was not found/);

  const rejected = await checkProviderHealth(colab(), {
    fetchImpl: async () => response(401, "unauthorized"),
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.httpStatus, 401);
  assert.match(rejected.detail, /rejected the API key/);

  const expired = await checkProviderHealth(colab(), {
    fetchImpl: async () => response(404, "<html>ngrok tunnel expired</html>"),
  });
  assert.equal(expired.ok, false);
  assert.match(expired.detail, /address expired/);

  const offline = await checkProviderHealth(colab(), {
    fetchImpl: async () => {
      throw new Error("Failed to fetch");
    },
  });
  assert.equal(offline.ok, false);
  assert.match(offline.detail, /Cannot reach the Colab server/);

  let fetched = false;
  const invalid = await checkProviderHealth(colab({ baseUrl: "https://muse.ngrok-free.app" }), {
    fetchImpl: async () => {
      fetched = true;
      return response(200, "{}");
    },
  });
  assert.equal(invalid.ok, false);
  assert.match(invalid.detail, /end in \/v1/);
  assert.equal(fetched, false);

  const noKey = await checkProviderHealth(colab({ apiKey: "" }), { fetchImpl: async () => response(200, "{}") });
  assert.equal(noKey.ok, false);
  assert.match(noKey.detail, /needs an API key/);
});

test("Colab chat completion works and rejected keys show a clear error", async () => {
  const calls = [];
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      return sseResponse("ready");
    };
    const result = await callModel(colab(), { model: COLAB_DEFAULT_MODEL, messages: [{ role: "user", content: "ping" }] });
    assert.equal(result.content, "ready");
    assert.equal(calls[0].url, `${ENDPOINT}/chat/completions`);
    assert.equal(calls[0].init.method, "POST");
    assert.equal(calls[0].init.headers.authorization, `Bearer ${KEY}`);
    assert.equal(JSON.parse(calls[0].init.body).model, COLAB_DEFAULT_MODEL);

    globalThis.fetch = async () => new Response('{"error":{"message":"invalid api key"}}', { status: 401 });
    await assert.rejects(
      () => callModel(colab(), { model: COLAB_DEFAULT_MODEL, messages: [{ role: "user", content: "ping" }] }),
      /rejected the API key/,
    );

    await assert.rejects(
      () => callModel(colab({ baseUrl: "http://muse-demo.ngrok-free.app/v1" }), { model: COLAB_DEFAULT_MODEL, messages: [] }),
      /must use HTTPS/,
    );
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("failover order uses priority, skips disabled cards and skips the active provider", () => {
  const config = {
    providers: [
      colab({ id: "secondary", priority: 2 }),
      colab({ id: "off", priority: 1, enabled: false }),
      colab({ id: "active", priority: 1 }),
      colab({ id: "primary", priority: 1 }),
      colab({ id: "no-url", baseUrl: "" }),
    ],
  };
  assert.deepEqual(fallbackPool(config, "active").map((p) => p.id), ["primary", "secondary"]);
  assert.deepEqual(orderFailoverProviders(config.providers).map((p) => p.id), ["active", "primary", "secondary"]);
  assert.equal(providerPriority({ priority: 0 }), 1);
  assert.equal(providerPriority({}), 100);
});

test("automatic failover tries the primary Colab endpoint, then the secondary", async () => {
  const primary = colab({ id: "primary", priority: 1, baseUrl: "https://primary-demo.ngrok-free.app/v1" });
  const secondary = colab({ id: "secondary", priority: 2, baseUrl: "https://secondary-demo.ngrok-free.app/v1" });
  const disabled = colab({ id: "disabled", priority: 0, enabled: false, baseUrl: "https://off-demo.ngrok-free.app/v1" });
  const config = { providers: [disabled, secondary, primary] };
  const fetched = [];
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      fetched.push(url);
      if (url.startsWith("https://primary-demo.ngrok-free.app")) throw new TypeError("Failed to fetch");
      return sseResponse("fallback ok");
    };
    let switchedTo = null;
    const out = await callWithFallback(
      callModel,
      primary,
      { model: primary.model, messages: [{ role: "user", content: "ping" }], failoverOn: ["quota", "auth", "timeout", "server"] },
      fallbackPool(config, primary.id),
      (alt) => { switchedTo = alt.id; },
    );
    assert.equal(out.content, "fallback ok");
    assert.equal(switchedTo, "secondary");
    assert.deepEqual(fetched, [
      "https://primary-demo.ngrok-free.app/v1/chat/completions",
      "https://secondary-demo.ngrok-free.app/v1/chat/completions",
    ]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("upgrade migration adds enabled/priority without changing user choices", () => {
  const old = {
    activeProviderId: "user-pick",
    activeModel: "my-model",
    settings: { enableVision: true, maxSteps: 100 },
    migrations: { visionDefault: true, maxSteps100: true },
    providers: [
      { id: "user-pick", name: "My provider", type: "openai", baseUrl: "https://api.example/v1", apiKey: "user-key", model: "my-model" },
      { id: "other", name: "Other", type: "openai", baseUrl: "https://other.example/v1", apiKey: "k", model: "m" },
    ],
  };
  const first = applyMigrations(old);
  assert.equal(first.changed, true);
  assert.equal(first.config.activeProviderId, "user-pick");
  assert.equal(first.config.providers[0].apiKey, "user-key");
  assert.equal(first.config.providers[0].enabled, true);
  assert.equal(first.config.providers[0].priority, 100);
  assert.equal(first.config.providers.length, 2);

  // The user then changes the flags; a later startup must not overwrite them.
  first.config.providers[0].enabled = false;
  first.config.providers[0].priority = 5;
  const second = applyMigrations(first.config);
  assert.equal(second.changed, false);
  assert.equal(second.config.providers[0].enabled, false);
  assert.equal(second.config.providers[0].priority, 5);
  assert.equal(second.config.activeProviderId, "user-pick");
});

test("existing Colab settings import once and never overwrite user settings or the active provider", () => {
  const legacy = {
    activeProviderId: "keep-me",
    providers: [{ id: "keep-me", name: "Keep", type: "openai", baseUrl: "https://keep.example/v1", model: "keep" }],
    colabEndpoint: "https://old-demo.ngrok-free.app/v1",
    colabModel: COLAB_DEFAULT_MODEL,
    colabApiKey: KEY,
    colabPriority: 3,
  };
  const out = importColabSettings(legacy, legacy);
  assert.equal(out.imported, true);
  assert.equal(out.changed, true);
  assert.equal(out.config.activeProviderId, "keep-me");
  const added = out.config.providers.find((p) => isColabProvider(p));
  assert.ok(added);
  assert.equal(added.baseUrl, "https://old-demo.ngrok-free.app/v1");
  assert.equal(added.model, COLAB_DEFAULT_MODEL);
  assert.equal(added.apiKey, KEY);
  assert.equal(added.priority, 3);
  assert.equal(added.enabled, true);

  // An existing Colab card with user values is not overwritten.
  const existing = {
    activeProviderId: "colab-1",
    providers: [colab({ id: "colab-1", baseUrl: "https://mine.ngrok-free.app/v1", model: "my-model.gguf", apiKey: "my-key-12345678", enabled: false, priority: 7 })],
    colabEndpoint: "https://old-demo.ngrok-free.app/v1",
    colabModel: COLAB_DEFAULT_MODEL,
    colabApiKey: KEY,
    colabPriority: 1,
    colabEnabled: true,
  };
  const kept = importColabSettings(existing, existing);
  assert.equal(kept.changed, false);
  const card = kept.config.providers[0];
  assert.equal(card.baseUrl, "https://mine.ngrok-free.app/v1");
  assert.equal(card.model, "my-model.gguf");
  assert.equal(card.apiKey, "my-key-12345678");
  assert.equal(card.enabled, false);
  assert.equal(card.priority, 7);
  assert.equal(kept.config.activeProviderId, "colab-1");

  // A card with missing fields gets only the empty fields filled.
  const partial = {
    providers: [colab({ id: "colab-part", baseUrl: "", apiKey: "", model: "", enabled: undefined, priority: undefined })],
    colabEndpoint: "https://fill-demo.ngrok-free.app/v1",
  };
  // Strip keys added by the helper so the card really has no endpoint/key/model.
  partial.providers[0] = { id: "colab-part", catalogId: COLAB_CATALOG_ID, name: "Google Colab · Muse", type: "openai", baseUrl: "", apiKey: "", model: "" };
  const filled = importColabSettings(partial, partial);
  assert.equal(filled.config.providers[0].baseUrl, "https://fill-demo.ngrok-free.app/v1");
  assert.equal(filled.config.providers[0].model, COLAB_DEFAULT_MODEL);
});

test("provider defaults are applied without touching other provider fields", () => {
  const out = applyProviderDefaults({ providers: [{ id: "a", enabled: false, priority: 9 }, { id: "b" }] });
  assert.equal(out.changed, true);
  assert.deepEqual(out.config.providers[0], { id: "a", enabled: false, priority: 9 });
  assert.deepEqual(out.config.providers[1], { id: "b", enabled: true, priority: 100 });
  assert.equal(applyProviderDefaults(out.config).changed, false);
});
