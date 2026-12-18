"use strict";
const FIXED_ENDPOINTS = Object.freeze({
    anthropic: "https://api.anthropic.com",
    gemini: "https://generativelanguage.googleapis.com",
});
function resolveProviderEndpoint(settings = {}, profile = settings.activeModelProfile) {
    const provider = profile?.provider || settings.provider || "";
    if (typeof profile?.baseUrl === "string" && profile.baseUrl.trim()) return profile.baseUrl.trim();
    if (FIXED_ENDPOINTS[provider]) return FIXED_ENDPOINTS[provider];
    if (provider === "ollama") return settings.ollamaBaseUrl || "http://localhost:11434";
    if (provider === "zai") return settings.zaiBaseUrl || "https://api.z.ai/api/paas/v4";
    const compatible = settings.compatibleEndpoints?.[provider]?.baseUrl;
    if (typeof compatible === "string" && compatible.trim()) return compatible.trim();
    return settings.openaiBaseUrl || "";
}
module.exports = { FIXED_ENDPOINTS, resolveProviderEndpoint };
