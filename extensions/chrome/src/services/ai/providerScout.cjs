"use strict";

/**
 * Pure provider-scouting helpers: classify configured model profiles as
 * local/free or paid, report whether a credential is present, and expose a
 * curated list of free/local options. No network calls and no secrets: the
 * caller passes key values only to check presence, never logs them.
 */

const modelProfileUtils = require("./modelProfiles.cjs");

const LOCAL_PROVIDERS = new Set(["ollama", "lmstudio", "llamacpp", "koboldcpp", "textgen"]);

// Services that commonly offer a free tier; limits/terms change, so the UI
// always tells the user to verify the current provider terms.
const FREE_TIER_PROVIDERS = new Set(["groq", "gemini", "openrouter", "huggingface"]);

const PROVIDER_NOTES = {
    ollama: "Local Ollama server. No API key; inference stays on your machine.",
    lmstudio: "Local LM Studio server. No API key; inference stays on your machine.",
    llamacpp: "Local llama.cpp server. No API key; inference stays on your machine.",
    koboldcpp: "Local KoboldCPP server. No API key; inference stays on your machine.",
    textgen: "Local text-generation-webui server. No API key; inference stays on your machine.",
    groq: "Groq free tier commonly available; limits and terms change. You supply your own free credential.",
    gemini: "Google Gemini free tier commonly available; limits and terms change. You supply your own Google AI credential.",
    openrouter: "OpenRouter hosts free (:free) models; you supply your own OpenRouter key and should pick a :free model id.",
    huggingface: "Hugging Face Inference availability depends on the plan/token; you supply your own token.",
};

function isLocalProvider(provider) {
    return LOCAL_PROVIDERS.has(String(provider || "").toLowerCase());
}

function isFreeTierProvider(provider) {
    return FREE_TIER_PROVIDERS.has(String(provider || "").toLowerCase());
}

function keyNameFor(provider) {
    try {
        return modelProfileUtils.apiKeyNameForProvider(provider) || "";
    } catch (_) {
        return "";
    }
}

function requiresKey(provider) {
    try {
        return modelProfileUtils.providerRequiresApiKey(provider);
    } catch (_) {
        return !isLocalProvider(provider);
    }
}

function hasKey(keys, provider) {
    const name = keyNameFor(provider);
    if (!name) return true; // local/no-key provider
    const value = keys && keys[name];
    return Boolean(value && String(value).trim());
}

function tierFor(provider) {
    if (isLocalProvider(provider)) return "local-free";
    if (isFreeTierProvider(provider)) return "free-tier";
    return "paid";
}

function noteFor(provider) {
    return PROVIDER_NOTES[String(provider || "").toLowerCase()] || "Check the provider's current pricing and free-tier terms.";
}

/**
 * @param {Array<object>} profiles model profiles (id, provider, model, name)
 * @param {Object<string,string>} keys map of storage key -> secret (presence only)
 * @returns {Array<object>} scout entries (no secret values)
 */
function scoutProfiles(profiles, keys) {
    const list = Array.isArray(profiles) ? profiles : [];
    return list.map((profile) => {
        const safeProfile = profile && typeof profile === "object" ? profile : {};
        const provider = safeProfile.provider || "ollama";
        const local = isLocalProvider(provider);
        const keyName = keyNameFor(provider);
        const keyPresent = hasKey(keys, provider);
        const needed = requiresKey(provider);
        return {
            provider,
            label: safeProfile.name || provider,
            model: safeProfile.model || "",
            local,
            freeTier: isFreeTierProvider(provider),
            tier: tierFor(provider),
            keyName,
            keyPresent,
            keyNeeded: needed,
            ready: local || !needed || keyPresent,
            note: noteFor(provider),
        };
    });
}

/**
 * Curated free/local options. Never includes credentials; the user adds their own.
 */
function freeOptions() {
    const providers = [
        ...LOCAL_PROVIDERS,
        ...FREE_TIER_PROVIDERS,
    ];
    const seen = new Set();
    return providers
        .filter((provider) => {
            const key = String(provider).toLowerCase();
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        })
        .map((provider) => ({
            provider,
            label: modelProfileUtils.getProviderLabel ? modelProfileUtils.getProviderLabel(provider) : provider,
            local: isLocalProvider(provider),
            freeTier: isFreeTierProvider(provider),
            requiresKey: requiresKey(provider),
            tier: tierFor(provider),
            note: noteFor(provider),
        }));
}

module.exports = {
    LOCAL_PROVIDERS,
    FREE_TIER_PROVIDERS,
    isLocalProvider,
    isFreeTierProvider,
    scoutProfiles,
    freeOptions,
};