const test = require("node:test");
const assert = require("node:assert/strict");
const { testModelCapabilities } = require("../src/services/ai/modelCapabilityTest.cjs");

function fakeFetch(_url, options) {
    const body = JSON.parse(options.body);
    const tool = body.tools?.length;
    const vision = JSON.stringify(body.messages).includes("image/png");
    const data = { choices: [{ message: tool ? { tool_calls: [{ function: { name: "trust5_echo" } }] } : { content: vision ? "red" : "TRUST5_OK" } }] };
    return Promise.resolve({ ok: true, status: 200, text: async () => JSON.stringify(data) });
}

test("capability probes exercise authenticated text, tool and vision requests for compatible providers", async () => {
    const calls = [];
    const fetch = async (url, options) => { calls.push({ url, options }); return fakeFetch(url, options); };
    const result = await testModelCapabilities({ provider: "deepseek", model: "deepseek-chat", baseUrl: "https://api.deepseek.com/v1" }, "secret-test-key", { fetch });
    assert.deepEqual(result.results, { text: "pass", tools: "pass", vision: "pass" });
    assert.equal(calls.length, 3);
    assert.ok(calls.every((call) => call.options.headers.Authorization === "Bearer secret-test-key"));
    assert.ok(calls.every((call) => call.url === "https://api.deepseek.com/v1/chat/completions"));
});

test("capability probes reject missing credentials and propagate cancellation", async () => {
    await assert.rejects(testModelCapabilities({ provider: "openai", model: "gpt-test", baseUrl: "https://api.openai.com/v1" }, "", { fetch: fakeFetch }), /API key/);
    const controller = new AbortController(); controller.abort();
    await assert.rejects(testModelCapabilities({ provider: "ollama", model: "llama", baseUrl: "http://localhost:11434" }, "", { fetch: fakeFetch, signal: controller.signal }), { name: "AbortError" });
});

test("capability probe fails closed when response omits requested tool capability", async () => {
    const result = await testModelCapabilities({ provider: "groq", model: "model-x", baseUrl: "https://api.groq.com/openai/v1" }, "k", { fetch: async (_url, options) => {
        const body = JSON.parse(options.body);
        return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: body.tools?.length ? { content: "I cannot call that tool" } : { content: "OK" } }] }) };
    } });
    assert.equal(result.results.text, "pass");
    assert.equal(result.results.tools, "fail");
    assert.equal(result.results.vision, "pass");
});
