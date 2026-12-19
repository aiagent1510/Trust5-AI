"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
    buildResponsesRequest,
    extractResponsesText,
    extractResponsesToolCalls,
    parseResponsesEvent,
    collectResponsesToolCall,
} = require("../src/services/ai/openAiResponses.cjs");

test("builds a private Responses request with system instructions, text and images", () => {
    const body = buildResponsesRequest({
        model: "gpt-4.1",
        messages: [
            { role: "system", content: "Be concise." },
            { role: "user", content: "Describe this.", images: [{ mimeType: "image/png", data: "YWJj" }] },
        ],
        maxTokens: 200,
        temperature: 0.2,
    });
    assert.equal(body.model, "gpt-4.1");
    assert.equal(body.instructions, "Be concise.");
    assert.equal(body.store, false);
    assert.equal(body.max_output_tokens, 200);
    assert.equal(body.temperature, 0.2);
    assert.equal(body.input[0].content[0].text, "Describe this.");
    assert.equal(body.input[0].content[1].type, "input_image");
});

test("omits unsupported temperature for reasoning-model families", () => {
    const body = buildResponsesRequest({
        model: "gpt-6.2-sol",
        messages: [{ role: "user", content: "hello" }],
        maxTokens: 100,
        temperature: 0.1,
    });
    assert.equal(Object.hasOwn(body, "temperature"), false);
});

test("preserves function-call history and tool results", () => {
    const body = buildResponsesRequest({
        model: "gpt-4.1",
        messages: [
            { role: "assistant", tool_calls: [{ id: "call_1", type: "function", function: { name: "read_page", arguments: "{\"url\":\"https://example.com\"}" } }] },
            { role: "tool", tool_call_id: "call_1", content: "Page title: Example" },
        ],
        maxTokens: 100,
    });
    assert.equal(body.input[0].type, "function_call");
    assert.equal(body.input[1].type, "function_call_output");
    assert.equal(body.input[1].call_id, "call_1");
});

test("extracts text and validated function calls from Responses output", () => {
    const response = {
        output_text: "Done.",
        output: [{ type: "function_call", call_id: "call_2", name: "read_page", arguments: "{\"url\":\"https://example.com\"}" }],
    };
    assert.equal(extractResponsesText(response), "Done.");
    assert.deepEqual(extractResponsesToolCalls(response), [{
        id: "call_2", name: "read_page", arguments: { url: "https://example.com" },
    }]);
});

test("rejects duplicate, oversized and malformed function calls", () => {
    const calls = new Map();
    const call = { id: "same", type: "function", function: { name: "read_page", arguments: "{}" } };
    collectResponsesToolCall(calls, call);
    assert.throws(() => collectResponsesToolCall(calls, call), /duplicate/i);
    assert.throws(() => extractResponsesToolCalls({ output: [
        { type: "function_call", call_id: "bad", name: "read_page", arguments: "not-json" },
    ] }), /invalid JSON/i);
    assert.throws(() => extractResponsesToolCalls({ output: [
        { type: "function_call", call_id: "bad", name: "read_page", arguments: "x".repeat(20001) },
    ] }), /20 KB/i);
});

test("parses Responses stream text, tool calls and failures", () => {
    assert.deepEqual(parseResponsesEvent({ type: "response.output_text.delta", delta: "Hello" }), { text: "Hello" });
    assert.equal(parseResponsesEvent({ type: "response.completed" }).completed, true);
    assert.equal(parseResponsesEvent({ type: "response.output_item.done", item: {
        type: "function_call", call_id: "call_3", name: "read_page", arguments: "{}",
    } }).toolCall.id, "call_3");
    assert.throws(() => parseResponsesEvent({ type: "response.failed", response: { error: { message: "failed" } } }), /failed/);
});
