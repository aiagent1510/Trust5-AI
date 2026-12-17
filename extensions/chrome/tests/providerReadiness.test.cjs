const test = require("node:test");
const assert = require("node:assert/strict");
const { hasProviderCredential } = require("../src/services/ai/providerReadiness.cjs");

test("send gating recognizes credentials encrypted inside the selected model profile", () => {
    assert.equal(hasProviderCredential({ provider: "openrouter", activeModelProfile: { provider: "openrouter", apiKey: "or-key" } }), true);
    assert.equal(hasProviderCredential({ provider: "openrouter", activeModelProfile: { provider: "openrouter", apiKey: "" } }), false);
});

test("keyless local and optional-key OpenAI-compatible profiles can send", () => {
    for (const provider of ["ollama", "lmstudio", "openai-compatible", "ovhcloud"]) {
        assert.equal(hasProviderCredential({ provider, activeModelProfile: { provider, apiKey: "" } }), true, provider);
    }
});

test("legacy provider-key storage remains supported for required cloud providers", () => {
    assert.equal(hasProviderCredential({ provider: "openai" }, "saved-key"), true);
    assert.equal(hasProviderCredential({ provider: "openai" }, ""), false);
});
