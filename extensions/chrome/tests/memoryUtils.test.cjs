const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeMemoryImport } = require("../src/services/memory/memoryUtils.cjs");

test("memory import accepts only the Trust5 backup envelope and normalizes entries", () => {
    const result = normalizeMemoryImport({
        format: "trust5-memory-backup-v1",
        memories: [
            { label: "  Preference  ", content: "  Use concise answers  " },
            { content: "Use concise answers" },
            { label: "", content: "Keep project notes local" },
        ],
    });
    assert.deepEqual(result, [
        { label: "Preference", content: "Use concise answers" },
        { label: "Saved note", content: "Keep project notes local" },
    ]);
});

test("memory import rejects unsupported, oversized and malformed backups", () => {
    assert.throws(() => normalizeMemoryImport({ format: "other", memories: [] }), /not a supported/);
    assert.throws(() => normalizeMemoryImport({ format: "trust5-memory-backup-v1", memories: "bad" }), /not a supported/);
    assert.throws(() => normalizeMemoryImport({ format: "trust5-memory-backup-v1", memories: Array(501).fill({ content: "x" }) }), /at most 500/);
    assert.throws(() => normalizeMemoryImport({ format: "trust5-memory-backup-v1", memories: [{ content: " " }] }), /1–6,000/);
    assert.throws(() => normalizeMemoryImport({ format: "trust5-memory-backup-v1", memories: [{ content: 123 }] }), /invalid note/);
});
