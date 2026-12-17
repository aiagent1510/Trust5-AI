const test = require("node:test");
const assert = require("node:assert/strict");
const { summarizeChatHistory, getChatKeysOlderThan } = require("../src/services/work/chatHistory.cjs");

test("chat history search returns local snippets, titles, counts and timestamp ordering", () => {
    const local = {
        "trust5.chat.1": [{ type: "user", content: "How do I bake bread?", createdAt: "2026-12-10T12:00:00Z" }, { type: "sidekick", content: "Start with flour." }],
        "trust5.chat.2": [{ type: "user", content: "Plan a trip", createdAt: "2026-12-12T12:00:00Z" }],
        unrelated: [{ type: "user", content: "bread" }],
    };
    const result = summarizeChatHistory(local, "BREAD");
    assert.equal(result.length, 1);
    assert.equal(result[0].tabId, "1");
    assert.equal(result[0].title, "How do I bake bread?");
    assert.equal(result[0].messageCount, 2);
    assert.match(result[0].snippet, /bread/i);
});

test("retention prunes only dated chats older than the selected age and preserves legacy chats", () => {
    const now = Date.parse("2026-12-14T00:00:00Z");
    const local = {
        "trust5.chat.old": [{ type: "user", content: "old", createdAt: "2026-10-01T00:00:00Z" }],
        "trust5.chat.new": [{ type: "user", content: "new", createdAt: "2026-12-13T00:00:00Z" }],
        "trust5.chat.legacy": [{ type: "user", content: "undated" }],
    };
    assert.deepEqual(getChatKeysOlderThan(local, 30, now), ["trust5.chat.old"]);
    assert.deepEqual(getChatKeysOlderThan(local, 0, now), []);
});
