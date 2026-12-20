const PROVIDER_DEFINITIONS = Object.freeze({
    ollama: { label: "Ollama · local", model: "gemma4:e4b", baseUrl: "http://localhost:11434", keyName: "", requiresKey: false, protocol: "ollama" },
    openai: { label: "OpenAI", model: "gpt-6.2-sol", baseUrl: "https://api.openai.com/v1", keyName: "openai", requiresKey: true, protocol: "openai" },
    anthropic: { label: "Anthropic", model: "claude-sonnet-5-5", baseUrl: "", keyName: "anthropic", requiresKey: true, protocol: "anthropic" },
    gemini: { label: "Google Gemini", model: "gemini-3.8-flash", baseUrl: "", keyName: "gemini", requiresKey: true, protocol: "gemini" },
    "openai-compatible": { label: "Custom OpenAI-compatible", model: "custom-model", baseUrl: "http://localhost:1234/v1", keyName: "openai_compatible", requiresKey: false, protocol: "openai-compatible" },
    "lm-studio": { label: "LM Studio (local / network)", model: "local-model", baseUrl: "http://localhost:1234/v1", keyName: "", requiresKey: false, protocol: "openai-compatible" },
    ovhcloud: { label: "OVHcloud AI Endpoints · Kepler", model: "qwen3-vl-30b-a3b", baseUrl: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1", keyName: "ovhcloud", requiresKey: false, protocol: "openai-compatible" },
    openrouter: { label: "OpenRouter", model: "openrouter/auto", baseUrl: "https://openrouter.ai/api/v1", keyName: "openrouter", requiresKey: true, protocol: "openai-compatible" },
    deepseek: { label: "DeepSeek", model: "deepseek-chat", baseUrl: "https://api.deepseek.com/v1", keyName: "deepseek", requiresKey: true, protocol: "openai-compatible" },
    xai: { label: "xAI · Grok", model: "grok-4", baseUrl: "https://api.x.ai/v1", keyName: "xai", requiresKey: true, protocol: "openai-compatible" },
    meta: { label: "Meta · Muse", model: "muse-spark-1.3", baseUrl: "https://api.meta.ai/v1", keyName: "meta", requiresKey: true, protocol: "openai-compatible" },
    mistral: { label: "Mistral", model: "mistral-large-latest", baseUrl: "https://api.mistral.ai/v1", keyName: "mistral", requiresKey: true, protocol: "openai-compatible" },
    groq: { label: "Groq", model: "llama-3.3-70b-versatile", baseUrl: "https://api.groq.com/openai/v1", keyName: "groq", requiresKey: true, protocol: "openai-compatible" },
    zai: { label: "Z.ai · GLM", model: "glm-5.4", baseUrl: "https://api.z.ai/api/paas/v4", keyName: "zai", requiresKey: true, protocol: "openai-compatible" },
    opencode: { label: "OpenCode Zen", model: "deepseek-v4.1-flash", baseUrl: "https://opencode.ai/zen/v1", keyName: "opencode", requiresKey: true, protocol: "openai-compatible" },
    together: { label: "Together AI", model: "meta-llama/Llama-3.3-70B-Instruct-Turbo", baseUrl: "https://api.together.xyz/v1", keyName: "together", requiresKey: true, protocol: "openai-compatible" },
    fireworks: { label: "Fireworks AI", model: "accounts/fireworks/models/llama-v3p3-70b-instruct", baseUrl: "https://api.fireworks.ai/inference/v1", keyName: "fireworks", requiresKey: true, protocol: "openai-compatible" },
    cerebras: { label: "Cerebras", model: "llama-3.3-70b", baseUrl: "https://api.cerebras.ai/v1", keyName: "cerebras", requiresKey: true, protocol: "openai-compatible" },
});

const PROVIDER_DEFAULTS = Object.freeze(Object.fromEntries(
    Object.entries(PROVIDER_DEFINITIONS).map(([provider, definition]) => [provider, {
        model: definition.model,
        baseUrl: definition.baseUrl,
    }])
));
const SUPPORTED_PROVIDERS = Object.freeze(Object.keys(PROVIDER_DEFINITIONS));
const OPENAI_COMPATIBLE_PROVIDERS = Object.freeze(SUPPORTED_PROVIDERS.filter((provider) =>
    PROVIDER_DEFINITIONS[provider].protocol === "openai-compatible"
));

// Provider IDs have existed in more than one spelling across Trust5 builds.
// Canonicalize them at the registry boundary so old profiles and autodiscovery
// results cannot crash labels, settings, or routing.
function normalizeProviderId(provider) {
    const id = String(provider || "").trim().toLowerCase();
    if (id === "lmstudio" || id === "lm_studio" || id === "lm studio") return "lm-studio";
    return id;
}

function getProviderDefinition(provider) {
    const canonical = normalizeProviderId(provider);
    const definition = PROVIDER_DEFINITIONS[canonical];
    if (!definition) throw new Error("Unsupported Trust5 provider: " + provider);
    return definition;
}
function getProviderLabel(provider) {
    return getProviderDefinition(provider).label;
}
function isOpenAICompatibleProvider(provider) {
    return OPENAI_COMPATIBLE_PROVIDERS.includes(provider);
}
function providerRequiresApiKey(provider) {
    return getProviderDefinition(provider).requiresKey;
}
function getModelProfileDefaults(provider) {
    const canonical = normalizeProviderId(provider);
    const selected = getProviderDefinition(canonical);
    return { provider: canonical, model: selected.model, baseUrl: selected.baseUrl };
}
function createModelProfile(provider = "ollama", id = "profile-" + Date.now().toString(36), name) {
    const defaults = getModelProfileDefaults(provider);
    return {
        id: String(id),
        name: String(name || (provider === "ollama" ? "Local model" : provider === "lm-studio" ? "Local LM Studio" : "profile model")),
        ...defaults,
    };
}
function normalizeModelProfile(profile) {
    if (!profile || typeof profile !== "object") throw new Error("Model profile must be an object.");
    const id = String(profile.id || "").trim();
    const name = String(profile.name || "").trim();
    const provider = normalizeProviderId(profile.provider);
    if (!id) throw new Error("Every model profile needs an ID.");
    if (!name) throw new Error("Enter a name for this model profile.");
    const definition = getProviderDefinition(provider);
    const model = String(profile.model || "").trim();
    if (!model) throw new Error("Enter a model identifier for " + name + ".");
    const baseUrl = String(profile.baseUrl || definition.baseUrl).trim().replace(/\/+$/, "");
    if (provider === "ollama" || provider === "openai" || isOpenAICompatibleProvider(provider)) {
        let parsed;
        try { parsed = new URL(baseUrl); } catch (_) { throw new Error("Enter a valid HTTP(S) base URL for " + name + "."); }
        if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
            throw new Error("The model endpoint must use HTTP or HTTPS and must not contain credentials.");
        }
    }
    // Deliberately return only non-secret configuration. Provider API keys live in the separate API-key storage category.
    return { id, name, provider, model, baseUrl };
}
function resolveActiveModelProfile(profiles, activeId) {
    if (!Array.isArray(profiles) || !activeId) return null;
    const candidate = profiles.find((profile) => profile && String(profile.id) === String(activeId));
    if (!candidate) return null;
    try { return normalizeModelProfile(candidate); } catch (_) { return null; }
}
function applyModelProfile(settings, profile) {
    if (!profile) return { ...settings };
    const selected = normalizeModelProfile(profile);
    const next = {
        ...settings,
        provider: selected.provider,
        model: selected.model,
        activeModelProfileId: selected.id,
        activeModelProfileName: selected.name,
        activeModelName: selected.model,
    };
    if (selected.provider === "ollama") next.ollamaBaseUrl = selected.baseUrl;
    if (selected.provider === "openai" || isOpenAICompatibleProvider(selected.provider)) {
        next.openaiModel = selected.model;
        next.openaiBaseUrl = selected.baseUrl;
    }
    if (selected.provider === "anthropic") next.anthropicModel = selected.model;
    if (selected.provider === "gemini") next.geminiModel = selected.model;
    return next;
}
function apiKeyNameForProvider(provider) {
    return getProviderDefinition(provider).keyName;
}

// Meta Model API profiles are saved as Custom OpenAI-compatible profiles so the
// settings page can still edit them. Route their key to the separate Meta slot.
function isMetaModelApi(baseUrl) {
    try {
        return new URL(String(baseUrl || "")).hostname.toLowerCase() === "api.meta.ai";
    } catch (_) {
        return false;
    }
}

function apiKeyNameForBaseUrl(provider, baseUrl) {
    const id = normalizeProviderId(provider);
    if (isMetaModelApi(baseUrl) && (id === "openai-compatible" || id === "meta")) return "meta";
    return apiKeyNameForProvider(provider);
}

module.exports = {
    PROVIDER_DEFINITIONS,
    PROVIDER_DEFAULTS,
    SUPPORTED_PROVIDERS,
    OPENAI_COMPATIBLE_PROVIDERS,
    getProviderDefinition,
    getProviderLabel,
    isOpenAICompatibleProvider,
    providerRequiresApiKey,
    getModelProfileDefaults,
    createModelProfile,
    normalizeModelProfile,
    resolveActiveModelProfile,
    applyModelProfile,
    apiKeyNameForProvider,
    isMetaModelApi,
    apiKeyNameForBaseUrl,
};
