/**
 * Trust5 usage and cost tracking.
 *
 * Records token usage per provider/specialist and estimates cost. Pricing is
 * only reported where a price is known; unknown pricing is represented as
 * `null` cost rather than silently treating it as free. Local models (Ollama,
 * LM Studio, llama.cpp, etc.) are treated as zero marginal API cost.
 *
 * Stored in chrome.storage.local under a single key. Pure helpers are exported
 * for unit tests; the default export touches chrome only when used.
 */

const STORAGE_KEY = "trust5_usage_v1";
const MAX_RECORDS = 5000;

// Price per 1,000,000 tokens: input / output. null pricing = unknown.
const PRICE_TABLE = {
    ollama: { inputPerM: 0, outputPerM: 0, pricingKnown: true, note: "local" },
    lmstudio: { inputPerM: 0, outputPerM: 0, pricingKnown: true, note: "local" },
    llamacpp: { inputPerM: 0, outputPerM: 0, pricingKnown: true, note: "local" },
    koboldcpp: { inputPerM: 0, outputPerM: 0, pricingKnown: true, note: "local" },
    textgen: { inputPerM: 0, outputPerM: 0, pricingKnown: true, note: "local" },
    openai: { inputPerM: null, outputPerM: null, pricingKnown: false },
    anthropic: { inputPerM: null, outputPerM: null, pricingKnown: false },
    gemini: { inputPerM: null, outputPerM: null, pricingKnown: false },
    openrouter: { inputPerM: null, outputPerM: null, pricingKnown: false },
    deepseek: { inputPerM: null, outputPerM: null, pricingKnown: false },
    huggingface: { inputPerM: null, outputPerM: null, pricingKnown: false },
    "openai-compatible": { inputPerM: null, outputPerM: null, pricingKnown: false },
};

export function estimateTokens(text) {
    const t = String(text || "");
    return Math.max(0, Math.ceil(t.length / 4));
}

export function getPrice(provider) {
    return PRICE_TABLE[provider] || { inputPerM: null, outputPerM: null, pricingKnown: false };
}

export function computeCost({ provider = "", promptTokens = 0, completionTokens = 0 }) {
    const price = getPrice(provider);
    if (!price.pricingKnown) return { cost: null, currency: "USD", pricingKnown: false };
    const cost = (promptTokens / 1e6) * (price.inputPerM || 0) + (completionTokens / 1e6) * (price.outputPerM || 0);
    return { cost: Math.max(0, cost), currency: "USD", pricingKnown: true };
}

function emptyState() {
    return { version: 1, records: [], totals: { promptTokens: 0, completionTokens: 0, calls: 0, cost: 0, costKnown: false } };
}

function recomputeTotals(records) {
    const totals = { promptTokens: 0, completionTokens: 0, calls: 0, cost: 0, costKnown: true };
    const byProvider = {};
    for (const r of records) {
        totals.promptTokens += r.promptTokens || 0;
        totals.completionTokens += r.completionTokens || 0;
        totals.calls += 1;
        const c = computeCost(r);
        if (c.cost === null) totals.costKnown = false;
        else totals.cost += c.cost;
        const p = r.provider || "unknown";
        byProvider[p] = byProvider[p] || { calls: 0, promptTokens: 0, completionTokens: 0, cost: 0, costKnown: true };
        byProvider[p].calls += 1;
        byProvider[p].promptTokens += r.promptTokens || 0;
        byProvider[p].completionTokens += r.completionTokens || 0;
        const pc = computeCost(r);
        if (pc.cost === null) byProvider[p].costKnown = false;
        else byProvider[p].cost += pc.cost;
    }
    if (!totals.costKnown) totals.cost = null;
    return { version: 1, records, totals, byProvider };
}

async function readState() {
    if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) return emptyState();
    const stored = await chrome.storage.local.get(STORAGE_KEY);
    const data = stored && stored[STORAGE_KEY];
    if (!data || !Array.isArray(data.records)) return emptyState();
    return data;
}

async function writeState(state) {
    if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) return;
    const bounded = {
        version: 1,
        records: state.records.slice(-MAX_RECORDS),
        totals: state.totals,
        byProvider: state.byProvider || {},
    };
    await chrome.storage.local.set({ [STORAGE_KEY]: bounded });
}

const usageTracker = {
    STORAGE_KEY,
    estimateTokens,
    getPrice,
    computeCost,

    async record(entry) {
        if (!entry) return;
        const promptTokens = Number(entry.promptTokens) || estimateTokens(entry.promptText || "");
        const completionTokens = Number(entry.completionTokens) || estimateTokens(entry.completionText || "");
        const record = {
            provider: entry.provider || "unknown",
            model: entry.model || "",
            specialistId: entry.specialistId || "",
            promptTokens,
            completionTokens,
            cost: computeCost({ provider: entry.provider || "", promptTokens, completionTokens }).cost,
            pricingKnown: computeCost({ provider: entry.provider || "", promptTokens, completionTokens }).pricingKnown,
            round: entry.round || 1,
            at: entry.at || new Date().toISOString(),
        };
        const state = await readState();
        state.records.push(record);
        const next = recomputeTotals(state.records);
        await writeState(next);
        return next.totals;
    },

    async summarize() {
        const state = await readState();
        return state.totals;
    },

    async byProvider() {
        const state = await readState();
        return state.byProvider || {};
    },

    async export() {
        const state = await readState();
        return JSON.parse(JSON.stringify(state));
    },

    async reset() {
        if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
            await chrome.storage.local.remove(STORAGE_KEY);
        }
        return emptyState();
    },
};

export default usageTracker;