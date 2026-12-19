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

test("Scout parser recognises directory_search tool calls", () => {
    const parsed = scout.parseScoutReply('{"type":"tool_call","tool":"directory_search","arguments":{"query":"currency"}}');
    assert.equal(parsed.tool, "directory_search");
});
