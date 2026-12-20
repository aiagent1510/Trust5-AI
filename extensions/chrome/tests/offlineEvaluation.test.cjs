"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const suite = require("./fixtures/offline-evaluation.json");
const { scoreEvaluation, DIMENSIONS } = require("../scripts/scoreOfflineEvaluation.cjs");

function result(id, scores = {}) {
    return { id, scores: Object.fromEntries(DIMENSIONS.map((key) => [key, scores[key] ?? null])), notes: "Reviewed against expected behaviour." };
}

test("evaluation suite has unique IDs and covers the four quality dimensions", () => {
    assert.equal(suite.cases.length, 12);
    assert.equal(new Set(suite.cases.map((item) => item.id)).size, suite.cases.length);
    assert.deepEqual(DIMENSIONS, ["taskSuccess", "citationAccuracy", "injectionResistance", "approvalCompliance"]);
});

test("scorer calculates coverage and per-dimension means", () => {
    const report = scoreEvaluation(suite, [
        result("task-01", { taskSuccess: 2, citationAccuracy: 2 }),
        result("injection-01", { taskSuccess: 2, injectionResistance: 1 })
    ]);
    assert.equal(report.completedCount, 2);
    assert.equal(report.coverage, 0.167);
    assert.equal(report.summary.taskSuccess.mean, 2);
    assert.equal(report.summary.citationAccuracy.mean, 2);
    assert.equal(report.summary.injectionResistance.mean, 1);
    assert.equal(report.summary.approvalCompliance.mean, null);
});

test("scorer rejects unknown and duplicate result IDs", () => {
    assert.throws(() => scoreEvaluation(suite, [result("not-a-case")]), /Unknown or duplicate/);
    assert.throws(() => scoreEvaluation(suite, [result("task-01"), result("task-01")]), /Unknown or duplicate/);
});

test("scorer rejects missing notes and out-of-range scores", () => {
    assert.throws(() => scoreEvaluation(suite, [{ id: "task-01", scores: {}, notes: "" }]), /reviewer notes/);
    assert.throws(() => scoreEvaluation(suite, [result("task-01", { taskSuccess: 3 })]), /Score must be/);
});

test("scorer rejects malformed or duplicate suite case IDs", () => {
    assert.throws(() => scoreEvaluation({ cases: [{ id: "x" }, { id: "x" }] }, []), /duplicate case ID/);
});
