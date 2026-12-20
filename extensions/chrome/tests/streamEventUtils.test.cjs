const test = require("node:test");
const assert = require("node:assert/strict");
const { extractProviderStreamDelta } = require("../src/services/ai/streamEventUtils.cjs");

test("OpenAI-compatible reasoning deltas are separated from the answer", () => {
    assert.deepEqual(extractProviderStreamDelta("meta", {
        choices: [{ delta: { reasoning_content: "Check the facts. ", content: "" } }],
    }), { text: "", reasoning: "Check the facts. " });
    assert.deepEqual(extractProviderStreamDelta("xai", {
        choices: [{ delta: { content: "Hello" } }],
    }), { text: "Hello", reasoning: "" });
    assert.deepEqual(extractProviderStreamDelta("openrouter", {
        choices: [{ delta: { reasoning: "Plan", content: null } }],
    }), { text: "", reasoning: "Plan" });
    assert.deepEqual(extractProviderStreamDelta("meta", {
        choices: [{ delta: { content: [{ type: "text", text: "Part " }, { type: "text", text: "two" }] } }],
    }), { text: "Part two", reasoning: "" });
    assert.deepEqual(extractProviderStreamDelta("deepseek", {
        choices: [{ delta: { reasoning_details: [{ text: "Step A" }, { text: " and B" }] } }],
    }), { text: "", reasoning: "Step A and B" });
    assert.deepEqual(extractProviderStreamDelta("meta", { choices: [] }), { text: "", reasoning: "" });
});

test("Anthropic, Gemini and Ollama thinking events are parsed", () => {
    assert.deepEqual(extractProviderStreamDelta("anthropic", {
        type: "content_block_delta", delta: { type: "thinking_delta", thinking: "Consider this." },
    }), { text: "", reasoning: "Consider this." });
    assert.deepEqual(extractProviderStreamDelta("anthropic", {
        type: "content_block_delta", delta: { type: "text_delta", text: "Done" },
    }), { text: "Done", reasoning: "" });
    assert.deepEqual(extractProviderStreamDelta("gemini", {
        candidates: [{ content: { parts: [{ text: "Think", thought: true }, { text: "Answer" }] } }],
    }), { text: "Answer", reasoning: "Think" });
    assert.deepEqual(extractProviderStreamDelta("ollama", {
        message: { content: "Hi", thinking: "Reason" },
    }), { text: "Hi", reasoning: "Reason" });
});
