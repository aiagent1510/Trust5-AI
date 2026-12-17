const test = require("node:test");
const assert = require("node:assert/strict");
const { selectDiverseKnowledgeResults } = require("../src/services/files/knowledgeRanking.cjs");

test("knowledge ranking gives relevant files first representation before repeating a document", () => {
    const scored = [
        { id: "a1", documentId: "a", rankScore: 0.99 },
        { id: "a2", documentId: "a", rankScore: 0.98 },
        { id: "a3", documentId: "a", rankScore: 0.97 },
        { id: "b1", documentId: "b", rankScore: 0.8 },
        { id: "c1", documentId: "c", rankScore: 0.7 },
    ];
    assert.deepEqual(selectDiverseKnowledgeResults(scored, 4, 2).map((item) => item.id), ["a1", "b1", "c1", "a2"]);
});

test("knowledge ranking respects result and per-file bounds", () => {
    const scored = Array.from({ length: 10 }, (_, i) => ({ id: String(i), documentId: i % 2 ? "a" : "b", rankScore: 1 - i / 10 }));
    assert.equal(selectDiverseKnowledgeResults(scored, 5, 2).length, 4, "two-source output is capped at two excerpts per file");
    const oneDocument = scored.map((item) => ({ ...item, documentId: "only" }));
    assert.equal(selectDiverseKnowledgeResults(oneDocument, 5, 2).length, 5, "single-document searches retain the requested context depth");
    assert.deepEqual(selectDiverseKnowledgeResults(scored, 0), []);
});
