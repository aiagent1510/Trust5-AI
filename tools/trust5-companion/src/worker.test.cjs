const test = require("node:test");
const assert = require("node:assert/strict");
const { getWorkerConfig, executeTextTask } = require("./worker");

test("worker requires an explicit model and defaults to local Ollama", () => {
    assert.equal(getWorkerConfig({}), null);
    assert.deepEqual(getWorkerConfig({ TRUST5_AI_MODEL: "qwen2.5:7b" }), {
        baseUrl: "http://127.0.0.1:11434/v1", model: "qwen2.5:7b", apiKey: "ollama"
    });
});

test("worker rejects credentials embedded in endpoint URLs", () => {
    assert.throws(() => getWorkerConfig({ TRUST5_AI_MODEL: "x", TRUST5_AI_BASE_URL: "https://user:pass@example.com/v1" }), /Do not put credentials/);
});

test("worker sends a bounded OpenAI-compatible text request and extracts its answer", async () => {
    let sent;
    const result = await executeTextTask({ instruction: "Summarise this" }, {
        config: { baseUrl: "http://127.0.0.1:11434/v1", model: "test-model", apiKey: "test-key" },
        fetch: async (url, options) => {
            sent = { url, options, body: JSON.parse(options.body) };
            return { ok: true, json: async () => ({ choices: [{ message: { content: "Completed summary." } }] }) };
        }
    });
    assert.equal(result, "Completed summary.");
    assert.equal(sent.url, "http://127.0.0.1:11434/v1/chat/completions");
    assert.equal(sent.body.model, "test-model");
    assert.equal(sent.options.headers.authorization, "Bearer test-key");
    assert.equal(sent.body.messages[1].content, "Summarise this");
});

test("worker reports provider errors without leaking response bodies", async () => {
    await assert.rejects(() => executeTextTask({ instruction: "x" }, {
        config: { baseUrl: "http://127.0.0.1:11434/v1", model: "m", apiKey: "k" },
        fetch: async () => ({ ok: false, status: 503 })
    }), /HTTP 503/);
});
