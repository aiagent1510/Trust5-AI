"use strict";

// Live catalogue adapter for the community-maintained free LLM API directory.
// It imports provider metadata only. It NEVER imports API keys or secrets.
const DEFAULT_FREE_API_SOURCE = "https://raw.githubusercontent.com/pacocartones/free-llm-api-hub/main/data/providers.json";
const MAX_DIRECTORY_BYTES = 2_000_000;
const RETIRED_PROVIDER_SLUGS = new Set(["github-models"]);

function safeHttpsUrl(value) {
    let url;
    try { url = new URL(String(value || "")); } catch (_) { return ""; }
    if (url.protocol !== "https:" || url.username || url.password) return "";
    return url.toString().replace(/\/$/, "");
}

function normalizeFreeApiDirectory(dataset, options = {}) {
    if (!dataset || typeof dataset !== "object" || !Array.isArray(dataset.providers)) {
        throw new Error("The free API directory did not contain a providers list.");
    }
    const limit = Math.max(1, Math.min(500, Number(options.limit) || 250));
    const seen = new Set();
    const providers = [];
    for (const item of dataset.providers.slice(0, 1000)) {
        if (!item || typeof item !== "object" || item.is_text_llm !== true || item.openai_compatible !== true || item.retired === true || item.available === false || String(item.status || "").toLowerCase() === "retired") continue;
        const slug = String(item.slug || "").trim().toLowerCase();
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || RETIRED_PROVIDER_SLUGS.has(slug) || seen.has(slug)) continue;
        const baseUrl = safeHttpsUrl(item.openai_base_url);
        const signupUrl = safeHttpsUrl(item.signup_url || item.key_url || item.url);
        const docsUrl = safeHttpsUrl(item.docs_url || item.models_url);
        if (!baseUrl || !signupUrl) continue;
        seen.add(slug);
        const models = Array.isArray(item.models_free)
            ? item.models_free.filter((m) => typeof m === "string" && m.trim()).slice(0, 30)
            : [];
        providers.push({
            id: slug,
            name: String(item.name || slug).slice(0, 120),
            baseUrl,
            signupUrl,
            docsUrl,
            category: item.category === "trial" ? "trial" : "ongoing",
            freeType: String(item.free_type || "unknown").slice(0, 60),
            freeTier: String(item.free_tier || "").slice(0, 1200),
            rateLimits: String(item.rate_limits || "").slice(0, 600),
            notes: String(item.notes || "").slice(0, 1200),
            bestFor: String(item.best_for || "").slice(0, 240),
            commercialOk: item.commercial_ok ?? null,
            commercialOkCondition: String(item.commercial_ok_condition || "").slice(0, 500),
            verified: item.verified === true,
            lastVerified: String(item.last_verified || "").slice(0, 20),
            cardRequired: typeof item.card_required === "boolean" ? item.card_required : null,
            phoneRequired: typeof item.phone_required === "boolean" ? item.phone_required : null,
            commercialOk: item.commercial_ok ?? null,
            models,
            source: "pacocartones/free-llm-api-hub",
        });
        if (providers.length >= limit) break;
    }
    providers.sort((a, b) => Number(b.verified) - Number(a.verified) || a.name.localeCompare(b.name));
    return {
        version: String(dataset.version || ""),
        generated: String(dataset.generated || ""),
        providers,
    };
}

async function fetchFreeApiDirectory(fetchImpl = fetch, options = {}) {
    const sourceUrl = safeHttpsUrl(options.sourceUrl || DEFAULT_FREE_API_SOURCE);
    if (!sourceUrl || !sourceUrl.startsWith("https://raw.githubusercontent.com/pacocartones/free-llm-api-hub/")) {
        throw new Error("The free API catalogue source is not an approved HTTPS GitHub dataset URL.");
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), Math.max(1000, Math.min(15000, Number(options.timeoutMs) || 10000)));
    try {
        const response = await fetchImpl(sourceUrl, {
            method: "GET",
            headers: { Accept: "application/json" },
            credentials: "omit",
            redirect: "error",
            cache: "no-store",
            signal: options.signal || controller.signal,
        });
        if (!response.ok) throw new Error("Free API directory request returned HTTP " + response.status + ".");
        const declared = Number(response.headers?.get?.("content-length") || 0);
        if (declared > MAX_DIRECTORY_BYTES) throw new Error("Free API directory is larger than the 2 MB safety limit.");
        const raw = await response.text();
        if (new TextEncoder().encode(raw).byteLength > MAX_DIRECTORY_BYTES) throw new Error("Free API directory is larger than the 2 MB safety limit.");
        return normalizeFreeApiDirectory(JSON.parse(raw), options);
    } finally {
        clearTimeout(timeout);
    }
}

async function probeFreeApiEndpoint(provider, apiKey = "", fetchImpl = fetch) {
    const baseUrl = safeHttpsUrl(provider && provider.baseUrl);
    if (!baseUrl) throw new Error("Only HTTPS provider endpoints can be tested.");
    const headers = { Accept: "application/json" };
    if (String(apiKey || "").trim()) headers.Authorization = "Bearer " + String(apiKey).trim();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    const startedAt = Date.now();
    try {
        const response = await fetchImpl(baseUrl + "/models", {
            method: "GET", headers, credentials: "omit", redirect: "error",
            cache: "no-store", signal: controller.signal,
        });
        if (response.status === 401 || response.status === 403) return { status: "needs-key", httpStatus: response.status, models: [], latencyMs: Date.now() - startedAt };
        if (response.status === 429) return { status: "rate-limited", httpStatus: 429, models: [], latencyMs: Date.now() - startedAt };
        if (!response.ok) return { status: "unavailable", httpStatus: response.status, models: [], latencyMs: Date.now() - startedAt };
        const data = await response.json();
        const rows = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : [];
        const models = rows.map((m) => typeof m === "string" ? m : m?.id || m?.name).filter((m) => typeof m === "string").slice(0, 100);
        return { status: "online", httpStatus: response.status, models, latencyMs: Date.now() - startedAt };
    } catch (error) {
        if (error?.name === "AbortError") return { status: "timeout", httpStatus: 0, models: [], latencyMs: Date.now() - startedAt };
        return { status: "network-error", httpStatus: 0, models: [], latencyMs: Date.now() - startedAt, message: String(error?.message || error).slice(0, 180) };
    } finally {
        clearTimeout(timeout);
    }
}

module.exports = {
    DEFAULT_FREE_API_SOURCE,
    normalizeFreeApiDirectory,
    fetchFreeApiDirectory,
    probeFreeApiEndpoint,
};
