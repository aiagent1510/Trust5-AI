const test = require("node:test");
const assert = require("node:assert/strict");
const { parseLoopbackEndpoint, runLocalSmoke } = require("../scripts/localSmokeTest.cjs");

test("local smoke helper rejects non-loopback, HTTPS, and credential-bearing endpoints", () => {
    for (const url of ["https://localhost:11434", "http://example.com:11434", "http://user:pass@localhost:11434", "http://localhost:11434/?key=secret"]) {
        assert.throws(() => parseLoopbackEndpoint(url), /loopback/);
    }
    assert.equal(parseLoopbackEndpoint("http://[::1]:1234").hostname, "[::1]");
});

test("live smoke test is disabled by default and requires explicit model and opt-in", async () => {
    let calls = 0;
    await assert.rejects(runLocalSmoke({ env: {}, fetchImpl: async () => { calls++; } }), /opt-in/);
    await assert.rejects(runLocalSmoke({ env: { TRUST5_LOCAL_SMOKE: "1" }, fetchImpl: async () => { calls++; } }), /TRUST5_SMOKE_MODEL/);
    assert.equal(calls, 0);
});

test("opt-in Ollama smoke sends only a short prompt to loopback without credentials", async () => {
    let request;
    const result = await runLocalSmoke({
        env: { TRUST5_LOCAL_SMOKE: "1", TRUST5_SMOKE_MODEL: "user-picked-model" },
        fetchImpl: async (url, options) => {
            request = { url: String(url), options };
            return new Response(JSON.stringify({ message: { content: "TRUST5_LOCAL_SMOKE_OK" } }));
        },
    });
    assert.equal(request.url, "http://localhost:11434/api/chat");
    assert.equal(request.options.headers.Authorization, undefined);
    assert.equal(JSON.parse(request.options.body).model, "user-picked-model");
    assert.equal(result.markerMatched, true);
});

test("local smoke bounds endpoint response bytes", async () => {
    await assert.rejects(runLocalSmoke({
        env: { TRUST5_LOCAL_SMOKE: "1", TRUST5_SMOKE_MODEL: "local-model" },
        fetchImpl: async () => new Response("x".repeat(256 * 1024 + 1)),
    }), /256 KB/);
});

test("OpenAI-compatible smoke routes to the configured loopback /v1 endpoint", async () => {
    let target;
    const result = await runLocalSmoke({
        env: { TRUST5_LOCAL_SMOKE: "1", TRUST5_SMOKE_PROVIDER: "openai-compatible", TRUST5_SMOKE_BASE_URL: "http://localhost:1235/v1", TRUST5_SMOKE_MODEL: "local-model" },
        fetchImpl: async (url) => { target = String(url); return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] })); },
    });
    assert.equal(target, "http://localhost:1235/v1/chat/completions");
    assert.equal(result.markerMatched, false);
});
