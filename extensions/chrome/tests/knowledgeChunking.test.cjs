const test = require("node:test");
const assert = require("node:assert/strict");
const { makeChunks, tokenize } = require("../src/services/files/knowledgeChunking.cjs");

test("knowledge chunks prefer worksheet and page line boundaries", () => {
    const row = (n) => `[Worksheet: Revenue]\nA${n}=2026-01 | B${n}=Quarter ${n} | C${n}=Revenue ${"x".repeat(25)}`;
    const input = Array.from({ length: 12 }, (_, index) => row(index + 1)).join("\n");
    const chunks = makeChunks(input, 240, 40);
    assert.ok(chunks.length > 1);
    for (const chunk of chunks.slice(0, -1)) assert.equal(input[chunk.end], "\n", "chunk should stop on a row boundary");
    for (const chunk of chunks) assert.ok(chunk.content.length <= 240);
    assert.ok(chunks.every((chunk) => Number.isInteger(chunk.start) && Number.isInteger(chunk.end)));
});

test("knowledge chunking retains search token normalization", () => {
    assert.deepEqual(tokenize("Café Revenue Q2 2026"), ["cafe", "revenue", "q2", "2026"]);
});
