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
    PROVIDER_DEFINITIONS,
    isOpenAICompatibleProvider,
    providerRequiresApiKey,
} = require("../src/services/ai/modelProfiles.cjs");

const COMPATIBLE_PROVIDERS = ["openai-compatible", "openrouter", "deepseek", "xai", "mistral", "groq", "zai", "opencode", "together", "fireworks", "cerebras", "colab-muse"];

test("provider registry includes core models and ten discoverable hosted OpenAI-compatible services", () => {
    assert.equal(SUPPORTED_PROVIDERS.length, 18);
    assert.deepEqual(COMPATIBLE_PROVIDERS.filter(isOpenAICompatibleProvider), COMPATIBLE_PROVIDERS);
    assert.equal(getModelProfileDefaults("ollama").baseUrl, "http://localhost:11434");
    assert.equal(getModelProfileDefaults("gemini").model, "gemini-3.8-flash");
    assert.equal(createModelProfile("openai", "p1", "Cloud GPT").model, "gpt-6.2-sol");
    assert.equal(getModelProfileDefaults("anthropic").model, "claude-sonnet-5-5");
    assert.equal(getModelProfileDefaults("openai-compatible").model, "custom-model");
    assert.equal(getModelProfileDefaults("zai").baseUrl, "https://api.z.ai/api/paas/v4");
    assert.equal(getModelProfileDefaults("opencode").baseUrl, "https://opencode.ai/zen/v1");
});

test("all hosted provider keys have a separate storage key and explicit key requirement", () => {
    for (const provider of COMPATIBLE_PROVIDERS.slice(1)) {
        const definition = PROVIDER_DEFINITIONS[provider];
        assert.ok(definition.keyName, provider + " should map to a credential key");
        assert.equal(providerRequiresApiKey(provider), true);
        assert.equal(apiKeyNameForProvider(provider), definition.keyName);
    }
    assert.equal(apiKeyNameForProvider("openai-compatible"), "openai_compatible");
    assert.equal(apiKeyNameForProvider("anthropic"), "anthropic");
    assert.equal(apiKeyNameForProvider("ollama"), "");
});

test("normalization preserves editable fields but strips unknown secrets and metadata", () => {
    const profile = normalizeModelProfile({
        id: "p1", name: "Private local", provider: "ollama", model: "qwen2.5:7b",
        baseUrl: "http://localhost:11434/", apiKey: "must-not-be-saved", secret: "must-not-be-saved",
    });
    assert.deepEqual(profile, {
        id: "p1", name: "Private local", provider: "ollama", model: "qwen2.5:7b", baseUrl: "http://localhost:11434",
        keyName: "", providerLabel: "Ollama · local", requiresKey: false, apiMode: "chat-completions",
        enabled: true, priority: 100,
    });
});

test("profile validation rejects missing names, models, unknown providers and unsafe endpoints", () => {
    assert.throws(() => normalizeModelProfile({ id: "p1", name: "", provider: "ollama", model: "x" }), /name/);
    assert.throws(() => normalizeModelProfile({ id: "p1", name: "Local", provider: "ollama", model: "" }), /model identifier/);
    assert.throws(() => normalizeModelProfile({ id: "p1", name: "Bad", provider: "custom", model: "x" }), /Unsupported Trust5 provider/);
    assert.throws(() => normalizeModelProfile({ id: "p1", name: "Bad", provider: "openai-compatible", model: "x", baseUrl: "javascript:alert(1)" }), /HTTP or HTTPS/);
    assert.throws(() => normalizeModelProfile({ id: "p1", name: "Bad", provider: "zai", model: "glm-5.4", baseUrl: "https://user:pass@example.com/v1" }), /credentials/);
});

test("active profile resolution selects the requested ID and ignores missing or invalid records", () => {
    const profiles = [createModelProfile("ollama", "local", "Local"), { id: "broken", name: "Broken", provider: "unknown", model: "x" }];
    assert.equal(resolveActiveModelProfile(profiles, "local").name, "Local");
    assert.equal(resolveActiveModelProfile(profiles, "broken"), null);
    assert.equal(resolveActiveModelProfile(profiles, "missing"), null);
    assert.equal(resolveActiveModelProfile(profiles, ""), null);
});

test("selected provider profiles route their model and endpoint into generic chat settings", () => {
    for (const provider of ["ollama", "openai", "openai-compatible", "openrouter", "deepseek", "xai", "mistral", "groq", "zai", "opencode", "together", "fireworks", "cerebras", "anthropic", "gemini"]) {
        const defaults = getModelProfileDefaults(provider);
        const profile = normalizeModelProfile({ id: provider, name: provider, provider, model: defaults.model, baseUrl: defaults.baseUrl });
        const result = applyModelProfile({ provider: "ollama", model: "old-model" }, profile);
        assert.equal(result.provider, provider);
        assert.equal(result.model, defaults.model);
        assert.equal(result.activeModelProfileId, provider);
        assert.equal(result.activeModelName, defaults.model);
        if (provider === "ollama") assert.equal(result.ollamaBaseUrl, defaults.baseUrl);
        else if (isOpenAICompatibleProvider(provider) || provider === "openai") {
            assert.equal(result.openaiModel, defaults.model);
            assert.equal(result.openaiBaseUrl, defaults.baseUrl);
        } else if (provider === "anthropic") assert.equal(result.anthropicModel, defaults.model);
        else if (provider === "gemini") assert.equal(result.geminiModel, defaults.model);
    }
});

test("custom OpenAI-compatible profiles keep non-secret provider identity and a separate vault key name", () => {
    const profile = normalizeModelProfile({
        id: "custom-1", name: "Cloud provider", provider: "openai-compatible",
        model: "fast-model", baseUrl: "https://api.provider.example/v1",
        keyName: "provider_123", providerLabel: "Provider 123", requiresKey: true,
        apiKey: "must-not-be-saved"
    });
    assert.equal(profile.keyName, "provider_123");
    assert.equal(profile.providerLabel, "Provider 123");
    assert.equal(profile.requiresKey, true);
    assert.equal(Object.hasOwn(profile, "apiKey"), false);
    const applied = applyModelProfile({}, profile);
    assert.equal(applied.apiKeyName, "provider_123");
    assert.equal(applied.apiKeyRequired, true);
    assert.equal(applied.activeModelProfileLabel, "Provider 123");
    assert.throws(() => normalizeModelProfile({ ...profile, keyName: "../secrets" }), /unsupported characters/);
});
