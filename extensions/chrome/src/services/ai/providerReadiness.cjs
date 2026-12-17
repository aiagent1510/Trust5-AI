"use strict";
const KEY_OPTIONAL_PROVIDERS = new Set(["ollama", "lmstudio", "openai-compatible", "ovhcloud"]);
function hasProviderCredential(settings, savedKey = "") {
    const provider = settings?.provider || "";
    const activeProfile = settings?.activeModelProfile;
    if (activeProfile && activeProfile.provider === provider) {
        return KEY_OPTIONAL_PROVIDERS.has(provider) || Boolean(activeProfile.apiKey || savedKey);
    }
    return KEY_OPTIONAL_PROVIDERS.has(provider) || Boolean(savedKey);
}
module.exports = { hasProviderCredential, KEY_OPTIONAL_PROVIDERS };
