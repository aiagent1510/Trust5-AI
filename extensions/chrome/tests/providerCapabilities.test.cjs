const test = require("node:test");
const assert = require("node:assert/strict");
const { PROVIDER_CAPABILITIES, getProviderCapabilities, getProvidersByFamily, getKeyRequiredProviders } = require("../src/services/ai/providerCapabilities.cjs");

test("every supported profile provider advertises its implemented adapter protocol", () => {
    for (const provider of ["ollama", "lmstudio", "openai", "openai-compatible", "zai", "openrouter", "groq", "deepseek", "mistral", "xai", "together", "fireworks", "cerebras", "perplexity", "arena", "opencode", "ovhcloud", "huggingface", "anthropic", "gemini"]) {
        const capability = getProviderCapabilities(provider);
        assert.ok(capability, `missing capability record for ${provider}`);
        assert.ok(capability.protocol);
        assert.ok(["none", "optional", "required"].includes(capability.auth));
        assert.equal(typeof capability.streaming, "boolean");
        assert.ok(capability.models);
    }
    assert.equal(Object.keys(PROVIDER_CAPABILITIES).length, 20);
});

test("provider families and auth requirements are derived from capability metadata", () => {
    assert.ok(getProvidersByFamily("openai-compatible").includes("ovhcloud"));
    assert.ok(getProvidersByFamily("openai-compatible").includes("lmstudio"));
    assert.equal(getProvidersByFamily("openai-compatible").includes("anthropic"), false);
    assert.ok(getKeyRequiredProviders().includes("anthropic"));
    assert.equal(getKeyRequiredProviders().includes("ovhcloud"), false);
});

test("capability labels distinguish adapter payload from guaranteed model features", () => {
    assert.match(getProviderCapabilities("ovhcloud").images, /model-dependent/);
    assert.equal(getProviderCapabilities("ollama").auth, "none");
    assert.equal(getProviderCapabilities("ovhcloud").auth, "optional");
    assert.equal(getProviderCapabilities("anthropic").tools, false);
    assert.equal(getProviderCapabilities("not-a-provider"), null);
});
