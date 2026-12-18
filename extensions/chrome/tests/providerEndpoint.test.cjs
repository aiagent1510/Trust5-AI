const test = require("node:test");
const assert = require("node:assert/strict");
const { resolveProviderEndpoint } = require("../src/services/ai/providerEndpoint.cjs");

test("provider endpoint resolves the active profile endpoint before legacy settings", () => {
    assert.equal(resolveProviderEndpoint({ provider: "openai", openaiBaseUrl: "https://api.openai.com/v1", activeModelProfile: { provider: "opencode", baseUrl: "https://opencode.ai/zen/v1" } }), "https://opencode.ai/zen/v1");
});
test("provider endpoint covers fixed, compatible and local adapters", () => {
    assert.equal(resolveProviderEndpoint({ provider: "anthropic" }), "https://api.anthropic.com");
    assert.equal(resolveProviderEndpoint({ provider: "gemini" }), "https://generativelanguage.googleapis.com");
    assert.equal(resolveProviderEndpoint({ provider: "ollama", ollamaBaseUrl: "http://127.0.0.1:11434" }), "http://127.0.0.1:11434");
    assert.equal(resolveProviderEndpoint({ provider: "opencode", compatibleEndpoints: { opencode: { baseUrl: "https://opencode.ai/zen/v1" } } }), "https://opencode.ai/zen/v1");
});
