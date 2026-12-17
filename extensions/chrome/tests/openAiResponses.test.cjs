const test = require("node:test");
const assert = require("node:assert/strict");
const { buildResponsesRequest, extractResponsesText, parseResponsesEvent } = require("../src/services/ai/openAiResponses.cjs");

test("Responses request maps instructions, user/assistant messages and images", () => {
    const body = buildResponsesRequest({
        model: "gpt-test", maxTokens: 300, temperature: 0.2, stream: true,
        messages: [
            { role: "system", content: "System" },
            { role: "user", content: "What is this?", images: [{ mimeType: "image/jpeg", data: "YWJj" }] },
            { role: "assistant", content: "Prior answer" },
        ],
    });
    assert.equal(body.model, "gpt-test");
    assert.equal(body.instructions, "System");
    assert.equal(body.max_output_tokens, 300);
    assert.equal(body.stream, true);
    assert.deepEqual(body.input[0], { role: "user", content: [
        { type: "input_text", text: "What is this?" },
        { type: "input_image", image_url: "data:image/jpeg;base64,YWJj" },
    ] });
    assert.deepEqual(body.input[1], { role: "assistant", content: "Prior answer" });
});

test("Responses extraction supports output_text and output content shapes", () => {
    assert.equal(extractResponsesText({ output_text: "direct" }), "direct");
    assert.equal(extractResponsesText({ output: [{ content: [{ type: "output_text", text: "answer" }] }] }), "answer");
    assert.deepEqual(parseResponsesEvent({ type: "response.output_text.delta", delta: "hi" }), { text: "hi" });
    assert.throws(() => parseResponsesEvent({ type: "response.failed", response: { error: { message: "nope" } } }), /nope/);
});

test("Responses adapter rejects unsupported tool-result history rather than dropping it", () => {
    assert.throws(() => buildResponsesRequest({ model: "m", messages: [{ role: "tool", content: "result" }] }), /tool-call history is not supported/);
    assert.throws(() => buildResponsesRequest({ model: "m", messages: [{ role: "assistant", content: null, tool_calls: [{ id: "call1" }] }] }), /tool-call history is not supported/);
});
