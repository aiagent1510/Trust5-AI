"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { benchmarkOpenAICompatible, safeEndpoint } = require("../src/services/ai/freeApiBenchmark.cjs");

const profile = { baseUrl: "https://api.example.test/v1", model: "test-model" };
const response = (status, data) => ({ ok: status >= 200 && status < 300, status, statusText: "test", text: async () => JSON.stringify(data) });

test("blocks insecure non-local benchmark endpoints", () => {
    assert.throws(() => safeEndpoint("http://example.com/v1"), /HTTPS/);
    assert.equal(safeEndpoint("http://localhost:1234/v1"), "http://localhost:1234/v1");
});

test("chat benchmark verifies the expected deterministic response", async () => {
    const result = await benchmarkOpenAICompatible(profile, "chat", { fetchImpl: async () => response(200, { choices: [{ message: { content: "TRUST5_CHAT_OK" } }] }) });
    assert.equal(result.passed, true);
    assert.equal(result.task, "chat");
});

test("coding benchmark checks for executable-looking code", async () => {
    const result = await benchmarkOpenAICompatible(profile, "coding", { fetchImpl: async () => response(200, { choices: [{ message: { content: "function add(a,b) { return a + b; }" } }] }) });
    assert.equal(result.passed, true);
});

test("browser benchmark requires the requested function call", async () => {
    const result = await benchmarkOpenAICompatible(profile, "browser", { fetchImpl: async () => response(200, { choices: [{ message: { content: null, tool_calls: [{ function: { name: "trust5_probe", arguments: JSON.stringify({ status: "ok" })status\\":\\"ok\\"}" } }] } }] }) });
    assert.equal(result.passed, true);
});

test("vision benchmark sends a harmless test image and requires an image response", async () => {
    let sentImage = false;
    const result = await benchmarkOpenAICompatible(profile, "vision", { fetchImpl: async (_url, init) => { sentImage = JSON.parse(init.body).messages[0].content.some((part) => part.type === "image_url"); return response(200, { choices: [{ message: { content: "A blue circle on a white background." } }] }); } });
    assert.equal(sentImage, true);
    assert.equal(result.passed, true);
});

test("401 is reported as needing a key, not a broken provider", async () => {
    const result = await benchmarkOpenAICompatible(profile, "chat", { fetchImpl: async () => response(401, { error: { message: "invalid key" } }) });
    assert.equal(result.status, "needs-key");
    assert.equal(result.passed, false);
});
