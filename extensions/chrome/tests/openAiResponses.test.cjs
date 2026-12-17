const test = require("node:test");
const assert = require("node:assert/strict");
const { buildResponsesRequest, extractResponsesText, parseResponsesEvent, collectResponsesToolCall } = require("../src/services/ai/openAiResponses.cjs");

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

test("Responses tool collector rejects missing or duplicate call IDs and oversized arguments", () => {
    const calls = new Map();
    assert.throws(() => collectResponsesToolCall(calls, { function: { name: "lookup", arguments: "{}" } }), /valid call ID/);
    collectResponsesToolCall(calls, { id: "id-1", function: { name: "lookup", arguments: "{}" } });
    assert.throws(() => collectResponsesToolCall(calls, { id: "id-1", function: { name: "lookup", arguments: "{}" } }), /duplicate function call ID/);
    assert.throws(() => collectResponsesToolCall(calls, { id: "id-2", function: { name: "lookup", arguments: "x".repeat(20_001) } }), /20 KB safety limit/);
    assert.equal(calls.size, 1);
});

test("Responses adapter maps approved MCP tools and result history without dropping call IDs", () => {
    const tools = [{ type: "function", function: { name: "mcp_lookup", description: "Lookup", parameters: { type: "object", properties: { q: { type: "string" } } } } }];
    const body = buildResponsesRequest({ model: "m", tools, messages: [
        { role: "assistant", content: null, tool_calls: [{ id: "call1", type: "function", function: { name: "mcp_lookup", arguments: JSON.stringify({ q: "x" }) } }] },
        { role: "tool", tool_call_id: "call1", content: "result" },
    ] });
    assert.deepEqual(body.tools, [{ type: "function", name: "mcp_lookup", description: "Lookup", parameters: tools[0].function.parameters }]);
    assert.equal(body.tool_choice, "auto");
    assert.deepEqual(body.input, [
        { type: "function_call", call_id: "call1", name: "mcp_lookup", arguments: JSON.stringify({ q: "x" }) },
        { type: "function_call_output", call_id: "call1", output: "result" },
    ]);
    assert.throws(() => buildResponsesRequest({ model: "m", messages: [{ role: "tool", content: "missing id" }] }), /matching call ID/);
    assert.deepEqual(parseResponsesEvent({ type: "response.output_item.done", item: { type: "function_call", call_id: "c2", name: "mcp_lookup", arguments: "{}" } }), {
        text: "", toolCall: { id: "c2", type: "function", function: { name: "mcp_lookup", arguments: "{}" } },
    });
});
