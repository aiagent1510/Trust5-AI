const PROVIDER_DEFAULTS = Object.freeze({
    ollama: { model: "gemma4:e4b", baseUrl: "http://localhost:11434" },
    openai: { model: "gpt-6.2-sol", baseUrl: "https://api.openai.com/v1" },
    anthropic: { model: "claude-sonnet-5-5", baseUrl: "" },
    gemini: { model: "gemini-3.8-flash", baseUrl: "" },
    "openai-compatible": { model: "custom-model", baseUrl: "http://localhost:1234/v1" },
});

const SUPPORTED_PROVIDERS = Object.freeze(Object.keys(PROVIDER_DEFAULTS));

function getModelProfileDefaults(provider) {
    const selected = PROVIDER_DEFAULTS[provider];
    if (!selected) throw new Error("Unsupported Trust5 provider: " + provider);
    return { provider, model: selected.model, baseUrl: selected.baseUrl };
}

function createModelProfile(provider = "ollama", id = "profile-" + Date.now().toString(36), name) {
    const defaults = getModelProfileDefaults(provider);
    return {
        id: String(id),
        name: String(name || (provider === "ollama" ? "Local model" : provider === "openai-compatible" ? "Custom endpoint model" : provider + " model")),
        ...defaults,
    };
}

function normalizeModelProfile(profile) {
    if (!profile || typeof profile !== "object") throw new Error("Model profile must be an object.");
    const id = String(profile.id || "").trim();
    const name = String(profile.name || "").trim();
    const provider = String(profile.provider || "").trim().toLowerCase();
    if (!id) throw new Error("Every model profile needs an ID.");
    if (!name) throw new Error("Enter a name for this model profile.");
    if (!SUPPORTED_PROVIDERS.includes(provider)) throw new Error("Choose a supported provider.");
    const defaults = getModelProfileDefaults(provider);
    const model = String(profile.model || "").trim();
    if (!model) throw new Error("Enter a model identifier for " + name + ".");
    const baseUrl = String(profile.baseUrl || defaults.baseUrl).trim().replace(/\/+$/, "");
    if (provider === "ollama" || provider === "openai" || provider === "openai-compatible") {
        let parsed;
        try { parsed = new URL(baseUrl); } catch (_) { throw new Error("Enter a valid HTTP(S) base URL for " + name + "."); }
        if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
            throw new Error("The model endpoint must use HTTP or HTTPS and must not contain credentials.");
        }
    }
    // Deliberately return only non-secret configuration. Provider API keys live in encrypted key storage.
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
    if (selected.provider === "openai" || selected.provider === "openai-compatible") {
        next.openaiModel = selected.model;
        next.openaiBaseUrl = selected.baseUrl;
    }
    if (selected.provider === "anthropic") next.anthropicModel = selected.model;
    if (selected.provider === "gemini") next.geminiModel = selected.model;
    return next;
}

function apiKeyNameForProvider(provider) {
    if (provider === "openai-compatible") return "openai_compatible";
    if (provider === "ollama") return "";
    return provider;
}

module.exports = {
    PROVIDER_DEFAULTS,
    SUPPORTED_PROVIDERS,
    getModelProfileDefaults,
    createModelProfile,
    normalizeModelProfile,
    resolveActiveModelProfile,
    applyModelProfile,
    apiKeyNameForProvider,
};
