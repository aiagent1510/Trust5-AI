// Kaggle · Qwen3.8-27B Vision Abliterated: catalog entry, preset dropdown,
// endpoint rules, health check and chat call.
import test from "node:test";
import assert from "node:assert/strict";
import {
  KAGGLE_CATALOG_ID,
  KAGGLE_DEFAULT_MODEL,
  KAGGLE_MODEL_LABEL,
  KAGGLE_PROVIDER_NAME,
  isKaggleProvider,
  kaggleErrorFor,
  kaggleErrorMessage,
  kaggleKeyOf,
  validateKaggleEndpoint,
  validateKaggleProfile,
} from "../src/common/kaggle-provider.js";
import { catalogEntry } from "../src/common/provider-catalog.js";
import { PROVIDER_PRESETS } from "../src/common/constants.js";
import { checkProviderHealth } from "../src/common/provider-health.js";
import { callModel } from "../src/background/providers.js";

const ENDPOINT = "https://kaggle-demo.ngrok-free.app/v1";
const KEY = "trust5-kaggle-secret-key-123456";

function kaggle(extra = {}) {
  return {
    id: "kaggle-1",
    catalogId: KAGGLE_CATALOG_ID,
    name: KAGGLE_PROVIDER_NAME,
    type: "openai",
    baseUrl: ENDPOINT,
    apiKey: KEY,
    model: KAGGLE_DEFAULT_MODEL,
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

test("Kaggle Qwen is in the provider dropdown and the catalog with no hard-coded URL", () => {
  const preset = PROVIDER_PRESETS.find((p) => p.id === KAGGLE_CATALOG_ID);
  assert.ok(preset, "Add a provider… dropdown has the Kaggle Qwen entry");
  assert.match(preset.name, /Kaggle · Qwen3\.8-27B Vision Abliterated/);
  assert.match(preset.name, /13 GB quantized/);
  assert.equal(preset.type, "openai");
  assert.equal(preset.defaultModel, KAGGLE_DEFAULT_MODEL);
  assert.equal(preset.baseUrl, "", "the user's tunnel URL is never hard-coded");
  assert.match(preset.hint, /tunnel/i);
  assert.equal(preset.suggestions[0].model, "qwen3.8-27b-abliterated");
  assert.equal(preset.suggestions[0].label, KAGGLE_MODEL_LABEL);

  const entry = catalogEntry(KAGGLE_CATALOG_ID);
  assert.ok(entry);
  assert.equal(entry.name, KAGGLE_PROVIDER_NAME);
  assert.equal(entry.type, "openai");
  assert.equal(entry.baseUrl, "");
  assert.equal(entry.defaultModel, "qwen3.8-27b-abliterated");
  assert.deepEqual(entry.models, ["qwen3.8-27b-abliterated"]);
  assert.match(entry.note, /HTTPS.*\/v1/i);
  assert.match(entry.note, /13 GB quantized/);
  assert.match(entry.note, /GPU/);
  assert.equal(isKaggleProvider({ catalogId: KAGGLE_CATALOG_ID }), true);
  assert.equal(isKaggleProvider({ presetId: KAGGLE_CATALOG_ID }), true);
  assert.equal(isKaggleProvider({ name: KAGGLE_PROVIDER_NAME }), true);
  assert.equal(isKaggleProvider({ name: "Kaggle Qwen server" }), true);
  assert.equal(isKaggleProvider({ catalogId: "openai" }), false);
  assert.equal(isKaggleProvider(null), false);
  assert.equal(kaggleKeyOf({ keys: [{ value: " k " }] }), "k");
  assert.equal(kaggleKeyOf({}), "");
});

test("Kaggle tunnel URL must be public HTTPS and end in /v1", () => {
  assert.equal(validateKaggleEndpoint(ENDPOINT).ok, true);
  assert.equal(validateKaggleEndpoint(ENDPOINT + "/").baseUrl, ENDPOINT);
  assert.equal(validateKaggleEndpoint("https://abc.trycloudflare.com/v1").ok, true);
  assert.match(validateKaggleEndpoint("").error, /Enter the Kaggle tunnel URL/);
  assert.match(validateKaggleEndpoint("not a url").error, /not a valid URL/);
  assert.match(validateKaggleEndpoint("http://abc.ngrok-free.app/v1").error, /HTTPS/);
  assert.match(validateKaggleEndpoint("https://abc.ngrok-free.app").error, /end in \/v1/);
  assert.match(validateKaggleEndpoint("https://abc.ngrok-free.app/v1?x=1").error, /query string/);
  assert.match(validateKaggleEndpoint("https://user:pass@abc.ngrok-free.app/v1").error, /username or password/);
  assert.match(validateKaggleEndpoint("https://127.0.0.1:8000/v1").error, /public HTTPS/);
  assert.match(validateKaggleEndpoint("https://localhost/v1").error, /public HTTPS/);
});

test("Kaggle profile validation checks URL, model and temporary key", () => {
  assert.equal(validateKaggleProfile(kaggle()).ok, true);
  const noKey = validateKaggleProfile(kaggle({ apiKey: "", keys: [] }));
  assert.equal(noKey.ok, false);
  assert.match(noKey.error, /temporary API key/);
  const badUrl = validateKaggleProfile(kaggle({ baseUrl: "https://abc.ngrok-free.app" }));
  assert.equal(badUrl.ok, false);
  assert.match(badUrl.error, /end in \/v1/);
  const noModel = validateKaggleProfile(kaggle({ model: " " }));
  assert.equal(noModel.ok, false);
  assert.match(noModel.error, /model name/);
  assert.equal(validateKaggleProfile({ baseUrl: ENDPOINT, apiKey: KEY, model: KAGGLE_DEFAULT_MODEL }).errors.length, 0);
});

test("Kaggle errors become clear messages", () => {
  assert.match(kaggleErrorMessage({ status: 401, body: "unauthorized" }), /rejected the API key/);
  assert.match(kaggleErrorMessage({ status: 403, body: "forbidden" }), /rejected the API key/);
  assert.match(kaggleErrorMessage({ status: 502, body: "bad gateway" }), /Kaggle session may have stopped/);
  assert.match(kaggleErrorMessage({ status: 404, body: "model qwen3.8-27b-abliterated not found" }), /model was not found/);
  assert.match(kaggleErrorMessage({ status: 404, body: "<html>ngrok tunnel expired</html>" }), /address expired/);
  assert.match(kaggleErrorMessage({ status: 404, body: "cloudflared tunnel not found" }), /address expired/);
  assert.match(kaggleErrorMessage({ status: 404, body: "no route" }), /answered 404/);
  assert.match(kaggleErrorMessage({ message: "Failed to fetch" }), /Cannot reach the Kaggle server/);
  assert.equal(kaggleErrorMessage({ status: 400, message: "bad prompt" }), null);
  assert.equal(kaggleErrorFor({ catalogId: "openai" }, { status: 401 }), null);
  assert.match(kaggleErrorFor(kaggle(), { status: 401 }), /rejected the API key/);
});

test("Kaggle health check asks GET /models and checks the model", async () => {
  const calls = [];
  const ok = await checkProviderHealth(kaggle(), {
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return response(200, JSON.stringify({ data: [{ id: KAGGLE_DEFAULT_MODEL }] }));
    },
  });
  assert.equal(ok.ok, true);
  assert.equal(calls[0].url, `${ENDPOINT}/models`);
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.headers.authorization, `Bearer ${KEY}`);
  assert.equal(calls[0].init.body, undefined);
  assert.match(ok.detail, /GET \/models/);
  assert.equal(ok.detail.includes(KEY), false);

  const missingModel = await checkProviderHealth(kaggle({ model: "other-model" }), {
    fetchImpl: async () => response(200, JSON.stringify({ data: [{ id: KAGGLE_DEFAULT_MODEL }] })),
  });
  assert.equal(missingModel.ok, false);
  assert.match(missingModel.detail, /model.*was not found/);

  const rejected = await checkProviderHealth(kaggle(), { fetchImpl: async () => response(401, "unauthorized") });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.httpStatus, 401);
  assert.match(rejected.detail, /rejected the API key/);

  const expired = await checkProviderHealth(kaggle(), {
    fetchImpl: async () => response(404, "<html>ngrok tunnel expired</html>"),
  });
  assert.equal(expired.ok, false);
  assert.match(expired.detail, /address expired/);

  const offline = await checkProviderHealth(kaggle(), {
    fetchImpl: async () => {
      throw new Error("Failed to fetch");
    },
  });
  assert.equal(offline.ok, false);
  assert.match(offline.detail, /Cannot reach the Kaggle server/);

  let fetched = false;
  const invalid = await checkProviderHealth(kaggle({ baseUrl: "https://kaggle-demo.ngrok-free.app" }), {
    fetchImpl: async () => {
      fetched = true;
      return response(200, "{}");
    },
  });
  assert.equal(invalid.ok, false);
  assert.match(invalid.detail, /end in \/v1/);
  assert.equal(fetched, false);

  const noKey = await checkProviderHealth(kaggle({ apiKey: "" }), { fetchImpl: async () => response(200, "{}") });
  assert.equal(noKey.ok, false);
  assert.match(noKey.detail, /temporary API key/);
});

test("Kaggle chat completion works like any OpenAI-compatible provider", async () => {
  const calls = [];
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      return sseResponse("ready");
    };
    const result = await callModel(kaggle(), { model: KAGGLE_DEFAULT_MODEL, messages: [{ role: "user", content: "ping" }] });
    assert.equal(result.content, "ready");
    assert.equal(calls[0].url, `${ENDPOINT}/chat/completions`);
    assert.equal(calls[0].init.method, "POST");
    assert.equal(calls[0].init.headers.authorization, `Bearer ${KEY}`);
    assert.equal(JSON.parse(calls[0].init.body).model, "qwen3.8-27b-abliterated");

    globalThis.fetch = async () => new Response('{"error":{"message":"invalid api key"}}', { status: 401 });
    await assert.rejects(
      () => callModel(kaggle(), { model: KAGGLE_DEFAULT_MODEL, messages: [{ role: "user", content: "ping" }] }),
      /rejected the API key/,
    );

    await assert.rejects(
      () => callModel(kaggle({ baseUrl: "http://kaggle-demo.ngrok-free.app/v1" }), { model: KAGGLE_DEFAULT_MODEL, messages: [] }),
      /must use HTTPS/,
    );

    await assert.rejects(
      () => callModel(kaggle({ apiKey: "", keys: [] }), { model: KAGGLE_DEFAULT_MODEL, messages: [] }),
      /needs an API key/,
    );
  } finally {
    globalThis.fetch = realFetch;
  }
});
