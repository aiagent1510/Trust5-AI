const test = require("node:test");
const assert = require("node:assert/strict");
const {
    RESPONSES_WEB_SEARCH_HOSTS,
    isResponsesEndpoint,
    responsesInput,
    buildResponsesRequest,
    extractResponsesStreamDelta,
    extractResponsesCitations,
    formatResponsesSources,
    extractResponsesText,
} = require("../src/services/ai/responsesApiUtils.cjs");

test("web search uses the Responses API only for hosts that support it", () => {
    assert.deepEqual([...RESPONSES_WEB_SEARCH_HOSTS], ["api.meta.ai", "api.x.ai", "api.grok.com", "api.openai.com"]);
    assert.equal(isResponsesEndpoint("meta", "https://api.meta.ai/v1"), true);
    assert.equal(isResponsesEndpoint("xai", "https://api.x.ai/v1"), true);
    assert.equal(isResponsesEndpoint("xai", "https://api.grok.com/v1"), true);
    assert.equal(isResponsesEndpoint("openai", "https://api.openai.com/v1"), true);
    assert.equal(isResponsesEndpoint("openai", "https://api.meta.ai/v1"), false);
    assert.equal(isResponsesEndpoint("openai-compatible", "https://api.meta.ai/v1"), true);
    assert.equal(isResponsesEndpoint("openai-compatible", "https://api.example.com/v1"), false);
    assert.equal(isResponsesEndpoint("ollama", "http://localhost:11434"), false);
    assert.equal(isResponsesEndpoint("openrouter", "https://openrouter.ai/api/v1"), false);
    assert.equal(isResponsesEndpoint("openai", "not a url"), false);
});

test("Responses request includes messages, images, max output tokens and the web_search tool", () => {
    const body = buildResponsesRequest({
        model: "muse-spark-1.3",
        maxTokens: 2048,
        messages: [
            { role: "system", content: "Be brief." },
            { role: "user", content: "What is new today?" },
            { role: "assistant", content: "Checking." },
            { role: "user", content: "Describe this", images: [{ mimeType: "image/png", data: "AAAA" }] },
        ],
    });
    assert.equal(body.model, "muse-spark-1.3");
    assert.equal(body.stream, true);
    assert.equal(body.max_output_tokens, 2048);
    assert.deepEqual(body.tools, [{ type: "web_search" }]);
    assert.equal("temperature" in body, false);
    assert.equal(body.input.length, 4);
    assert.deepEqual(body.input[0], { role: "system", content: "Be brief." });
    assert.deepEqual(body.input[1], { role: "user", content: "What is new today?" });
    assert.deepEqual(body.input[2], { role: "assistant", content: "Checking." });
    assert.deepEqual(body.input[3], {
        role: "user",
        content: [
            { type: "input_image", image_url: "data:image/png;base64,AAAA" },
            { type: "input_text", text: "Describe this" },
        ],
    });
    const withContext = buildResponsesRequest({ model: "grok-4.7", messages: [], searchContextSize: "high" });
    assert.deepEqual(withContext.tools, [{ type: "web_search", search_context_size: "high" }]);
    const withoutSearch = buildResponsesRequest({ model: "grok-4.7", messages: [], webSearch: false });
    assert.equal("tools" in withoutSearch, false);
    assert.deepEqual(responsesInput([{ role: "assistant", content: "Hi", images: [{ mimeType: "image/jpeg", data: "BBBB" }] }])[0].content[1], { type: "output_text", text: "Hi" });
});

test("Responses streaming events split answer text, thinking text and errors", () => {
    assert.deepEqual(extractResponsesStreamDelta({ type: "response.output_text.delta", delta: "Hello" }), { text: "Hello", reasoning: "", error: "" });
    assert.deepEqual(extractResponsesStreamDelta({ type: "response.reasoning_summary_text.delta", delta: "Plan" }), { text: "", reasoning: "Plan", error: "" });
    assert.deepEqual(extractResponsesStreamDelta({ type: "response.reasoning_text.delta", delta: "Step" }), { text: "", reasoning: "Step", error: "" });
    assert.deepEqual(extractResponsesStreamDelta({ type: "response.refusal.delta", delta: "No" }), { text: "No", reasoning: "", error: "" });
    assert.equal(extractResponsesStreamDelta({ type: "response.failed", response: { error: { message: "Bad model" } } }).error, "Bad model");
    assert.equal(extractResponsesStreamDelta({ type: "error", error: { message: "Rate limit" } }).error, "Rate limit");
    assert.deepEqual(extractResponsesStreamDelta({ type: "response.completed" }), { text: "", reasoning: "", error: "" });
    assert.deepEqual(extractResponsesStreamDelta(null), { text: "", reasoning: "", error: "" });
});

test("Responses citations are collected once and appended as sources", () => {
    const response = {
        output: [
            { type: "web_search_call", id: "ws_1", status: "completed" },
            {
                type: "message",
                content: [{
                    type: "output_text",
                    text: "Answer text.",
                    annotations: [
                        { type: "url_citation", url: "https://example.com/a", title: "Example A" },
                        { type: "url_citation", url: "https://example.com/a", title: "Duplicate" },
                        { type: "url_citation", url: "https://example.com/b", title: "" },
                        { type: "file_citation", file_id: "f1" },
                    ],
                }],
            },
        ],
    };
    const citations = extractResponsesCitations(response);
    assert.deepEqual(citations, [
        { title: "Example A", url: "https://example.com/a" },
        { title: "https://example.com/b", url: "https://example.com/b" },
    ]);
    const suffix = formatResponsesSources(citations, "Answer text.");
    assert.match(suffix, /Sources:/);
    assert.match(suffix, /Example A: https:\/\/example\.com\/a/);
    assert.match(suffix, /https:\/\/example\.com\/b: https:\/\/example\.com\/b/);
    assert.equal(formatResponsesSources(citations, "Answer text. https://example.com/a https://example.com/b"), "");
    assert.equal(formatResponsesSources([], "Answer"), "");
    assert.equal(extractResponsesText(response), "Answer text.");
    assert.equal(extractResponsesText({ output: [{ type: "reasoning" }], output_text: "Plain" }), "Plain");
    assert.equal(extractResponsesText(null), "");
});
