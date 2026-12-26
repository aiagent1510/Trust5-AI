"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const colab = require("../src/services/ai/colabProvider.cjs");
const profiles = require("../src/services/ai/modelProfiles.cjs");
const { checkProviderHealth } = require("../src/services/ai/providerHealth.cjs");
const providerUtils = require("../src/services/ai/providerUtils.cjs");
const fs = require("node:fs");
const path = require("node:path");
const schemaSource = fs.readFileSync(path.join(__dirname, "../src/services/storage/schema.js"), "utf8");

const ENDPOINT = "https://muse-demo.ngrok-free.app/v1";
const KEY = "trust5-colab-secret-key-123456";

function response(status, body = "") {
    return { ok: status >= 200 && status < 300, status, text: async () => body, body: { cancel: async () => {} } };
}

function colabProfile(extra = {}) {
    return profiles.normalizeModelProfile({
        id: "colab-primary", name: "Google Colab · Muse", provider: "colab-muse",
        model: colab.COLAB_MODEL, baseUrl: ENDPOINT, enabled: true, priority: 1, ...extra,
    });
}

test("provider profile validation: Google Colab · Muse is a registered OpenAI-compatible profile", () => {
    assert.ok(profiles.SUPPORTED_PROVIDERS.includes("colab-muse"));
    const defaults = profiles.getModelProfileDefaults("colab-muse");
    assert.equal(defaults.providerLabel, "Google Colab · Muse");
    assert.equal(defaults.baseUrl, "");
    assert.equal(defaults.model, colab.COLAB_MODEL);
    assert.equal(defaults.keyName, "colab_muse");
    assert.equal(defaults.requiresKey, true);
    assert.equal(defaults.apiMode, "chat-completions");
    assert.equal(profiles.isOpenAICompatibleProvider("colab-muse"), true);
    assert.equal(profiles.apiKeyNameForProvider("colab-muse"), "colab_muse");

    const profile = colabProfile();
    assert.equal(profile.provider, "colab-muse");
    assert.equal(profile.baseUrl, ENDPOINT);
    assert.equal(profile.enabled, true);
    assert.equal(profile.priority, 1);
    assert.equal(Object.hasOwn(profile, "apiKey"), false);
});

test("profile validation rejects bad or temporary-looking endpoints with clear messages", () => {
    const base = { id: "c", name: "Google Colab · Muse", provider: "colab-muse", model: colab.COLAB_MODEL };
    assert.throws(() => profiles.normalizeModelProfile({ ...base, baseUrl: "" }), /Enter the Google Colab endpoint/);
    assert.throws(() => profiles.normalizeModelProfile({ ...base, baseUrl: "http://muse.ngrok-free.app/v1" }), /must use HTTPS/);
    assert.throws(() => profiles.normalizeModelProfile({ ...base, baseUrl: "https://muse.ngrok-free.app" }), /end in \/v1/);
    assert.throws(() => profiles.normalizeModelProfile({ ...base, baseUrl: "https://127.0.0.1:8000/v1" }), /public HTTPS address/);
    assert.throws(() => profiles.normalizeModelProfile({ ...base, baseUrl: "https://u:p@muse.ngrok-free.app/v1" }), /username or password/);
    assert.throws(() => profiles.normalizeModelProfile({ ...base, baseUrl: ENDPOINT, model: "" }), /model identifier/);
});

test("API key is stored only in the encrypted ApiKeys category under colab_muse", () => {
    const apiBlock = schemaSource.slice(schemaSource.indexOf("StorageCategoryEnum.ApiKeys"), schemaSource.indexOf("StorageCategoryEnum.Preferences"));
    assert.match(apiBlock, /colab_muse:\s*\{[\s\S]*?sensitive:\s*true/);
    assert.match(apiBlock, /colab_muse:\s*\{[\s\S]*?defaultValue:\s*""/);
    assert.equal(Object.hasOwn(colabProfile(), "apiKey"), false);
    // The Settings key list is built from provider key names, so the Colab key appears there.
    const keyNames = Object.values(profiles.PROVIDER_DEFINITIONS).map((d) => d.keyName).filter(Boolean);
    assert.ok(keyNames.includes("colab_muse"));
});

test("Health Check requests GET {baseUrl}/models and checks the model name", async () => {
    const seen = [];
    const ok = await checkProviderHealth(colabProfile(), {
        apiKey: KEY,
        now: (() => { let t = 100; return () => (t += 35); })(),
        fetchImpl: async (url, init) => {
            seen.push({ url, init });
            return response(200, JSON.stringify({ data: [{ id: colab.COLAB_MODEL }] }));
        },
    });
    assert.equal(ok.ok, true);
    assert.equal(seen[0].url, `${ENDPOINT}/models`);
    assert.equal(seen[0].init.method, "GET");
    assert.equal(seen[0].init.headers.authorization, `Bearer ${KEY}`);
    assert.equal(seen[0].init.body, undefined);
    assert.match(ok.detail, /GET \/models/);
    assert.equal(ok.detail.includes(KEY), false);

    const missing = await checkProviderHealth(colabProfile({ model: "missing.gguf" }), {
        apiKey: KEY,
        fetchImpl: async () => response(200, JSON.stringify({ data: [{ id: colab.COLAB_MODEL }] })),
    });
    assert.equal(missing.ok, false);
    assert.match(missing.detail, /model.*was not found/);

    const noKey = await checkProviderHealth(colabProfile(), { fetchImpl: async () => response(200, "{}") });
    assert.equal(noKey.ok, false);
    assert.match(noKey.detail, /needs an API key/);

    const invalid = await checkProviderHealth({ ...colabProfile(), provider: "colab-muse", baseUrl: "https://muse.ngrok-free.app" }, {
        apiKey: KEY,
        fetchImpl: async () => { throw new Error("should not fetch"); },
    });
    assert.equal(invalid.ok, false);
    assert.match(invalid.detail, /end in \/v1/);
});

test("Health Check maps 401/403, expired runtime, server unavailable and network errors", async () => {
    const cases = [
        [401, "unauthorized", /rejected the API key/],
        [403, "forbidden", /rejected the API key/],
        [404, "<html>ngrok tunnel expired</html>", /address expired/],
        [503, "busy", /not available right now/],
    ];
    for (const [status, body, pattern] of cases) {
        const result = await checkProviderHealth(colabProfile(), {
            apiKey: KEY,
            fetchImpl: async () => response(status, body),
        });
        assert.equal(result.ok, false, `status ${status}`);
        assert.match(result.detail, pattern);
        assert.equal(result.detail.includes(KEY), false);
    }
    const offline = await checkProviderHealth(colabProfile(), {
        apiKey: KEY,
        fetchImpl: async () => { throw new Error("Failed to fetch"); },
    });
    assert.equal(offline.ok, false);
    assert.match(offline.detail, /Cannot reach the Colab server/);
});

test("Colab errors map clearly and are classified for ordered failover", () => {
    assert.match(colab.colabErrorMessage({ status: 401 }), /rejected the API key/);
    assert.match(colab.colabErrorMessage({ status: 404, body: "model_not_found" }), /model was not found/);
    assert.match(colab.colabErrorMessage({ status: 502 }), /not available right now/);
    assert.match(colab.colabErrorMessage({ message: "Failed to fetch" }), /Cannot reach the Colab server/);

    const unavailable = new Error("Cannot reach the Colab server.");
    unavailable.unavailable = true;
    assert.equal(providerUtils.classifyFailoverError(unavailable).retry, true);
    const auth = new Error("The Colab server rejected the API key.");
    auth.status = 401;
    assert.equal(providerUtils.classifyFailoverError(auth).retry, false);
    const model = new Error("model was not found");
    model.status = 404;
    assert.equal(providerUtils.classifyFailoverError(model).retry, false);
});

test("chat completion request is minimal, uses the stored key and parses the reply", async () => {
    const profile = colabProfile();
    const request = colab.buildChatCompletionRequest(profile, KEY, "Reply with exactly: TRUST5_OK");
    assert.equal(request.url, `${ENDPOINT}/chat/completions`);
    assert.equal(request.options.method, "POST");
    assert.equal(request.options.headers.Authorization, `Bearer ${KEY}`);
    const body = JSON.parse(request.options.body);
    assert.equal(body.model, colab.COLAB_MODEL);
    assert.equal(body.stream, false);
    assert.equal(body.max_tokens, 24);
    assert.equal(body.messages[0].role, "user");

    assert.equal(colab.parseChatReply({ choices: [{ message: { content: "TRUST5_OK" } }] }), "TRUST5_OK");
    assert.throws(() => colab.buildChatCompletionRequest(profile, ""), /needs an API key/);
    assert.throws(() => colab.buildChatCompletionRequest({ ...profile, baseUrl: "http://x/v1" }, KEY), /must use HTTPS/);
    assert.throws(() => colab.buildChatCompletionRequest({ ...profile, model: "" }, KEY), /model name/);

    // The endpoint contract: a minimal request over fetch returns the reply.
    const calls = [];
    const realFetch = globalThis.fetch;
    try {
        globalThis.fetch = async (url, init) => {
            calls.push({ url, init });
            return response(200, JSON.stringify({ choices: [{ message: { content: "TRUST5_OK" }, finish_reason: "stop" }] }));
        };
        const res = await fetch(request.url, request.options);
        assert.equal(colab.parseChatReply(JSON.parse(await res.text())), "TRUST5_OK");
        assert.equal(calls[0].url, `${ENDPOINT}/chat/completions`);
        assert.equal(JSON.parse(calls[0].init.body).model, colab.COLAB_MODEL);
    } finally {
        globalThis.fetch = realFetch;
    }
});

test("ordered failover follows priority and skips disabled profiles", () => {
    const list = [
        colabProfile({ id: "secondary", priority: 2 }),
        colabProfile({ id: "off", priority: 1, enabled: false }),
        colabProfile({ id: "primary", priority: 1 }),
        colabProfile({ id: "active", priority: 1 }),
    ];
    assert.deepEqual(colab.orderProfilesForFailover(list, "active").map((p) => p.id), ["primary", "secondary"]);
    assert.deepEqual(colab.orderProfilesForFailover(list).map((p) => p.id), ["primary", "active", "secondary"]);
    assert.equal(colab.providerPriority({ priority: 0 }), 1);
    assert.equal(colab.providerPriority({}), 100);
});

test("upgrade persistence keeps the selected profile and imports legacy Colab settings once", () => {
    const existing = [
        colabProfile({ id: "custom", priority: 4, enabled: false }),
        profiles.normalizeModelProfile({ id: "local", name: "Local", provider: "ollama", model: "gemma4:e4b" }),
    ];
    // Saving and reloading keeps user values, including disabled and priority.
    const roundTrip = existing.map((p) => profiles.normalizeModelProfile(JSON.parse(JSON.stringify(p))));
    assert.deepEqual(roundTrip.map((p) => [p.id, p.provider, p.baseUrl, p.enabled, p.priority]), [
        ["custom", "colab-muse", ENDPOINT, false, 4],
        ["local", "ollama", "http://localhost:11434", true, 100],
    ]);

    // Legacy Colab settings are imported only when no Colab profile exists.
    const legacy = { colabEndpoint: "https://legacy-demo.ngrok-free.app/v1", colabModel: colab.COLAB_MODEL, colabPriority: 3 };
    const created = colab.importLegacyColab([roundTrip[1]], legacy);
    assert.equal(created.imported, true);
    assert.equal(created.changed, true);
    const added = created.profiles.find((p) => p.provider === "colab-muse");
    assert.equal(added.baseUrl, "https://legacy-demo.ngrok-free.app/v1");
    assert.equal(added.priority, 3);
    assert.equal(added.keyName, "colab_muse");
    // The existing local profile and its settings are untouched.
    assert.deepEqual(created.profiles[0], roundTrip[1]);

    // An existing Colab profile is not overwritten, and a second import changes nothing.
    const kept = colab.importLegacyColab(roundTrip, legacy);
    assert.equal(kept.changed, false);
    assert.deepEqual(kept.profiles[0], existing[0]);
    assert.equal(kept.profiles.length, 2);
});

test("legacy Colab-compatible profiles and field aliases migrate without losing values", () => {
    const migrated = profiles.normalizeModelProfile({
        id: "old-colab", name: "My Colab Muse", provider: "openai-compatible",
        endpoint: ENDPOINT, modelName: colab.COLAB_MODEL, isEnabled: false, order: 6,
        providerLabel: "Google Colab · Muse", keyName: "openai_compatible",
    });
    assert.equal(migrated.provider, "colab-muse");
    assert.equal(migrated.baseUrl, ENDPOINT);
    assert.equal(migrated.model, colab.COLAB_MODEL);
    assert.equal(migrated.enabled, false);
    assert.equal(migrated.priority, 6);
    // A user's existing key storage slot is kept instead of forcing a new one.
    assert.equal(migrated.keyName, "openai_compatible");
});
