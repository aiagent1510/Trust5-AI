"use strict";

// Free mode data for the React extension: keyless local start presets and a
// ranked list of providers in the bundled catalogue with a real free tier.
// Adapted from Trust5 root src/common/free-providers.js (MIT), mapped onto
// this extension's own provider catalogue. Free-tier notes are discovery
// hints, not guarantees; check each provider's current official terms.
// Idea credit: Free-LLM Router (MIT, nejib1/Free-LLM) for the bundled router
// preset; no code was copied.

// Keyless start presets. No API key is needed for these; the server runs on
// this PC or the local network.
const KEYLESS_PRESETS = Object.freeze([
    {
        id: "ollama", name: "Ollama · local", baseUrl: "http://localhost:11434", model: "gemma4:e4b",
        protocol: "ollama", keyless: true,
        freeWhat: "Runs on your own PC. Install Ollama, pull a model and start chatting with no key and no bill.",
    },
    {
        id: "lmstudio", name: "LM Studio · local", baseUrl: "http://localhost:1234/v1", model: "local-model",
        protocol: "openai-compatible", keyless: true,
        freeWhat: "Runs on your own PC from LM Studio's local OpenAI-compatible server. No key needed.",
    },
    {
        id: "free-llm-router", name: "Free-LLM Router · local preset", baseUrl: "http://localhost:4000/v1", model: "auto",
        protocol: "openai-compatible", keyless: true,
        freeWhat: "Local fallback router for your own free-provider keys. Trust5's PC helper starts it with Start-Trust5.cmd.",
    },
]);

// Ranked free providers that exist in this extension's provider catalogue.
// `noKey` marks a provider whose bundled catalogue entry needs no paid key.
const FREE_PROVIDER_RANKING = Object.freeze([
    { id: "ollama", rank: 200, noKey: true, freeWhat: "NO KEY AT ALL: local models on your own PC — start with this if you have not added a provider yet." },
    { id: "lmstudio", rank: 198, noKey: true, freeWhat: "NO KEY AT ALL: local OpenAI-compatible server from LM Studio." },
    { id: "litellm", rank: 190, noKey: true, freeWhat: "NO KEY AT ALL: self-hosted LiteLLM proxy that fronts your other providers." },
    { id: "google", rank: 100, freeWhat: "Gemini Flash + Gemma free: big daily request allowance, no card. Tool calling works. The best single free key for an agent." },
    { id: "groq", rank: 96, freeWhat: "~1,000 requests/day free at high speed. Llama / Qwen / DeepSeek distills; tool calling supported." },
    { id: "cerebras", rank: 92, freeWhat: "~1M tokens/day free on fast inference. Llama + Qwen; tool calling works." },
    { id: "cloudflare", rank: 85, freeWhat: "10,000 neurons/day free — Llama, Gemma, Qwen. Needs your Cloudflare account id in the base URL." },
    { id: "openrouter", rank: 82, freeWhat: "Every model tagged ':free' costs nothing — dozens of them. Around 50 free requests/day; limits can change." },
    { id: "mistral", rank: 74, freeWhat: "Free Experiment tier. Data-training opt-out costs nothing either." },
    { id: "sambanova", rank: 70, freeWhat: "Free tier plus signup credit; open models served fast." },
    { id: "nvidia", rank: 66, freeWhat: "Free evaluation tier on NVIDIA's own cloud — DeepSeek, Llama, Nemotron." },
    { id: "vercel-gateway", rank: 62, freeWhat: "Free gateway credit each month across major labs; check current terms." },
    { id: "cohere", rank: 46, freeWhat: "Trial keys: about 1,000 API calls/month free." },
    { id: "llm7", rank: 40, freeWhat: "Community gateway with a fair-use key at signup, listed as free. Verify current limits." },
    { id: "zukijourney", rank: 38, freeWhat: "Community-run free multi-model gateway; verify current signup and terms." },
    { id: "electronhub", rank: 36, freeWhat: "Community gateway with free starter credits across many models." },
    { id: "chatanywhere", rank: 34, freeWhat: "Free GPT-class access daily via GitHub login; verify endpoint variants." },
    { id: "pollinations", rank: 20, noKey: false, freeWhat: "Free community text models. The current chat API asks for a free user API key." },
    { id: "github-models", rank: 88, freeWhat: "GPT-4o / Claude / Llama free with a GitHub personal access token. Daily request caps; verify current token scopes." },
]);

function baseUrlFor(entry) {
    return String(entry.baseUrl || "").replace(/\/$/, "");
}

// The searchable free list for the UI: keyless presets first, then ranked
// catalogue entries. Entries are ready for `addCatalogProvider` in Options.
function freeProviderList(catalog, options = {}) {
    const limit = Math.max(1, Math.min(60, Number(options.limit) || 40));
    const byId = new Map((Array.isArray(catalog) ? catalog : []).map((entry) => [entry && entry.id, entry]));
    const ranked = FREE_PROVIDER_RANKING
        .map((free) => {
            const entry = byId.get(free.id);
            if (!entry) return null;
            const local = Array.isArray(entry.tags) && entry.tags.includes("local");
            return {
                id: entry.id,
                name: entry.name,
                baseUrl: baseUrlFor(entry),
                keyUrl: entry.keyUrl || "",
                tags: [...(entry.tags || [])],
                note: entry.note || "",
                protocol: local ? (entry.id === "ollama" ? "ollama" : "openai-compatible") : "openai-compatible",
                requiresKey: local ? false : !free.noKey,
                noKey: local || free.noKey === true,
                preset: false,
                rank: free.rank,
                freeWhat: free.freeWhat,
            };
        })
        .filter(Boolean)
        .sort((a, b) => b.rank - a.rank);
    const presets = KEYLESS_PRESETS.map((preset) => ({
        id: preset.id,
        name: preset.name,
        baseUrl: preset.baseUrl,
        model: preset.model,
        keyUrl: "",
        tags: ["local", "free", "keyless"],
        note: preset.freeWhat,
        protocol: preset.protocol,
        requiresKey: false,
        noKey: true,
        preset: true,
        rank: 1000,
        freeWhat: preset.freeWhat,
    }));
    return [...presets, ...ranked.filter((entry) => !presets.some((preset) => preset.id === entry.id))].slice(0, limit);
}

function searchFreeProviders(query, catalog, options = {}) {
    const terms = String(query || "").toLowerCase().split(/[^a-z0-9_-]+/).filter(Boolean);
    const all = freeProviderList(catalog, { limit: 60 });
    if (!terms.length) return all.slice(0, Math.max(1, Math.min(60, Number(options.limit) || 40)));
    const out = all.filter((entry) => {
        const haystack = [entry.id, entry.name, entry.note, entry.freeWhat, entry.baseUrl, ...(entry.tags || [])].join(" ").toLowerCase();
        return terms.every((term) => haystack.includes(term));
    });
    return out.slice(0, Math.max(1, Math.min(60, Number(options.limit) || 40)));
}

// Shape accepted by Options.jsx addCatalogProvider.
function toCatalogEntry(entry) {
    if (!entry || typeof entry !== "object" || !entry.id || !entry.name) {
        throw new Error("A free-mode provider entry needs an id and a name.");
    }
    return {
        id: entry.id,
        name: entry.name,
        baseUrl: entry.baseUrl || "",
        model: entry.model || "",
        protocol: entry.protocol === "ollama" ? "ollama" : "openai-compatible",
        requiresKey: entry.requiresKey === true,
        tags: Array.isArray(entry.tags) ? [...entry.tags] : [],
        keyUrl: entry.keyUrl || "",
        note: entry.note || entry.freeWhat || "",
    };
}

module.exports = {
    KEYLESS_PRESETS,
    FREE_PROVIDER_RANKING,
    freeProviderList,
    searchFreeProviders,
    toCatalogEntry,
};
