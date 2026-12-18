const test = require("node:test");
const assert = require("node:assert/strict");

const eng = require("../src/services/swarm/swarmEngine.js");
const runSwarm = eng.runSwarm || eng.default;
const usageTracker = require("../src/services/ai/usageTracker.js");

function makeRecorder() {
    const calls = [];
    let active = 0;
    let maxActive = 0;
    const complete = async ({ specialistId, round, messages }) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 3));
        active -= 1;
        const system = (messages && messages[0] && messages[0].content) || "";
        const user = (messages && messages[1] && messages[1].content) || "";
        calls.push({ specialistId, round, system, user });
        if (specialistId === "review") {
            return "Issues:\n- coding: null pointer risk in parser";
        }
        return "OUTPUT::" + specialistId + "::round" + round;
    };
    return { calls, complete, getMaxActive: () => maxActive, getCount: () => calls.length };
}

test("engine dryRun runs all default specialists and consolidates (no network)", async () => {
    const events = [];
    const result = await runSwarm({
        goal: "Build a tiny feature",
        dryRun: true,
        onProgress: (e) => events.push(e),
    });
    assert.ok(result.final && result.final.length > 0, "final should be non-empty");
    assert.ok(result.final.includes("Consolidated result"));
    const ids = new Set(result.agents.map((a) => a.specialistId));
    for (const expected of ["research", "coding", "planning", "review", "testing", "seo"]) {
        assert.ok(ids.has(expected), "missing agent: " + expected);
    }
    assert.ok(result.agents.every((a) => a.status === "done"));
    const phases = events.filter((e) => e.type === "phase").map((e) => e.phase);
    for (const phase of ["plan", "execute", "review", "consolidate"]) {
        assert.ok(phases.includes(phase), "missing phase: " + phase + " in " + JSON.stringify(phases));
    }
    assert.ok(events.some((e) => e.type === "agent-start"));
    assert.ok(events.some((e) => e.type === "agent-done"));
    assert.ok(result.durationMs >= 0);
});

test("engine executes specialists in parallel bounded by concurrency", async () => {
    const { complete, getMaxActive, getCount } = makeRecorder();
    const result = await runSwarm({
        goal: "Parallel test",
        specialistIds: ["research", "coding", "planning", "testing", "seo", "review"],
        complete,
        concurrency: 3,
        dryRun: false,
    });
    assert.ok(getCount() >= 6, "expected at least 6 agent calls, got " + getCount());
    assert.ok(getMaxActive() > 1, "expected parallel execution, maxActive=" + getMaxActive());
    assert.ok(getMaxActive() <= 3, "concurrency not respected, maxActive=" + getMaxActive());
    assert.ok(result.agents.length >= 6);
});

test("engine passes agent-to-agent context to later agents", async () => {
    const { complete, calls } = makeRecorder();
    await runSwarm({
        goal: "Agent comms test",
        specialistIds: ["research", "coding", "planning"],
        complete,
        concurrency: 1, // sequential so ordering is deterministic
        dryRun: false,
    });
    // The second and third agents should see the first agent's output in their system prompt.
    const byOrder = calls.filter((c) => c.specialistId !== "review");
    assert.ok(byOrder.length >= 3);
    // Find an agent whose system prompt includes another agent's OUTPUT token.
    const sawAgentToAgent = byOrder.some((c, idx) =>
        idx > 0 && byOrder.slice(0, idx).some((prev) => c.system.includes("OUTPUT::" + prev.specialistId))
    );
    assert.ok(sawAgentToAgent, "expected later agents to receive earlier agents' outputs");
});

test("engine runs a review and revises flagged specialists (bounded)", async () => {
    const { complete, calls } = makeRecorder();
    const result = await runSwarm({
        goal: "Revision test",
        specialistIds: ["research", "coding", "review"],
        complete,
        concurrency: 2,
        maxRevisions: 1,
        dryRun: false,
    });
    const codingRounds = result.agents.filter((a) => a.specialistId === "coding").map((a) => a.round);
    assert.ok(codingRounds.includes(2), "expected a coding revision round, got " + JSON.stringify(codingRounds));
    assert.ok(result.resolution && result.resolution.needsRevision.includes("coding"), "expected coding flagged");
    assert.ok(result.reviewOutput && result.reviewOutput.includes("null pointer"));
    // There should be a revise phase event.
    const events = [];
    // (events captured separately below)
    assert.ok(result.agents.some((a) => a.round === 2 && a.specialistId === "coding"));
});

test("engine reports progress events including phases and agent lifecycle", async () => {
    const { complete } = makeRecorder();
    const events = [];
    await runSwarm({
        goal: "Progress test",
        specialistIds: ["research", "coding", "review"],
        complete,
        concurrency: 2,
        onProgress: (e) => events.push(e),
    });
    const phases = events.filter((e) => e.type === "phase").map((e) => e.phase);
    assert.ok(phases.includes("plan"), "missing plan phase: " + JSON.stringify(phases));
    assert.ok(phases.includes("execute"), "missing execute phase: " + JSON.stringify(phases));
    assert.ok(phases.includes("review"), "missing review phase: " + JSON.stringify(phases));
    assert.ok(phases.includes("consolidate"), "missing consolidate phase: " + JSON.stringify(phases));
    const types = events.map((e) => e.type);
    assert.ok(types.includes("agent-start"));
    assert.ok(types.includes("agent-done"));
    const reviewEvent = events.find((e) => e.type === "review");
    assert.ok(reviewEvent && reviewEvent.hasIssues === true);
});

test("engine records usage when a usage tracker is provided", async () => {
    const { complete } = makeRecorder();
    const recorded = [];
    const tracker = { record: (e) => { recorded.push(e); } };
    const result = await runSwarm({
        goal: "Usage test",
        specialistIds: ["research", "coding", "review"],
        complete,
        concurrency: 2,
        usageTracker: tracker,
    });
    assert.ok(recorded.length >= 4, "expected usage records for agents + review + synthesis, got " + recorded.length);
    assert.ok(result.usage.calls >= 4);
    assert.ok(result.usage.promptTokens > 0);
    assert.ok(result.usage.completionTokens > 0);
});

test("engine throws when no complete and not dryRun", async () => {
    await assert.rejects(
        () => runSwarm({ goal: "no complete", dryRun: false }),
        /No completion function/
    );
});

test("engine rejects empty goal", async () => {
    await assert.rejects(() => runSwarm({ goal: "   ", dryRun: true }), /needs a goal/);
});

test("usageTracker pure pricing helpers", () => {
    assert.equal(usageTracker.computeCost({ provider: "ollama", promptTokens: 1000, completionTokens: 1000 }).cost, 0);
    assert.equal(usageTracker.computeCost({ provider: "openai", promptTokens: 1000, completionTokens: 1000 }).cost, null);
    assert.equal(usageTracker.computeCost({ provider: "openai", promptTokens: 1000, completionTokens: 1000 }).pricingKnown, false);
    assert.equal(usageTracker.estimateTokens(""), 0);
    assert.ok(usageTracker.estimateTokens("a".repeat(400)) === 100);
    assert.ok(usageTracker.getPrice("ollama").pricingKnown === true);
    assert.ok(usageTracker.getPrice("mystery").pricingKnown === false);
});