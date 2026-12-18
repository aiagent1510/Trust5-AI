const PROVIDER_CATALOG = [
    { id: "openai", name: "OpenAI", type: "openai", baseUrl: "https://api.openai.com/v1", keyUrl: "https://platform.openai.com/api-keys", tags: ["direct"], note: "Official OpenAI API endpoint." },
    { id: "anthropic", name: "Anthropic", type: "anthropic", baseUrl: "https://api.anthropic.com/v1", keyUrl: "https://console.anthropic.com/settings/keys", tags: ["direct"], note: "Official Claude API; Trust5 uses the native Messages API." },
    { id: "google", name: "Google AI Studio · Gemini", type: "openai", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", keyUrl: "https://aistudio.google.com/apikey", tags: ["direct", "free-candidate"], note: "OpenAI-compatible Gemini endpoint. Check current free-tier quotas and data terms." },
    { id: "xai", name: "xAI · Grok", type: "openai", baseUrl: "https://api.x.ai/v1", keyUrl: "https://console.x.ai", tags: ["direct"], note: "Official xAI OpenAI-compatible API." },
    { id: "deepseek", name: "DeepSeek", type: "openai", baseUrl: "https://api.deepseek.com/v1", keyUrl: "https://platform.deepseek.com/api_keys", tags: ["direct", "low-cost"], note: "Official OpenAI-compatible DeepSeek API." },
    { id: "mistral", name: "Mistral", type: "openai", baseUrl: "https://api.mistral.ai/v1", keyUrl: "https://console.mistral.ai", tags: ["direct", "free-candidate"], note: "Check current Experiment-tier access and data-training terms." },
    { id: "cohere", name: "Cohere", type: "openai", baseUrl: "https://api.cohere.com/compatibility/v1", keyUrl: "https://dashboard.cohere.com/api-keys", tags: ["direct", "trial"], note: "OpenAI compatibility endpoint; verify current trial access." },
    { id: "perplexity", name: "Perplexity", type: "openai", baseUrl: "https://api.perplexity.ai", keyUrl: "https://www.perplexity.ai/settings/api", tags: ["direct", "research"], note: "Sonar API with web-grounded models." },
    { id: "openrouter", name: "OpenRouter", type: "openai", baseUrl: "https://openrouter.ai/api/v1", keyUrl: "https://openrouter.ai/keys", tags: ["router", "free-candidate"], note: "Aggregator with models labelled :free; check current limits and model availability." },
    { id: "groq", name: "Groq", type: "openai", baseUrl: "https://api.groq.com/openai/v1", keyUrl: "https://console.groq.com/keys", tags: ["fast", "free-candidate"], note: "Fast inference; check current model and request limits." },
    { id: "cerebras", name: "Cerebras", type: "openai", baseUrl: "https://api.cerebras.ai/v1", keyUrl: "https://cloud.cerebras.ai", tags: ["fast", "free-candidate"], note: "Fast inference; check current free-tier availability." },
    { id: "sambanova", name: "SambaNova", type: "openai", baseUrl: "https://api.sambanova.ai/v1", keyUrl: "https://cloud.sambanova.ai", tags: ["fast", "free-candidate"], note: "Open-model inference; check current signup credits and quota." },
    { id: "github-models", name: "GitHub Models", type: "openai", baseUrl: "https://models.github.ai/inference", keyUrl: "https://github.com/settings/personal-access-tokens/new", tags: ["free-candidate"], note: "GitHub-hosted model inference; review current token scopes and usage limits." },
    { id: "cloudflare", name: "Cloudflare Workers AI", type: "openai", baseUrl: "https://api.cloudflare.com/client/v4/accounts/{account-id}/ai/v1", keyUrl: "https://dash.cloudflare.com/?to=/:account/ai", tags: ["free-candidate", "edge"], note: "Replace {account-id} with your Cloudflare account ID; check current neuron allowance." },
    { id: "nvidia", name: "NVIDIA NIM", type: "openai", baseUrl: "https://integrate.api.nvidia.com/v1", keyUrl: "https://build.nvidia.com", tags: ["free-candidate", "fast"], note: "NVIDIA-hosted model APIs; verify evaluation limits." },
    { id: "huggingface", name: "Hugging Face Router", type: "openai", baseUrl: "https://router.huggingface.co/v1", keyUrl: "https://huggingface.co/settings/tokens", tags: ["router", "open-models"], note: "One endpoint for multiple inference partners; check account credits and model availability." },
    { id: "together", name: "Together AI", type: "openai", baseUrl: "https://api.together.xyz/v1", keyUrl: "https://api.together.ai/settings/keys", tags: ["open-models"], note: "Large open-weight model catalogue; verify current trial credit." },
    { id: "fireworks", name: "Fireworks AI", type: "openai", baseUrl: "https://api.fireworks.ai/inference/v1", keyUrl: "https://fireworks.ai/account/api-keys", tags: ["fast", "open-models"], note: "Fast open-weight inference." },
    { id: "llm7", name: "LLM7.io", type: "openai", baseUrl: "https://api.llm7.io/v1", keyUrl: "https://llm7.io", tags: ["community", "free-candidate"], note: "Community gateway listed as free in the uploaded v0.9.8 catalogue; verify signup and fair-use limits." },
    { id: "chutes", name: "Chutes", type: "openai", baseUrl: "https://llm.chutes.ai/v1", keyUrl: "https://chutes.ai", tags: ["community", "free-candidate"], note: "Open-weight hosting; check current community access and rate limits." },
    { id: "a4f", name: "A4F", type: "openai", baseUrl: "https://api-llm.a4f.co/v1", keyUrl: "https://www.a4f.co", tags: ["community", "free-candidate"], note: "Community aggregator; verify current service status and quotas." },
    { id: "zukijourney", name: "Zukijourney", type: "openai", baseUrl: "https://api.zukijourney.xyz/v1", keyUrl: "https://zukijourney.xyz", tags: ["community", "free-candidate"], note: "Community-run multi-model gateway; verify current signup and terms." },
    { id: "electronhub", name: "ElectronHub", type: "openai", baseUrl: "https://electronhub.xyz/v1", keyUrl: "https://electronhub.xyz", tags: ["community", "free-candidate"], note: "Community gateway; verify current availability and terms." },
    { id: "chatanywhere", name: "ChatAnywhere", type: "openai", baseUrl: "https://api.chatanywhere.tech/v1", keyUrl: "https://chatanywhere.tech", tags: ["community", "free-candidate"], note: "Community API; verify endpoint variants and usage limits." },
    { id: "pollinations", name: "Pollinations", type: "openai", baseUrl: "https://gen.pollinations.ai/v1", keyUrl: "https://enter.pollinations.ai", tags: ["community", "free-candidate"], note: "Current chat API requires a user API key; do not assume the legacy keyless text endpoint is still available." },
    { id: "ollama", name: "Ollama · local", type: "openai", baseUrl: "http://localhost:11434/v1", keyUrl: "", tags: ["local", "free"], note: "Local inference; no cloud provider key." },
    { id: "lmstudio", name: "LM Studio · local", type: "openai", baseUrl: "http://localhost:1234/v1", keyUrl: "", tags: ["local", "free"], note: "Local OpenAI-compatible server; no cloud provider key." },
    { id: "jan", name: "Jan · local", type: "openai", baseUrl: "http://localhost:1337/v1", keyUrl: "", tags: ["local", "free"], note: "Local OpenAI-compatible server." },
    { id: "localai", name: "LocalAI · local", type: "openai", baseUrl: "http://localhost:8080/v1", keyUrl: "", tags: ["local", "free"], note: "Self-hosted OpenAI-compatible endpoint." },
    { id: "llamacpp", name: "llama.cpp server · local", type: "openai", baseUrl: "http://localhost:8080/v1", keyUrl: "", tags: ["local", "free"], note: "Local llama-server OpenAI-compatible endpoint." },
    { id: "vllm", name: "vLLM · local", type: "openai", baseUrl: "http://localhost:8000/v1", keyUrl: "", tags: ["local", "free"], note: "Self-hosted vLLM OpenAI-compatible endpoint." },
    { id: "litellm", name: "LiteLLM proxy", type: "openai", baseUrl: "http://localhost:4000/v1", keyUrl: "https://docs.litellm.ai", tags: ["local", "router"], note: "Self-hosted gateway to multiple upstream providers." },
    { id: "vercel-gateway", name: "Vercel AI Gateway", type: "openai", baseUrl: "https://gateway.ai-sdk.com/v1", keyUrl: "https://vercel.com/ai", tags: ["router", "free-candidate"], note: "Gateway credits and endpoint details can change; verify current documentation." },
    { id: "requesty", name: "Requesty", type: "openai", baseUrl: "https://router.requesty.ai/v1", keyUrl: "https://app.requesty.ai/api-keys", tags: ["router"], note: "Unified routing endpoint; verify current pricing." },
    { id: "deepinfra", name: "DeepInfra", type: "openai", baseUrl: "https://api.deepinfra.com/v1/openai", keyUrl: "https://deepinfra.com/dash", tags: ["open-models", "low-cost"], note: "Open-weight model inference." },
];
const SOURCE_NOTE = "Seeded from the uploaded Trust5 v0.9.8 provider catalogue. Free-tier tags are discovery hints, not a guarantee; Scout should verify current limits from official sources before recommending.";
function searchCatalog(query, options = {}) {
    const terms = String(query || "").toLowerCase().split(/[^a-z0-9_-]+/).filter(Boolean);
    const freeOnly = options.freeOnly === true;
    const rows = PROVIDER_CATALOG.filter((entry) => {
        if (freeOnly && !entry.tags.some((tag) => tag === "free" || tag === "free-candidate")) return false;
        if (!terms.length) return true;
        const haystack = [entry.id, entry.name, entry.note, entry.baseUrl, ...(entry.tags || [])].join(" ").toLowerCase();
        return terms.every((term) => haystack.includes(term));
    });
    return rows.slice(0, Math.max(1, Math.min(40, Number(options.limit) || 20))).map((entry) => ({ ...entry, tags: [...entry.tags], sourceNote: SOURCE_NOTE }));
}
function catalogEntry(id) {
    const entry = PROVIDER_CATALOG.find((item) => item.id === String(id || ""));
    return entry ? { ...entry, tags: [...entry.tags], sourceNote: SOURCE_NOTE } : null;
}
function catalogCount() { return PROVIDER_CATALOG.length; }
module.exports = { PROVIDER_CATALOG, SOURCE_NOTE, searchCatalog, catalogEntry, catalogCount };
