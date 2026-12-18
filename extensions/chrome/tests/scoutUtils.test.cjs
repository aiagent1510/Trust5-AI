const test = require("node:test");
const assert = require("node:assert/strict");
const {
    parseScoutReply, parseDuckDuckGoResults, parseBingResults, webSearch,
    executeScoutTool, catalogEntry, searchCatalog, SCOUT_SYSTEM_PROMPT
} = require("../src/services/ai/scoutUtils.cjs");

test("Scout accepts structured tool calls and final answers", () => {
    assert.deepEqual(parseScoutReply('{"type":"tool_call","tool":"catalog_search","arguments":{"query":"local"}}'), {
        type: "tool_call", tool: "catalog_search", arguments: { query: "local" }
    });
    assert.equal(parseScoutReply('{"type":"final","answer":"Done","providerIds":["groq"]}').answer, "Done");
    assert.equal(parseScoutReply("A direct answer").answer, "A direct answer");
});

test("Scout provider catalogue marks free tiers as hints and Pollinations as keyed", () => {
    const pollinations = catalogEntry("pollinations");
    assert.ok(pollinations.keyUrl);
    assert.equal(pollinations.baseUrl, "https://gen.pollinations.ai/v1");
    assert.match(pollinations.note, /requires a user API key/);
    assert.match(SCOUT_SYSTEM_PROMPT, /Never search for, scrape, collect, test, publish or import leaked API keys/);
    assert.ok(catalogEntry("ollama").tags.includes("local"));
});

test("DuckDuckGo and Bing result parsers extract safe titles, snippets and URLs", () => {
    const ddg = parseDuckDuckGoResults('<div class="result"><a class="result__a" href="https://example.com/docs">Docs &amp; API</a><a class="result__snippet">Official provider docs</a></div>');
    assert.equal(ddg[0].title, "Docs & API");
    assert.equal(ddg[0].url, "https://example.com/docs");
    assert.equal(ddg[0].snippet, "Official provider docs");
    const bing = parseBingResults('<li class="b_algo"><h2><a href="https://example.org/pricing">Pricing</a></h2><p>Current limits</p></li>');
    assert.equal(bing[0].title, "Pricing");
    assert.equal(bing[0].snippet, "Current limits");
});

test("Scout web search uses keyless DuckDuckGo HTML and returns parsed results", async () => {
    const result = await webSearch("official provider API pricing", {
        fetch: async () => ({
            ok: true,
            text: async () => '<div class="result"><a class="result__a" href="https://example.com/pricing">Pricing</a><div class="result__snippet">Official quota page</div></div>'
        })
    });
    assert.equal(result[0].url, "https://example.com/pricing");
});

test("Scout catalog and free-provider tools return bounded provider records", async () => {
    const candidates = await executeScoutTool("free_providers", { limit: 8 });
    assert.ok(candidates.length <= 8);
    assert.ok(candidates.every((entry) => entry.tags.includes("free") || entry.tags.includes("free-candidate")));
    const local = await executeScoutTool("catalog_search", { query: "local", limit: 5 });
    assert.ok(local.some((entry) => entry.id === "ollama"));
});

test("Scout exposes local catalogue search to the settings panel", () => {
    assert.equal(typeof searchCatalog, "function");
    assert.ok(searchCatalog("ollama", { freeOnly: true }).some((provider) => provider.id === "ollama"));
});
