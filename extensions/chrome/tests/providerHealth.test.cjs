"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { checkProviderHealth, redactHealthDetail } = require("../src/services/ai/providerHealth.cjs");

function response(status, body = "", headers = {}) {
    return { ok: status >= 200 && status < 300, status, text: async () => body, headers, body: { cancel: async () => {} } };
}

test("health check sends one tiny chat request and reports latency without the key", async () => {
    let seen = null;
    const result = await checkProviderHealth({ provider: "openai-compatible", baseUrl: "https://api.example/v1/", model: "test-model" }, {
        apiKey: "sk-test-secret-key-123456",
        now: (() => { let t = 100; return () => (t += 40); })(),
        fetchImpl: async (url, init) => { seen = { url, init }; return response(200, "{}"); },
    });
    assert.equal(result.ok, true);
    assert.equal(result.latencyMs, 40);
    assert.equal(seen.url, "https://api.example/v1/chat/completions");
    assert.equal(seen.init.method, "POST");
    assert.equal(seen.init.headers.authorization, "Bearer sk-test-secret-key-123456");
    assert.equal(JSON.parse(seen.init.body).max_tokens, 8);
    assert.equal(result.detail.includes("sk-test-secret-key-123456"), false);
    assert.equal(result.keyless, false);
});

test("a provider error body that echoes the key is redacted", async () => {
    const result = await checkProviderHealth({ provider: "openai", baseUrl: "https://api.example/v1", model: "m" }, {
        apiKey: "sk-verysecretkey12345",
        fetchImpl: async () => response(401, JSON.stringify({ error: { message: "Invalid key sk-verysecretkey12345" } })),
    });
    assert.equal(result.ok, false);
    assert.equal(result.httpStatus, 401);
    assert.equal(result.detail.includes("sk-verysecretkey12345"), false);
    assert.match(result.detail, /\[key\]/);
    assert.match(result.detail, /Check the API key/);
    assert.equal(redactHealthDetail("token AIzaabcdefghijklmnopqrstuvwxyz123 ok", ""), "token [key] ok");
});

test("keyless local profile omits the key and missing base URL fails clearly", async () => {
    let headers = null;
    const local = await checkProviderHealth({ provider: "ollama", baseUrl: "http://localhost:11434/v1", model: "gemma" }, {
        fetchImpl: async (url, init) => { headers = init.headers; return response(200, "{}"); },
    });
    assert.equal(local.ok, true);
    assert.equal(local.keyless, true);
    assert.equal(headers.authorization, undefined);
    const noBase = await checkProviderHealth({ provider: "openai", baseUrl: "", model: "m" }, { apiKey: "sk-123456789" });
    assert.equal(noBase.ok, false);
    assert.match(noBase.detail, /Base URL/);
});

test("no model uses the model list, network errors are reported and keyless quota says add a key", async () => {
    let url = "";
    const list = await checkProviderHealth({ provider: "openai", baseUrl: "https://api.example/v1", model: "" }, {
        fetchImpl: async (u, init) => { url = u; assert.equal(init.method, "GET"); return response(200, "{}"); },
    });
    assert.equal(list.ok, true);
    assert.equal(url, "https://api.example/v1/models");
    const net = await checkProviderHealth({ provider: "openai", baseUrl: "https://api.example/v1", model: "m" }, {
        fetchImpl: async () => { throw new Error("offline"); },
    });
    assert.equal(net.ok, false);
    assert.match(net.detail, /Network error: offline/);
    const quota = await checkProviderHealth({ provider: "openai-compatible", baseUrl: "https://api.example/v1", model: "m" }, {
        fetchImpl: async () => response(429, ""),
    });
    assert.equal(quota.ok, false);
    assert.match(quota.detail, /needs a key/);
});

test("anthropic health check uses the messages endpoint and x-api-key header", async () => {
    let seen = null;
    const result = await checkProviderHealth({ provider: "anthropic", model: "claude-test" }, {
        apiKey: "sk-ant-example-key-1234",
        fetchImpl: async (url, init) => { seen = { url, init }; return response(200, "{}"); },
    });
    assert.equal(result.ok, true);
    assert.equal(seen.url, "https://api.anthropic.com/v1/messages");
    assert.equal(seen.init.headers["x-api-key"], "sk-ant-example-key-1234");
    assert.equal(seen.init.headers.authorization, undefined);
    assert.equal(JSON.parse(seen.init.body).max_tokens, 8);
});
