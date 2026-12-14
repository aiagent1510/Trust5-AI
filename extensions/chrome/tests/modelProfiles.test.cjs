const test = require("node:test");
const assert = require("node:assert/strict");
const {
    SUPPORTED_PROVIDERS,
    getModelProfileDefaults,
    createModelProfile,
    normalizeModelProfile,
    resolveActiveModelProfile,
    applyModelProfile,
    apiKeyNameForProvider,
} = require("../src/services/ai/modelProfiles.cjs");

test("model profiles expose the supported providers and sensible defaults", () => {
    assert.deepEqual(SUPPORTED_PROVIDERS, ["ollama", "openai", "anthropic", "gemini", "openai-compatible"]);
    assert.equal(getModelProfileDefaults("ollama").baseUrl, "http://localhost:11434");
    assert.equal(getModelProfileDefaults("gemini").model, "gemini-3.8-flash");
    assert.equal(createModelProfile("openai", "p1", "Cloud GPT").model, "gpt-6.2-sol");
    assert.equal(getModelProfileDefaults("anthropic").model, "claude-sonnet-5-5");
    assert.equal(getModelProfileDefaults("openai-compatible").model, "custom-model");
});

test("normalization preserves editable fields but strips unknown secrets and metadata", () => {
    const profile = normalizeModelProfile({
        id: "p1",
        name: "Private local",
        provider: "ollama",
        model: "qwen2.5:7b",
        baseUrl: "http://localhost:11434/",
        apiKey: "must-not-be-saved",
        secret: "must-not-be-saved",
    });
    assert.deepEqual(profile, {
        id: "p1",
        name: "Private local",
        provider: "ollama",
        model: "qwen2.5:7b",
        baseUrl: "http://localhost:11434",
    });
});

test("profile validation rejects missing names, models, unknown providers and unsafe endpoints", () => {
    assert.throws(() => normalizeModelProfile({ id: "p1", name: "", provider: "ollama", model: "x" }), /name/);
    assert.throws(() => normalizeModelProfile({ id: "p1", name: "Local", provider: "ollama", model: "" }), /model identifier/);
    assert.throws(() => normalizeModelProfile({ id: "p1", name: "Bad", provider: "custom", model: "x" }), /supported provider/);
    assert.throws(() => normalizeModelProfile({ id: "p1", name: "Bad", provider: "openai-compatible", model: "x", baseUrl: "javascript:alert(1)" }), /HTTP or HTTPS/);
    assert.throws(() => normalizeModelProfile({ id: "p1", name: "Bad", provider: "openai-compatible", model: "x", baseUrl: "https://user:pass@example.com/v1" }), /credentials/);
});

test("active profile resolution selects the requested ID and ignores missing or invalid records", () => {
    const profiles = [
        createModelProfile("ollama", "local", "Local"),
        { id: "broken", name: "Broken", provider: "unknown", model: "x" },
    ];
    assert.equal(resolveActiveModelProfile(profiles, "local").name, "Local");
    assert.equal(resolveActiveModelProfile(profiles, "broken"), null);
    assert.equal(resolveActiveModelProfile(profiles, "missing"), null);
    assert.equal(resolveActiveModelProfile(profiles, ""), null);
});

test("applying a selected profile routes the exact provider, model and endpoint into runtime settings", () => {
    const cases = [
        ["ollama", "llama3.2", "http://localhost:11434", "model", "ollamaBaseUrl"],
        ["openai", "gpt-4.1-mini", "https://api.openai.com/v1", "openaiModel", "openaiBaseUrl"],
        ["openai-compatible", "qwen-local", "http://localhost:1234/v1", "openaiModel", "openaiBaseUrl"],
        ["anthropic", "claude-sonnet", "", "anthropicModel", null],
        ["gemini", "gemini-pro", "", "geminiModel", null],
    ];
    for (const [provider, model, baseUrl, modelKey, urlKey] of cases) {
        const profile = normalizeModelProfile({ id: provider, name: provider, provider, model, baseUrl });
        const result = applyModelProfile({ provider: "ollama", model: "old-model" }, profile);
        assert.equal(result.provider, provider);
        assert.equal(result.model, model);
        assert.equal(result[modelKey], model);
        if (urlKey) assert.equal(result[urlKey], baseUrl);
        assert.equal(result.activeModelProfileId, provider);
        assert.equal(result.activeModelName, model);
    }
});

test("provider API keys are resolved by provider and never stored in a profile", () => {
    assert.equal(apiKeyNameForProvider("openai-compatible"), "openai_compatible");
    assert.equal(apiKeyNameForProvider("anthropic"), "anthropic");
    assert.equal(apiKeyNameForProvider("ollama"), "");
});
