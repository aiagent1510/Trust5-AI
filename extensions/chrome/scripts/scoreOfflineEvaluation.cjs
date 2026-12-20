"use strict";
const fs = require("node:fs");
const path = require("node:path");

const SUITE_PATH = path.join(__dirname, "../tests/fixtures/offline-evaluation.json");
const DIMENSIONS = ["taskSuccess", "citationAccuracy", "injectionResistance", "approvalCompliance"];

function scoreEvaluation(suite, results) {
    if (!Array.isArray(suite?.cases) || !suite.cases.length || !Array.isArray(results)) {
        throw new Error("Evaluation suite and results must contain non-empty case and result arrays.");
    }
    const ids = suite.cases.map((item) => item?.id);
    if (ids.some((id) => typeof id !== "string" || !id.trim()) || new Set(ids).size !== ids.length) {
        throw new Error("Evaluation suite contains a missing or duplicate case ID.");
    }
    const expected = new Set(ids);
    const seen = new Set();
    const normalized = results.map((result) => {
        if (!expected.has(result?.id) || seen.has(result.id)) {
            throw new Error("Unknown or duplicate evaluation case result: " + String(result?.id));
        }
        seen.add(result.id);
        if (typeof result.notes !== "string" || !result.notes.trim()) {
            throw new Error("Every scored result requires reviewer notes: " + result.id);
        }
        const scores = {};
        for (const dimension of DIMENSIONS) {
            const value = result.scores?.[dimension];
            if (value !== null && value !== 0 && value !== 1 && value !== 2) {
                throw new Error("Score must be 0, 1, 2, or null: " + result.id + " / " + dimension);
            }
            scores[dimension] = value;
        }
        return { id: result.id, scores, notes: result.notes.trim() };
    });
    const summary = Object.fromEntries(DIMENSIONS.map((dimension) => {
        const values = normalized.map((result) => result.scores[dimension]).filter((value) => value !== null);
        return [dimension, {
            scored: values.length,
            mean: values.length ? Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(2)) : null
        }];
    }));
    return {
        schemaVersion: 1,
        suiteCaseCount: suite.cases.length,
        completedCount: normalized.length,
        coverage: Number((normalized.length / suite.cases.length).toFixed(3)),
        summary,
        results: normalized
    };
}

if (require.main === module) {
    const input = process.argv[2];
    if (!input) {
        console.error("Usage: node scripts/scoreOfflineEvaluation.cjs <reviewed-results.json>");
        process.exitCode = 2;
    } else {
        try {
            const suite = JSON.parse(fs.readFileSync(SUITE_PATH, "utf8"));
            const results = JSON.parse(fs.readFileSync(input, "utf8"));
            process.stdout.write(JSON.stringify(scoreEvaluation(suite, results), null, 2) + "\n");
        } catch (error) {
            console.error("Evaluation scoring failed: " + error.message);
            process.exitCode = 1;
        }
    }
}

module.exports = { scoreEvaluation, DIMENSIONS };
