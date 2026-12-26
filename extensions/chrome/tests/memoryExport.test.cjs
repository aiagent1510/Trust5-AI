"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { formatMemoryExport, normalizeMemoryImport } = require("../src/services/memory/memoryUtils.cjs");

test("memory export uses the backup envelope and round-trips through import", () => {
    const payload = formatMemoryExport([
        { label: "  Preference ", content: "  Prefers trains over planes  " },
        { label: "", content: "Lives in Leeds" },
        { label: "Empty", content: "   " },
        null,
    ]);
    assert.equal(payload.format, "trust5-memory-backup-v1");
    assert.equal(payload.memories.length, 2);
    const imported = normalizeMemoryImport(payload);
    assert.deepEqual(imported, [
        { label: "Preference", content: "Prefers trains over planes" },
        { label: "Saved note", content: "Lives in Leeds" },
    ]);
});
