"use strict";

// Metadata-only catalogue adapter. Provider endpoints are suggestions, never
// trusted automatically; users must add, review, and explicitly test a profile.
const DEFAULT_FREE_API_SOURCE = "https://raw.githubusercontent.com/pacocartones/free-llm-api-hub/main/data/providers.json";
const MAX_DIRECTORY_BYTES = 2_000_000;
const DIRECTORY_ORIGIN = "https://raw.githubusercontent.com";
const SOURCE_PREFIX = DIRECTORY_ORIGIN + "/pacocartones/free-llm-api-hub/";
const RETIRED_PROVIDER_SLUGS = new Set(["github-models"]);

function safeHttpsUrl(value) {
    let url;
    try { url = new URL(String(value || "")); } catch (_) { return ""; }
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return "";
    return url.toString().replace(/\/$/, "");
}

function normalizeFreeApiDirectory(dataset, options = {}) {
    if (!dataset || typeof dataset !== "object" || !Array.isArray(dataset.providers)) throw new Error("The free API directory did not contain a providers list.");
    const limit = Math.max(1, Math.min(500, Number(options.limit) || 250));
    const seen = new Set();
    const providers = [];
    for (const item of dataset.providers.slice(0, 1000)) {
        if (!item || typeof item !== "object" || item.is_text_llm !== true || item.openai_compatible !== true || item.retired === true || item.available === false || String(item.status || "").toLowerCase() === "retired") continue;
        const id = String(item.slug || "").trim().toLowerCase();
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) || RETIRED_PROVIDER_SLUGS.has(id) || seen.has(id)) continue;
        const baseUrl = safeHttpsUrl(item.openai_base_url);
        const signupUrl = safeHttpsUrl(item.signup_url || item.key_url || item.url);
        if (!baseUrl || !signupUrl) continue;
        seen.add(id);
        providers.push({
            id,
            name: String(item.name || id).slice(0, 120),
            baseUrl,
            signupUrl,
            docsUrl: safeHttpsUrl(item.docs_url || item.models_url),
            category: item.category === "trial" ? "trial" : "ongoing",
            freeType: String(item.free_type || "unknown").slice(0, 60),
            freeTier: String(item.free_tier || "").slice(0, 1200),
            rateLimits: String(item.rate_limits || "").slice(0, 600),
            notes: String(item.notes || "").slice(0, 1200),
            bestFor: String(item.best_for || "").slice(0, 240),
            commercialOk: typeof item.commercial_ok === "boolean" ? item.commercial_ok : null,
            commercialOkCondition: String(item.commercial_ok_condition || "").slice(0, 500),
            verified: item.verified === true,
            lastVerified: String(item.last_verified || "").slice(0, 20),
            cardRequired: typeof item.card_required === "boolean" ? item.card_required : null,
            phoneRequired: typeof item.phone_required === "boolean" ? item.phone_required : null,
            models: Array.isArray(item.models_free) ? [...new Set(item.models_free.filter((m) => typeof m === "string" && m.trim()).map((m) => m.trim().slice(0, 160)))].slice(0, 30) : [],
            source: "pacocartones/free-llm-api-hub",
        });
        if (providers.length >= limit) break;
    }
    providers.sort((a, b) => Number(b.verified) - Number(a.verified) || a.name.localeCompare(b.name));
    return { version: String(dataset.version || "").slice(0, 80), generated: String(dataset.generated || "").slice(0, 40), providers };
}

async function readLimited(response, maximum) {
    const declared = Number(response.headers?.get?.("content-length") || 0);
    if (declared > maximum) throw new Error("Free API directory is larger than the 2 MB safety limit.");
    if (response.body?.getReader) {
        const reader = response.body.getReader();
        const chunks = [];
        let size = 0;
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > maximum) { await reader.cancel().catch(() => {}); throw new Error("Free API directory is larger than the 2 MB safety limit."); }
            chunks.push(value);
        }
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
        return new TextDecoder().decode(bytes);
    }
    const raw = await response.text();
    if (new TextEncoder().encode(raw).byteLength > maximum) throw new Error("Free API directory is larger than the 2 MB safety limit.");
    return raw;
}

async function fetchFreeApiDirectory(fetchImpl = fetch, options = {}) {
    const sourceUrl = String(options.sourceUrl || DEFAULT_FREE_API_SOURCE);
    if (!sourceUrl.startsWith(SOURCE_PREFIX) || !safeHttpsUrl(sourceUrl)) throw new Error("The free API catalogue source is not an approved HTTPS GitHub dataset URL.");
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), Math.max(1000, Math.min(15000, Number(options.timeoutMs) || 10000)));
    try {
        const response = await fetchImpl(sourceUrl, { method: "GET", headers: { Accept: "application/json" }, credentials: "omit", redirect: "error", cache: "no-store", signal: options.signal || controller.signal });
        if (!response.ok) throw new Error("Free API directory request returned HTTP " + response.status + ".");
        const text = await readLimited(response, MAX_DIRECTORY_BYTES);
        return normalizeFreeApiDirectory(JSON.parse(text), options);
    } finally { clearTimeout(timeout); }
}

module.exports = { DEFAULT_FREE_API_SOURCE, MAX_DIRECTORY_BYTES, normalizeFreeApiDirectory, fetchFreeApiDirectory };
