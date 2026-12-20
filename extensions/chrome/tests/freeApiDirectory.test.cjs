const test = require("node:test");
const assert = require("node:assert/strict");
const directory = require("../src/services/ai/freeApiDirectory.cjs");
const scout = require("../src/services/ai/scoutUtils.cjs");

test("ported Free API Directory has 50+ unique, complete entries", () => {
    const entries = directory.FREE_API_DIRECTORY;
    assert.ok(entries.length >= 50);
    assert.equal(new Set(entries.map((entry) => entry.id)).size, entries.length);
    for (const entry of entries) {
        assert.ok(entry.id && entry.name && entry.category && entry.api && entry.freeWhat);
        assert.ok(Array.isArray(entry.tags));
        assert.match(entry.api, /^https?:\/\//);
        if (entry.signupUrl) assert.match(entry.signupUrl, /^https?:\/\//);
    }
});

test("directory search AND-matches terms and ranks keyless candidates first", () => {
    const hits = directory.searchDirectory("weather keyless");
    assert.ok(hits.length > 0);
    assert.ok(hits.every((entry) => entry.keyless));
    assert.equal(hits[0].keyless, true);
    assert.equal(directory.searchDirectory("weather missing-needle").length, 0);
});

test("directory search supports category filters and bounded result counts", () => {
    const hits = directory.searchDirectory("", { category: "finance", limit: 2 });
    assert.equal(hits.length, 2);
    assert.ok(hits.every((entry) => entry.category === "finance"));
    assert.ok(directory.searchDirectory("", { limit: 1000 }).length <= 60);
});

test("Scout directory tool returns count, entries and a formatted result", async () => {
    const result = await scout.executeScoutTool("directory_search", { query: "weather", limit: 5 });
    assert.equal(result.count, directory.directoryCount());
    assert.ok(result.entries.length > 0);
    assert.match(result.formatted, /DIRECTORY:/);
});

test("Free-LLM catalog adapter accepts bounded OpenAI-compatible metadata without treating it as a guaranteed free quota", () => {
    const catalog = directory.normalizeFreeLlmCatalog({
        name: "Free-LLM catalog", source: "https://free-llm.com", generated_at: "2026-12-10T12:00:00Z",
        providers: [{ slug: "example", name: "Example", openai_compatible: true, openai_base_url: "https://api.example.test/v1", free_tier: "truly_free", signup_requirement: "registration", verified: true, rate_limit: "10 RPM", models: [{ id: "model-a" }, { id: "model-b" }] }]
    }, Date.parse("2026-12-14T00:00:00Z"));
    assert.equal(catalog.providers.length, 1);
    assert.equal(catalog.providers[0].baseUrl, "https://api.example.test/v1");
    assert.equal(catalog.providers[0].openAiCompatible, true);
    assert.match(catalog.providers[0].freeTier, /Listed as ongoing free access/);
    assert.match(catalog.providers[0].notes, /not an endorsement or guarantee/);
});

test("Free-LLM catalog rejects malformed or future-dated feeds and unsafe provider endpoints", () => {
    assert.throws(() => directory.normalizeFreeLlmCatalog({ name: "wrong", providers: [] }), /unsupported catalog format/);
    assert.throws(() => directory.normalizeFreeLlmCatalog({ name: "Free-LLM catalog", providers: [], generated_at: "2026-12-20T00:00:00Z" }, Date.parse("2026-12-14T00:00:00Z")), /future/);
    const catalog = directory.normalizeFreeLlmCatalog({ name: "Free-LLM catalog", providers: [{ slug: "bad", name: "Bad", openai_compatible: true, base_url: "http://attacker.example/v1", models: [] }], generated_at: "2026-12-10T00:00:00Z" }, Date.parse("2026-12-14T00:00:00Z"));
    assert.equal(catalog.providers[0].openAiCompatible, false);
});

test("Free-LLM loader requests the catalog without credentials and reports HTTP errors safely", async () => {
    let requested;
    const result = await directory.fetchFreeApiDirectory({ now: Date.parse("2026-12-14T00:00:00Z"), fetch: async (url, options) => {
        requested = { url, options };
        return { ok: true, headers: { get: () => "20" }, text: async () => JSON.stringify({ name: "Free-LLM catalog", generated_at: "2026-12-10T00:00:00Z", providers: [] }) };
    } });
    assert.equal(requested.url, directory.DEFAULT_FREE_API_SOURCE);
    assert.equal(requested.options.cache, "no-store");
    assert.equal(Object.hasOwn(requested.options, "Authorization"), false);
    assert.equal(result.providers.length, 0);
    await assert.rejects(() => directory.fetchFreeApiDirectory({ fetch: async () => ({ ok: false, status: 503 }) }), /HTTP 503/);
});

test("Scout parser recognises directory_search tool calls", () => {
    const parsed = scout.parseScoutReply('{"type":"tool_call","tool":"directory_search","arguments":{"query":"currency"}}');
    assert.equal(parsed.tool, "directory_search");
});
