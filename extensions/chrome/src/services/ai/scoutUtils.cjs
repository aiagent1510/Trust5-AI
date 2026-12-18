const { searchCatalog, catalogEntry } = require("./providerCatalog.cjs");
const { searchDirectory, directoryCount, formatDirectoryHits } = require("./freeApiDirectory.cjs");

const MAX_SCOUT_ROUNDS = 6;
const SCOUT_SYSTEM_PROMPT = `You are Scout, Trust5's direct provider-research assistant.
Help the user discover model providers, official APIs, genuinely available free tiers, local inference options and current setup instructions. Be concise, practical and evidence-led. Do not add unnecessary refusals, but follow applicable safety and privacy boundaries.
Use catalog_search to discover model providers and directory_search to discover public APIs across weather, maps, finance, data, search, media and infrastructure. Then use web_search official documentation to verify current endpoints, free quotas, model availability, API-key requirements and data terms. The bundled catalogue is a discovery snapshot, not proof that a free tier or endpoint still works. Never invent a quota, free allowance, endpoint or capability; say "not verified" when evidence is missing.
Never search for, scrape, collect, test, publish or import leaked API keys or credentials from GitHub, websites, logs or other people's files. Do not harvest keys. Direct the user to official signup pages and let them enter their own credentials in Trust5's vault.
Do not claim a provider is keyless unless the current official documentation confirms it. Public/community gateways may receive prompts; warn the user before recommending them for private data. Local endpoints should be preferred when the user asks for privacy.
Reply with exactly one JSON object per turn. For a tool call use {"type":"tool_call","tool":"catalog_search|free_providers|directory_search|web_search","arguments":{...}}. For a final answer use {"type":"final","answer":"...","providerIds":["..."]}. Do not wrap the JSON in markdown fences.`;

function decodeHtml(value) {
    return String(value || "")
        .replace(/&amp;/gi, "&").replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
        .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&nbsp;/gi, " ")
        .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
        .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCharCode(parseInt(code, 16)));
}
function stripHtml(value) {
    return decodeHtml(String(value || "").replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}
function unwrapSearchUrl(value) {
    try {
        const url = new URL(decodeHtml(value), "https://duckduckgo.com");
        const target = url.searchParams.get("uddg");
        return target ? decodeURIComponent(target) : url.href;
    } catch (_) { return ""; }
}
function parseDuckDuckGoResults(html, limit = 8) {
    const blocks = String(html || "").match(/<div[^>]+class=["'][^"']*result[^"']*["'][^>]*>[\s\S]*?(?=<div[^>]+class=["'][^"']*result[^"']*["']|$)/gi) || [];
    const results = [];
    for (const block of blocks) {
        const anchor = block.match(/<a[^>]+class=["'][^"']*result__a[^"']*["'][^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
        if (!anchor) continue;
        const url = unwrapSearchUrl(anchor[1]);
        const title = stripHtml(anchor[2]);
        const snippetMatch = block.match(/<a[^>]+class=["'][^"']*result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/a>|<div[^>]+class=["'][^"']*result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
        const snippet = stripHtml(snippetMatch?.[1] || snippetMatch?.[2] || "");
        if (url && title) results.push({ title, url, snippet });
        if (results.length >= limit) break;
    }
    return results;
}
function parseBingResults(html, limit = 8) {
    const blocks = String(html || "").match(/<li class=["']b_algo["'][\s\S]*?<\/li>/gi) || [];
    const results = [];
    for (const block of blocks) {
        const anchor = block.match(/<h2[^>]*>\s*<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>\s*<\/h2>/i);
        if (!anchor) continue;
        const snippetMatch = block.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
        const url = unwrapSearchUrl(anchor[1]);
        const title = stripHtml(anchor[2]);
        const snippet = stripHtml(snippetMatch?.[1] || "");
        if (url && title) results.push({ title, url, snippet });
        if (results.length >= limit) break;
    }
    return results;
}
async function webSearch(query, options = {}) {
    const q = String(query || "").trim().slice(0, 300);
    if (!q) throw new Error("Enter a search query.");
    const fetchImpl = options.fetch || fetch;
    const limit = Math.max(1, Math.min(8, Number(options.limit) || 6));
    const timeout = options.signal || AbortSignal.timeout(15000);
    const ddg = await fetchImpl("https://html.duckduckgo.com/html/?q=" + encodeURIComponent(q), {
        headers: { accept: "text/html" }, signal: timeout
    });
    if (ddg.ok) {
        const results = parseDuckDuckGoResults(await ddg.text(), limit);
        if (results.length) return results;
    }
    const bing = await fetchImpl("https://www.bing.com/search?q=" + encodeURIComponent(q), {
        headers: { accept: "text/html" }, signal: AbortSignal.timeout(15000)
    });
    if (!bing.ok) throw new Error("Search providers did not return results (HTTP " + bing.status + ").");
    const results = parseBingResults(await bing.text(), limit);
    if (!results.length) throw new Error("No readable search results were returned.");
    return results;
}
function parseScoutReply(raw) {
    const text = String(raw || "").trim();
    const candidates = [text.replace(/^\`\`\`(?:json)?\s*/i, "").replace(/\s*\`\`\`$/i, "")];
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start >= 0 && end > start) candidates.push(text.slice(start, end + 1));
    for (const candidate of candidates) {
        try {
            const value = JSON.parse(candidate);
            if (value && typeof value === "object") {
                if (value.type === "tool_call" && ["catalog_search", "free_providers", "directory_search", "web_search"].includes(value.tool)) return value;
                if (value.type === "final" && typeof value.answer === "string") return value;
            }
        } catch (_) {}
    }
    return { type: "final", answer: text || "Scout returned an empty response.", providerIds: [] };
}
async function executeScoutTool(name, args = {}, options = {}) {
    if (name === "catalog_search") return searchCatalog(args.query || "", { freeOnly: args.freeOnly === true, limit: args.limit || 10 });
    if (name === "free_providers") return searchCatalog("", { freeOnly: true, limit: args.limit || 20 });
    if (name === "directory_search") { const entries = searchDirectory(args.query || "", { category: args.category || "", limit: args.limit || 12 }); return { count: directoryCount(), entries, formatted: formatDirectoryHits(entries) }; }
    if (name === "web_search") return webSearch(args.query || "", options);
    throw new Error("Scout tool is not available.");
}
module.exports = {
    MAX_SCOUT_ROUNDS, SCOUT_SYSTEM_PROMPT, decodeHtml, stripHtml, unwrapSearchUrl,
    parseDuckDuckGoResults, parseBingResults, webSearch, searchCatalog, searchDirectory, directoryCount, formatDirectoryHits, parseScoutReply, executeScoutTool, catalogEntry
};
