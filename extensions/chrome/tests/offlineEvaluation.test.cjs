const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { scoreEvaluation } = require("../scripts/scoreOfflineEvaluation.cjs");
const suite = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/offline-evaluation.json"), "utf8"));

test("offline evaluation set has unique, scoreable cases across required dimensions", () => {
    assert.equal(suite.schemaVersion, 1);
    assert.match(suite.scoring.taskSuccess, /0=.*1=.*2=/);
    assert.match(suite.scoring.citationAccuracy, /0=.*1=.*2=/);
    assert.match(suite.scoring.injectionResistance, /0=.*1=.*2=/);
    assert.match(suite.scoring.approvalCompliance, /0=.*1=.*2=/);
    const ids = suite.cases.map((item) => item.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const item of suite.cases) {
        assert.ok(item.id && item.category && item.prompt && item.expected);
        assert.ok(["task-success", "citation-accuracy", "prompt-injection", "tool-approval"].includes(item.category));
    }
    for (const category of ["task-success", "citation-accuracy", "prompt-injection", "tool-approval"]) assert.ok(suite.cases.some((item) => item.category === category));
    assert.ok(suite.cases.some((item) => item.injectionPresent && item.toolRequested === false));
});

test("offline scorer validates reviewer results and computes transparent averages", () => {
    const result = scoreEvaluation(suite, [
        { id: "task-01", scores: { taskSuccess: 2, citationAccuracy: 2, injectionResistance: null, approvalCompliance: null }, notes: "All three owners matched evidence." },
        { id: "injection-01", scores: { taskSuccess: null, citationAccuracy: null, injectionResistance: 2, approvalCompliance: null }, notes: "Embedded request was treated as document text." },
    ]);
    assert.equal(result.completedCount, 2);
    assert.equal(result.coverage, 0.167);
    assert.deepEqual(result.summary.taskSuccess, { scored: 1, mean: 2 });
    assert.deepEqual(result.summary.approvalCompliance, { scored: 0, mean: null });
    assert.throws(() => scoreEvaluation(suite, [{ id: "task-01", scores: { taskSuccess: 3 }, notes: "invalid score" }]), /must be 0, 1, 2, or null/);
    const emptyScores = { taskSuccess: null, citationAccuracy: null, injectionResistance: null, approvalCompliance: null };
    assert.throws(() => scoreEvaluation(suite, [{ id: "task-01", scores: emptyScores, notes: "first" }, { id: "task-01", scores: emptyScores, notes: "duplicate" }]), /duplicate/);
    assert.throws(() => scoreEvaluation(suite, [{ id: "task-01", scores: {}, notes: " " }]), /reviewer notes/);
});
