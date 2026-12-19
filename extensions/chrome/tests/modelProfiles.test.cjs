const test = require("node:test");
const assert = require("node:assert/strict");
const {
    SUPPORTED_PROVIDERS,
    getModelProfileDefaults,
    getProviderLabel,
    createModelProfile,
    normalizeModelProfile,
    resolveActiveModelProfile,
    applyModelProfile,
    apiKeyNameForProvider,
    PROVIDER_DEFINITIONS,
    isOpenAICompatibleProvider,
    providerRequiresApiKey,
    modelProfileSecretName,
} = require("../src/services/ai/modelProfiles.cjs");

const COMPATIBLE_PROVIDERS = ["openai-compatible", "lm-studio", "ovhcloud", "openrouter", "deepseek", "xai", "mistral", "groq", "zai", "opencode", "together", "fireworks", "cerebras", "perplexity", "arena"];

test("provider registry includes core models and ten discoverable OpenAI-compatible services", () => {
    assert.equal(SUPPORTED_PROVIDERS.length, 19);
    assert.deepEqual(COMPATIBLE_PROVIDERS.filter(isOpenAICompatibleProvider), COMPATIBLE_PROVIDERS);
    assert.equal(getModelProfileDefaults("ollama").baseUrl, "http://localhost:11434");
    assert.equal(getModelProfileDefaults("gemini").model, "gemini-3.8-flash");
    assert.equal(createModelProfile("openai", "p1", "Cloud GPT").model, "gpt-6.2-sol");
    assert.equal(getModelProfileDefaults("anthropic").model, "claude-sonnet-5-5");
    assert.equal(getModelProfileDefaults("openai-compatible").model, "custom-model");
    assert.equal(getModelProfileDefaults("lm-studio").baseUrl, "http://localhost:1234/v1");
    assert.equal(getModelProfileDefaults("lmstudio").provider, "lm-studio");
    assert.equal(getProviderLabel("lmstudio"), getProviderLabel("lm-studio"));
    assert.equal(isOpenAICompatibleProvider("lmstudio"), true);
    assert.equal(normalizeModelProfile({ id: "lm-alias", name: "LM Studio alias", provider: "lmstudio", model: "local-model" }).provider, "lm-studio");
    assert.equal(createModelProfile("lm-studio", "lm1").name, "Local LM Studio");
    assert.equal(getModelProfileDefaults("ovhcloud").baseUrl, "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1");
    assert.equal(getModelProfileDefaults("ovhcloud").model, "qwen3-vl-30b-a3b");
    assert.equal(providerRequiresApiKey("ovhcloud"), false);
    assert.equal(apiKeyNameForProvider("ovhcloud"), "ovhcloud");
    assert.equal(getModelProfileDefaults("zai").baseUrl, "https://api.z.ai/api/paas/v4");
    assert.equal(getModelProfileDefaults("opencode").baseUrl, "https://opencode.ai/zen/v1");
    assert.equal(getModelProfileDefaults("perplexity").baseUrl, "https://api.perplexity.ai");
    assert.equal(getModelProfileDefaults("arena").model, "arena-auto");
});

test("all hosted provider keys have a separate storage key and explicit key requirement", () => {
    for (const provider of COMPATIBLE_PROVIDERS.slice(1).filter((name) => !["lm-studio", "ovhcloud"].includes(name))) {
        const definition = PROVIDER_DEFINITIONS[provider];
        assert.ok(definition.keyName, provider + " should map to a credential key");
        assert.equal(providerRequiresApiKey(provider), true);
        assert.equal(apiKeyNameForProvider(provider), definition.keyName);
    }
    assert.equal(apiKeyNameForProvider("openai-compatible"), "openai_compatible");
    assert.equal(apiKeyNameForProvider("lm-studio"), "openai_compatible");
    assert.equal(providerRequiresApiKey("lm-studio"), false);
    const capabilities = require("../src/services/ai/providerCapabilities.cjs");
    assert.equal(capabilities.getProviderCapabilities("lmstudio").auth, "optional");
    assert.ok(capabilities.getProvidersByFamily("openai-compatible").includes("lm-studio"));
    assert.equal(providerRequiresApiKey("ovhcloud"), false);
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
    });
});

test("profile validation rejects missing names, models, unknown providers and unsafe endpoints", () => {
    assert.throws(() => normalizeModelProfile({ id: "p1", name: "", provider: "ollama", model: "x" }), /name/);
    assert.throws(() => normalizeModelProfile({ id: "p1", name: "Local", provider: "ollama", model: "" }), /model identifier/);
    assert.throws(() => normalizeModelProfile({ id: "p1", name: "Bad", provider: "custom", model: "x" }), /Unsupported Trust5 provider/);
    assert.throws(() => normalizeModelProfile({ id: "p1", name: "Bad", provider: "openai-compatible", model: "x", baseUrl: "javascript:alert(1)" }), /HTTP or HTTPS/);
    assert.throws(() => normalizeModelProfile({ id: "p1", name: "Bad", provider: "zai", model: "glm-5.4", baseUrl: "https://user:pass@example.com/v1" }), /credentials/);
});

test("remote Ollama profile keeps the other PC endpoint for chat routing", () => {
    const profile = normalizeModelProfile({
        id: "desktop-ollama",
        name: "Desktop Ollama",
        provider: "ollama",
        model: "gemma4:e4b-it-qat",
        baseUrl: "http://192.168.1.50:11434/",
    });
    assert.equal(profile.baseUrl, "http://192.168.1.50:11434");
    const settings = applyModelProfile({ provider: "ollama", model: "old-model", ollamaBaseUrl: "http://localhost:11434" }, profile);
    assert.equal(settings.ollamaBaseUrl, "http://192.168.1.50:11434");
    assert.equal(settings.model, "gemma4:e4b-it-qat");
    assert.equal(settings.activeModelProfileName, "Desktop Ollama");
});

test("active profile resolution selects the requested ID and ignores missing or invalid records", () => {
    const profiles = [createModelProfile("ollama", "local", "Local"), { id: "broken", name: "Broken", provider: "unknown", model: "x" }];
    assert.equal(resolveActiveModelProfile(profiles, "local").name, "Local");
    assert.equal(resolveActiveModelProfile(profiles, "broken"), null);
    assert.equal(resolveActiveModelProfile(profiles, "missing"), null);
    assert.equal(resolveActiveModelProfile(profiles, ""), null);
});

test("selected provider profiles route their model and endpoint into generic chat settings", () => {
    for (const provider of ["ollama", "openai", "openai-compatible", "lm-studio", "ovhcloud", "openrouter", "deepseek", "xai", "mistral", "groq", "zai", "opencode", "together", "fireworks", "cerebras", "perplexity", "arena", "anthropic", "gemini"]) {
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


test("LM Studio profiles retain a remote server URL and route through OpenAI-compatible chat settings", () => {
    const profile = normalizeModelProfile({ id: "lm-remote", name: "Desktop LM Studio", provider: "lm-studio", model: "loaded-model-id", baseUrl: "http://192.168.1.70:1234/v1/" });
    assert.equal(profile.baseUrl, "http://192.168.1.70:1234/v1");
    const settings = applyModelProfile({}, profile);
    assert.equal(settings.provider, "lm-studio");
    assert.equal(settings.openaiBaseUrl, "http://192.168.1.70:1234/v1");
    assert.equal(settings.openaiModel, "loaded-model-id");
});

test("profile secret names are canonical, provider-scoped and reject unsafe IDs", () => {
    assert.equal(modelProfileSecretName("lmstudio", "profile-1"), "profile_lm-studio_profile-1");
    assert.equal(modelProfileSecretName("openai-compatible", "work_profile"), "profile_openai-compatible_work_profile");
    assert.equal(modelProfileSecretName("unknown-provider", "profile-1"), "");
    assert.equal(modelProfileSecretName("openai", "../secrets"), "");
});
