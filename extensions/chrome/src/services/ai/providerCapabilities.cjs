"use strict";

// Describes protocol support implemented by Trust5's adapter, not guarantees
// that a provider account or selected model enables each feature.
const PROVIDER_CAPABILITIES = Object.freeze({
    ollama: { protocol: "Ollama /api/chat", models: "Ollama /api/tags", auth: "none", streaming: true, images: "adapter payload; model-dependent", tools: false },
    lmstudio: { protocol: "OpenAI Chat Completions", models: "OpenAI /models", auth: "optional", streaming: true, images: "adapter payload; model-dependent", tools: true },
    openai: { protocol: "OpenAI Chat Completions", models: "OpenAI /models", auth: "required", streaming: true, images: "adapter payload; model-dependent", tools: true },
    "openai-compatible": { protocol: "OpenAI Chat Completions", models: "OpenAI /models", auth: "optional", streaming: true, images: "adapter payload; model-dependent", tools: true },
    zai: { protocol: "OpenAI-compatible Chat Completions", models: "OpenAI /models", auth: "required", streaming: true, images: "adapter payload; model-dependent", tools: true },
    openrouter: { protocol: "OpenAI Chat Completions", models: "OpenAI /models", auth: "required", streaming: true, images: "adapter payload; model-dependent", tools: true },
    groq: { protocol: "OpenAI Chat Completions", models: "OpenAI /models", auth: "required", streaming: true, images: "adapter payload; model-dependent", tools: true },
    deepseek: { protocol: "OpenAI Chat Completions", models: "OpenAI /models", auth: "required", streaming: true, images: "adapter payload; model-dependent", tools: true },
    mistral: { protocol: "OpenAI Chat Completions", models: "OpenAI /models", auth: "required", streaming: true, images: "adapter payload; model-dependent", tools: true },
    xai: { protocol: "OpenAI Chat Completions", models: "OpenAI /models", auth: "required", streaming: true, images: "adapter payload; model-dependent", tools: true },
    together: { protocol: "OpenAI Chat Completions", models: "OpenAI /models", auth: "required", streaming: true, images: "adapter payload; model-dependent", tools: true },
    fireworks: { protocol: "OpenAI Chat Completions", models: "OpenAI /models", auth: "required", streaming: true, images: "adapter payload; model-dependent", tools: true },
    cerebras: { protocol: "OpenAI Chat Completions", models: "OpenAI /models", auth: "required", streaming: true, images: "adapter payload; model-dependent", tools: true },
    perplexity: { protocol: "OpenAI Chat Completions", models: "OpenAI /models", auth: "required", streaming: true, images: "adapter payload; model-dependent", tools: true },
    arena: { protocol: "OpenAI Chat Completions", models: "OpenAI /models", auth: "required", streaming: true, images: "adapter payload; model-dependent", tools: true },
    opencode: { protocol: "OpenAI Chat Completions", models: "OpenAI /models", auth: "required", streaming: true, images: "adapter payload; model-dependent", tools: true },
    ovhcloud: { protocol: "OpenAI Chat Completions", models: "OpenAI /models", auth: "optional", streaming: true, images: "adapter payload; model-dependent", tools: true },
    anthropic: { protocol: "Anthropic Messages", models: "manual model ID", auth: "required", streaming: true, images: "Anthropic image blocks; model-dependent", tools: false },
    gemini: { protocol: "Gemini generateContent", models: "manual model ID", auth: "required", streaming: true, images: "Gemini inlineData; model-dependent", tools: false },
});

function getProviderCapabilities(provider) {
    const record = PROVIDER_CAPABILITIES[String(provider || "")];
    return record ? { ...record } : null;
}
module.exports = { PROVIDER_CAPABILITIES, getProviderCapabilities };
