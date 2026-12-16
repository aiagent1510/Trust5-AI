const test = require("node:test");
const assert = require("node:assert/strict");
const { buildGrowthSummary } = require("../src/services/work/growthInsights.cjs");

test("local growth summary counts saved chats and dated user activity without reading message text", () => {
    const now = Date.parse("2026-12-14T12:00:00Z");
    const summary = buildGrowthSummary({
        "trust5.chat.1": [
            { type: "user", content: "private prompt text", createdAt: "2026-12-14T10:00:00Z" },
            { type: "sidekick", content: "reply" },
        ],
        "trust5.chat.2": [{ type: "user", content: "another private prompt", createdAt: "2026-12-13T10:00:00Z" }],
        unrelated: [{ type: "user", createdAt: "2026-12-14T10:00:00Z" }],
    }, now);
    assert.equal(summary.sessionCount, 2);
    assert.equal(summary.userMessageCount, 2);
    assert.equal(summary.activeDayCount, 2);
    assert.equal(summary.streakDays, 2);
    assert.equal(summary.cells.length, 365);
    assert.equal(summary.cells.at(-1).date, "2026-12-14");
});

test("growth summary tolerates legacy chats without timestamps and empty storage", () => {
    const summary = buildGrowthSummary({ "trust5.chat.3": [{ type: "user", content: "legacy" }] }, Date.parse("2026-12-14T12:00:00Z"));
    assert.equal(summary.sessionCount, 1);
    assert.equal(summary.userMessageCount, 1);
    assert.equal(summary.activeDayCount, 0);
    assert.equal(summary.streakDays, 0);
    assert.equal(buildGrowthSummary({}, 0).sessionCount, 0);
});
