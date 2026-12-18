const test = require("node:test");
const assert = require("node:assert/strict");
const {
    SPECIALISTS,
    SPECIALIST_MAP,
    normalizeSpecialistIds,
    buildSwarmPlan,
    parseManagerPlan,
    buildAgentPrompt,
    digestAgentOutputs,
    resolveConflicts,
    consolidateResults,
    estimateCost,
    estimateTokens,
    buildSharedContext,
} = require("../src/services/swarm/swarmUtils.cjs");

test("exposes all expected specialists with ids", () => {
    const ids = SPECIALISTS.map((s) => s.id);
    for (const expected of ["manager", "research", "coding", "planning", "review", "testing", "seo"]) {
        assert.ok(SPECIALIST_MAP[expected], "missing specialist: " + expected);
        assert.ok(ids.includes(expected));
    }
});

test("normalizeSpecialistIds filters unknown and dedupes while keeping order", () => {
    const out = normalizeSpecialistIds(["coding", "bogus", "coding", "research"]);
    assert.deepEqual(out, ["coding", "research"]);
    assert.deepEqual(normalizeSpecialistIds([]), ["manager", "research", "coding", "planning", "review", "testing", "seo"]);
});

test("buildSwarmPlan produces subtasks for requested specialists and manager fallback", () => {
    const plan = buildSwarmPlan({ goal: "Build a feature", specialistIds: ["research", "coding", "review"] });
    const covered = plan.subtasks.map((t) => t.specialistId);
    assert.ok(covered.includes("research"));
    assert.ok(covered.includes("coding"));
    assert.ok(covered.includes("review"));
    // reviewer and coder should be present; manager may be absent if not requested
    assert.ok(plan.subtasks.every((t) => SPECIALIST_MAP[t.specialistId]));
});

test("parseManagerPlan parses 'id: task' lines and strips bullets/numbers", () => {
    const text = [
        "research: gather sources",
        "- coding: write the parser",
        "2. planning: outline milestones",
        "review: check for bugs",
        "bogusid: should be ignored",
    ].join("\n");
    const parsed = parseManagerPlan(text, ["research", "coding", "planning", "review"]);
    assert.ok(parsed);
    const ids = parsed.map((t) => t.specialistId);
    assert.deepEqual(ids, ["research", "coding", "planning", "review"]);
    assert.ok(parsed.find((t) => t.specialistId === "coding").prompt.includes("parser"));
});

test("parseManagerPlan returns null when no valid subtasks", () => {
    assert.equal(parseManagerPlan("just prose, no structure"), null);
    assert.equal(parseManagerPlan("", ["research"]), null);
});

test("buildAgentPrompt includes subtask, shared context and prior digest", () => {
    const prompt = buildAgentPrompt({
        specialist: { instructions: "You are Research." },
        subtask: { prompt: "Do the thing" },
        sharedContext: "GOAL HERE",
        priorDigest: "PREVIOUS OUTPUT",
        round: 2,
    });
    assert.ok(prompt.includes("You are Research."));
    assert.ok(prompt.includes("Do the thing"));
    assert.ok(prompt.includes("GOAL HERE"));
    assert.ok(prompt.includes("PREVIOUS OUTPUT"));
    assert.ok(prompt.includes("revision round 2"));
});

test("digestAgentOutputs only includes completed non-empty outputs", () => {
    const digest = digestAgentOutputs([
        { specialistName: "Coding", subtask: "x", status: "done", output: "code here" },
        { specialistName: "Bad", status: "error", output: "boom" },
        { specialistName: "Empty", status: "done", output: "   " },
    ]);
    assert.ok(digest.includes("Coding"));
    assert.ok(digest.includes("code here"));
    assert.ok(!digest.includes("boom"));
    assert.ok(!digest.includes("Empty"));
});

test("resolveConflicts flags flagged specialists and detects clean review", () => {
    const res = resolveConflicts({
        agentOutputs: [],
        reviewOutput: "- coding: null pointer risk\n- testing: no edge cases",
    });
    assert.ok(res.hasIssues);
    assert.ok(res.needsRevision.includes("coding"));
    assert.ok(res.needsRevision.includes("testing"));

    const clean = resolveConflicts({ agentOutputs: [], reviewOutput: "No material issues" });
    assert.ok(clean.clean);
    assert.equal(clean.hasIssues, false);
});

test("consolidateResults includes specialist outputs and review when present", () => {
    const out = consolidateResults({
        goal: "Build X",
        agentOutputs: [
            { specialistId: "coding", specialistName: "Coding", subtask: "write code", status: "done", output: "print('hi')" },
        ],
        reviewOutput: "No material issues",
        resolution: { hasIssues: false, issues: [], needsRevision: [], clean: true },
    });
    assert.ok(out.includes("Consolidated result"));
    assert.ok(out.includes("Coding"));
    assert.ok(out.includes("print('hi')"));
});

test("estimateCost returns null for unknown pricing and 0 for local", () => {
    assert.equal(estimateCost({ provider: "ollama", promptTokens: 1000, completionTokens: 500, inputPerM: 0, outputPerM: 0, pricingKnown: true }).cost, 0);
    const unknown = estimateCost({ promptTokens: 1000, completionTokens: 500, pricingKnown: false });
    assert.equal(unknown.cost, null);
    const paid = estimateCost({ promptTokens: 1000000, completionTokens: 1000000, inputPerM: 5, outputPerM: 15, pricingKnown: true });
    assert.ok(Math.abs(paid.cost - 20) < 1e-9); // 1M*5/1M + 1M*15/1M
});

test("estimateTokens scales with length", () => {
    assert.equal(estimateTokens(""), 0);
    assert.ok(estimateTokens("a".repeat(400)) >= 100);
    assert.ok(estimateTokens("x".repeat(400)) === 100);
});

test("buildSharedContext sections appear in order", () => {
    const ctx = buildSharedContext({ goal: "G", projectContext: "P", extraContext: "E", systemPrompt: "S" });
    const iSystem = ctx.indexOf("SYSTEM INSTRUCTIONS");
    const iGoal = ctx.indexOf("USER GOAL");
    const iProject = ctx.indexOf("PROJECT CONTEXT");
    const iExtra = ctx.indexOf("ADDITIONAL CONTEXT");
    assert.ok(iSystem < iGoal && iGoal < iProject && iProject < iExtra, "sections out of order: " + [iSystem, iGoal, iProject, iExtra]);
    assert.ok(ctx.includes("G") && ctx.includes("P") && ctx.includes("E") && ctx.includes("S"));
});