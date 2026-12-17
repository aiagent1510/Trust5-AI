const test = require("node:test");
const assert = require("node:assert/strict");
const { PROVIDER_CAPABILITIES, getProviderCapabilities } = require("../src/services/ai/providerCapabilities.cjs");

test("every supported profile provider advertises its implemented adapter protocol", () => {
    for (const provider of ["ollama", "lmstudio", "openai", "openai-compatible", "zai", "openrouter", "groq", "deepseek", "mistral", "xai", "together", "fireworks", "cerebras", "perplexity", "arena", "opencode", "ovhcloud", "anthropic", "gemini"]) {
        const capability = getProviderCapabilities(provider);
        assert.ok(capability, `missing capability record for ${provider}`);
        assert.ok(capability.protocol);
        assert.ok(["none", "optional", "required"].includes(capability.auth));
        assert.equal(typeof capability.streaming, "boolean");
        assert.ok(capability.models);
    }
    assert.equal(Object.keys(PROVIDER_CAPABILITIES).length, 19);
});

test("capability labels distinguish adapter payload from guaranteed model features", () => {
    assert.match(getProviderCapabilities("ovhcloud").images, /model-dependent/);
    assert.equal(getProviderCapabilities("ollama").auth, "none");
    assert.equal(getProviderCapabilities("ovhcloud").auth, "optional");
    assert.equal(getProviderCapabilities("anthropic").tools, false);
    assert.equal(getProviderCapabilities("not-a-provider"), null);
});
