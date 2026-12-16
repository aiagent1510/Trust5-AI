const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeGoalText, formatGoalDirective, goalProgressSummary } = require("../src/services/goal/goalUtils.cjs");

test("goal text is trimmed, bounded and falsy when empty", () => {
    assert.equal(normalizeGoalText("  Ship Trust5 v1  "), "Ship Trust5 v1");
    assert.equal(normalizeGoalText(null), "");
    assert.equal(normalizeGoalText("   "), "");
    assert.equal(normalizeGoalText("x".repeat(3000)).length, 2000);
});

test("goal directive formats only when a goal exists", () => {
    assert.equal(formatGoalDirective(""), "");
    const directive = formatGoalDirective("Rebrand the assistant as Trust5");
    assert.match(directive, /CURRENT GOAL/);
    assert.match(directive, /Rebrand the assistant as Trust5/);
});

test("goal summaries stay short and count messages", () => {
    const summary = goalProgressSummary("Find and close every P0 stability bug in the Trust5 release, re-verify the webpack build and the full extension test suite, then prepare the release notes before Friday stand-up", 7);
    assert.match(summary, /Goal in progress: Find and close every P0/);
    assert.match(summary, /…/);
    assert.match(summary, /7 messages so far/);
    assert.equal(goalProgressSummary("", 7), "");
});
