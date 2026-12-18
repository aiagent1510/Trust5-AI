"use strict";

// Describes protocol support implemented by Trust5's adapter, not guarantees
// that a provider account or selected model enables each feature.
const PROVIDER_CAPABILITIES = Object.freeze({
    ollama: { family: "ollama", protocol: "Ollama /api/chat", models: "Ollama /api/tags", auth: "none", streaming: true, images: "adapter payload; model-dependent", tools: false },
    lmstudio: { family: "openai-compatible", protocol: "OpenAI Chat Completions", models: "OpenAI /models", auth: "optional", streaming: true, images: "adapter payload; model-dependent", tools: true },
    openai: { family: "openai-compatible", protocol: "OpenAI Chat Completions", models: "OpenAI /models", auth: "required", streaming: true, images: "adapter payload; model-dependent", tools: true },
    "openai-compatible": { family: "openai-compatible", protocol: "OpenAI Chat Completions", models: "OpenAI /models", auth: "optional", streaming: true, images: "adapter payload; model-dependent", tools: true },
    zai: { family: "openai-compatible", protocol: "OpenAI-compatible Chat Completions", models: "OpenAI /models", auth: "required", streaming: true, images: "adapter payload; model-dependent", tools: true },
    openrouter: { family: "openai-compatible", protocol: "OpenAI Chat Completions", models: "OpenAI /models", auth: "required", streaming: true, images: "adapter payload; model-dependent", tools: true },
    groq: { family: "openai-compatible", protocol: "OpenAI Chat Completions", models: "OpenAI /models", auth: "required", streaming: true, images: "adapter payload; model-dependent", tools: true },
    deepseek: { family: "openai-compatible", protocol: "OpenAI Chat Completions", models: "OpenAI /models", auth: "required", streaming: true, images: "adapter payload; model-dependent", tools: true },
    mistral: { family: "openai-compatible", protocol: "OpenAI Chat Completions", models: "OpenAI /models", auth: "required", streaming: true, images: "adapter payload; model-dependent", tools: true },
    xai: { family: "openai-compatible", protocol: "OpenAI Chat Completions", models: "OpenAI /models", auth: "required", streaming: true, images: "adapter payload; model-dependent", tools: true },
    together: { family: "openai-compatible", protocol: "OpenAI Chat Completions", models: "OpenAI /models", auth: "required", streaming: true, images: "adapter payload; model-dependent", tools: true },
    fireworks: { family: "openai-compatible", protocol: "OpenAI Chat Completions", models: "OpenAI /models", auth: "required", streaming: true, images: "adapter payload; model-dependent", tools: true },
    cerebras: { family: "openai-compatible", protocol: "OpenAI Chat Completions", models: "OpenAI /models", auth: "required", streaming: true, images: "adapter payload; model-dependent", tools: true },
    perplexity: { family: "openai-compatible", protocol: "OpenAI Chat Completions", models: "OpenAI /models", auth: "required", streaming: true, images: "adapter payload; model-dependent", tools: true },
    arena: { family: "openai-compatible", protocol: "OpenAI Chat Completions", models: "OpenAI /models", auth: "required", streaming: true, images: "adapter payload; model-dependent", tools: true },
    opencode: { family: "openai-compatible", protocol: "OpenAI Chat Completions", models: "OpenAI /models", auth: "required", streaming: true, images: "adapter payload; model-dependent", tools: true },
    ovhcloud: { family: "openai-compatible", protocol: "OpenAI Chat Completions", models: "OpenAI /models", auth: "optional", streaming: true, images: "adapter payload; model-dependent", tools: true },
    huggingface: { family: "openai-compatible", protocol: "OpenAI Chat Completions", models: "OpenAI /models", auth: "required", streaming: true, images: "adapter payload; model-dependent", tools: true },
    anthropic: { family: "anthropic", protocol: "Anthropic Messages", models: "manual model ID", auth: "required", streaming: true, images: "Anthropic image blocks; model-dependent", tools: false },
    gemini: { family: "gemini", protocol: "Gemini generateContent", models: "manual model ID", auth: "required", streaming: true, images: "Gemini inlineData; model-dependent", tools: false },
});

function getProviderCapabilities(provider) {
    const record = PROVIDER_CAPABILITIES[String(provider || "")];
    return record ? { ...record } : null;
}
function getProvidersByFamily(family) {
    return Object.entries(PROVIDER_CAPABILITIES).filter(([, capability]) => capability.family === family).map(([provider]) => provider);
}
function getKeyRequiredProviders() {
    return Object.entries(PROVIDER_CAPABILITIES).filter(([, capability]) => capability.auth === "required").map(([provider]) => provider);
}
module.exports = { PROVIDER_CAPABILITIES, getProviderCapabilities, getProvidersByFamily, getKeyRequiredProviders };
