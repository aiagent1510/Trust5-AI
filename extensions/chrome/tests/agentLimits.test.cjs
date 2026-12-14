const test = require("node:test");
const assert = require("node:assert/strict");
const {
    AGENT_MAX_STEPS_DEFAULT,
    AGENT_MAX_STEPS_MIN,
    AGENT_MAX_STEPS_MAX,
    normalizeAgentMaxSteps,
    describeIterationLimit,
} = require("../src/utils/agentLimits.cjs");

test("agent step limit falls back to the default for missing or invalid values", () => {
    assert.equal(normalizeAgentMaxSteps(undefined), AGENT_MAX_STEPS_DEFAULT);
    assert.equal(normalizeAgentMaxSteps(null), AGENT_MAX_STEPS_DEFAULT);
    assert.equal(normalizeAgentMaxSteps("not-a-number"), AGENT_MAX_STEPS_DEFAULT);
    assert.equal(normalizeAgentMaxSteps(Number.NaN), AGENT_MAX_STEPS_DEFAULT);
    assert.equal(normalizeAgentMaxSteps(0), AGENT_MAX_STEPS_DEFAULT, "zero must not disable the safety limit");
    assert.equal(normalizeAgentMaxSteps(-25), AGENT_MAX_STEPS_DEFAULT);
});

test("agent step limit accepts valid configured values", () => {
    assert.equal(normalizeAgentMaxSteps(1), 1);
    assert.equal(normalizeAgentMaxSteps(50), 50);
    assert.equal(normalizeAgentMaxSteps(500), 500);
    assert.equal(normalizeAgentMaxSteps("120"), 120, "numeric strings from storage are accepted");
    assert.equal(normalizeAgentMaxSteps(12.9), 12, "fractional values are floored");
});

test("agent step limit is clamped to the supported range", () => {
    assert.equal(normalizeAgentMaxSteps(99999), AGENT_MAX_STEPS_MAX);
    assert.equal(normalizeAgentMaxSteps(1000), AGENT_MAX_STEPS_MAX);
    assert.ok(AGENT_MAX_STEPS_MIN >= 1 && AGENT_MAX_STEPS_DEFAULT >= AGENT_MAX_STEPS_MIN);
});

test("iteration limit message names the effective limit and the settings section", () => {
    const message = describeIterationLimit(50);
    assert.ok(message.includes("50"));
    assert.ok(message.includes("safety limit"));
    assert.ok(message.includes("Trust5 settings"));
    assert.ok(message.length > 80, "the message explains what the user can do, not just that it stopped");
});
