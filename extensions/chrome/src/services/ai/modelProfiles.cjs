const colabProvider = require("./colabProvider.cjs");

const PROVIDER_DEFINITIONS = Object.freeze({
    ollama: { label: "Ollama · local", model: "gemma4:e4b", baseUrl: "http://localhost:11434", keyName: "", requiresKey: false, protocol: "ollama" },
    openai: { label: "OpenAI", model: "gpt-6.2-sol", baseUrl: "https://api.openai.com/v1", keyName: "openai", requiresKey: true, protocol: "openai", apiMode: "responses" },
    anthropic: { label: "Anthropic", model: "claude-sonnet-5-5", baseUrl: "", keyName: "anthropic", requiresKey: true, protocol: "anthropic" },
    gemini: { label: "Google Gemini", model: "gemini-3.8-flash", baseUrl: "", keyName: "gemini", requiresKey: true, protocol: "gemini" },
    "openai-compatible": { label: "Custom OpenAI-compatible", model: "custom-model", baseUrl: "http://localhost:1234/v1", keyName: "openai_compatible", requiresKey: false, protocol: "openai-compatible", apiMode: "chat-completions" },
    "lm-studio": { label: "LM Studio (local / network)", model: "local-model", baseUrl: "http://localhost:1234/v1", keyName: "", requiresKey: false, protocol: "openai-compatible", apiMode: "chat-completions" },
    ovhcloud: { label: "OVHcloud AI Endpoints · Kepler", model: "gpt-oss-20b", baseUrl: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1", keyName: "ovhcloud", requiresKey: false, protocol: "openai-compatible", apiMode: "chat-completions" },
    openrouter: { label: "OpenRouter", model: "openrouter/auto", baseUrl: "https://openrouter.ai/api/v1", keyName: "openrouter", requiresKey: true, protocol: "openai-compatible" },
    deepseek: { label: "DeepSeek", model: "deepseek-chat", baseUrl: "https://api.deepseek.com/v1", keyName: "deepseek", requiresKey: true, protocol: "openai-compatible" },
    xai: { label: "xAI · Grok", model: "grok-4", baseUrl: "https://api.x.ai/v1", keyName: "xai", requiresKey: true, protocol: "openai-compatible" },
    mistral: { label: "Mistral", model: "mistral-large-latest", baseUrl: "https://api.mistral.ai/v1", keyName: "mistral", requiresKey: true, protocol: "openai-compatible" },
    groq: { label: "Groq", model: "llama-3.3-70b-versatile", baseUrl: "https://api.groq.com/openai/v1", keyName: "groq", requiresKey: true, protocol: "openai-compatible" },
    zai: { label: "Z.ai · GLM", model: "glm-5.4", baseUrl: "https://api.z.ai/api/paas/v4", keyName: "zai", requiresKey: true, protocol: "openai-compatible" },
    opencode: { label: "OpenCode Zen", model: "deepseek-v4.1-flash", baseUrl: "https://opencode.ai/zen/v1", keyName: "opencode", requiresKey: true, protocol: "openai-compatible" },
    together: { label: "Together AI", model: "meta-llama/Llama-3.3-70B-Instruct-Turbo", baseUrl: "https://api.together.xyz/v1", keyName: "together", requiresKey: true, protocol: "openai-compatible" },
    fireworks: { label: "Fireworks AI", model: "accounts/fireworks/models/llama-v3p3-70b-instruct", baseUrl: "https://api.fireworks.ai/inference/v1", keyName: "fireworks", requiresKey: true, protocol: "openai-compatible" },
    cerebras: { label: "Cerebras", model: "llama-3.3-70b", baseUrl: "https://api.cerebras.ai/v1", keyName: "cerebras", requiresKey: true, protocol: "openai-compatible" },
    "colab-muse": { label: "Google Colab · Muse", model: "Muse-Glimmer-1.5-30B-Uncensored-Q4_K_M.gguf", baseUrl: "", keyName: "colab_muse", requiresKey: true, protocol: "openai-compatible", apiMode: "chat-completions" },
});

const PROVIDER_DEFAULTS = Object.freeze(Object.fromEntries(
    Object.entries(PROVIDER_DEFINITIONS).map(([provider, definition]) => [provider, {
        model: definition.model,
        baseUrl: definition.baseUrl,
        apiMode: definition.apiMode || "chat-completions",
    }])
));
const SUPPORTED_PROVIDERS = Object.freeze(Object.keys(PROVIDER_DEFINITIONS));
const OPENAI_COMPATIBLE_PROVIDERS = Object.freeze(SUPPORTED_PROVIDERS.filter((provider) =>
    PROVIDER_DEFINITIONS[provider].protocol === "openai-compatible"
));

function getProviderDefinition(provider) {
    const definition = PROVIDER_DEFINITIONS[provider];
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
    const selected = getProviderDefinition(provider);
    return { provider, model: selected.model, baseUrl: selected.baseUrl, keyName: selected.keyName, providerLabel: selected.label, requiresKey: selected.requiresKey, apiMode: selected.apiMode || "chat-completions" };
}
function createModelProfile(provider = "ollama", id = "profile-" + Date.now().toString(36), name) {
    const defaults = getModelProfileDefaults(provider);
    return {
        id: String(id),
        name: String(name || (provider === "ollama" ? "Local model" : "profile model")),
        ...defaults,
        enabled: true,
        priority: colabProvider.DEFAULT_PRIORITY,
    };
}
function normalizeModelProfile(profile) {
    if (!profile || typeof profile !== "object") throw new Error("Model profile must be an object.");
    // Accept legacy Colab field names (endpoint, modelName, isEnabled, order).
    const raw = colabProvider.normalizeProviderAlias(profile);
    const id = String(raw.id || "").trim();
    const name = String(raw.name || "").trim();
    const provider = String(raw.provider || "").trim().toLowerCase();
    if (!id) throw new Error("Every model profile needs an ID.");
    if (!name) throw new Error("Enter a name for this model profile.");
    const definition = getProviderDefinition(provider);
    const model = String(raw.model || "").trim();
    if (!model) throw new Error("Enter a model identifier for " + name + ".");
    const baseUrl = String(raw.baseUrl || definition.baseUrl).trim().replace(/\/+$/, "");
    if (provider === "colab-muse") {
        const check = colabProvider.validateColabEndpoint(baseUrl);
        if (!check.ok) throw new Error(check.error);
    } else if (provider === "ollama" || provider === "openai" || isOpenAICompatibleProvider(provider)) {
        let parsed;
        try { parsed = new URL(baseUrl); } catch (_) { throw new Error("Enter a valid HTTP(S) base URL for " + name + "."); }
        if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
            throw new Error("The model endpoint must use HTTP or HTTPS and must not contain credentials.");
        }
    }
    // Deliberately return only non-secret configuration. Provider API keys live in the separate API-key storage category.
    const keyName = String(raw.keyName === undefined ? definition.keyName : raw.keyName || "").trim();
    if (keyName && !/^[a-z0-9_-]{1,80}$/i.test(keyName)) throw new Error("The provider key name contains unsupported characters.");
    const providerLabel = String(raw.providerLabel || definition.label).trim().slice(0, 100);
    const requiresKey = raw.requiresKey === undefined ? definition.requiresKey : Boolean(raw.requiresKey);
    const apiMode = raw.apiMode === "responses" ? "responses" : (raw.apiMode === "chat-completions" ? "chat-completions" : (definition.apiMode || "chat-completions"));
    const enabled = raw.enabled === undefined ? !(raw.disabled === true) : raw.enabled !== false;
    const priority = colabProvider.providerPriority(raw);
    return { id, name, provider, model, baseUrl, keyName, providerLabel, requiresKey, apiMode, enabled, priority };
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
        apiKeyName: selected.keyName,
        apiKeyRequired: selected.requiresKey,
        activeModelProfileLabel: selected.providerLabel,
        apiMode: selected.apiMode,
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
function apiKeyNameForProfile(profile) {
    const selected = normalizeModelProfile(profile);
    return selected.keyName;
}
function apiKeyNameForProvider(provider) {
    return getProviderDefinition(provider).keyName;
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
    apiKeyNameForProfile,
};
