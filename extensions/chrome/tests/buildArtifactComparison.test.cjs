const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { compareBuildArtifacts } = require("../scripts/compareBuildArtifacts.cjs");

test("cross-platform artifact comparer accepts byte-identical clean-build ZIPs", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-build-hashes-"));
    try {
        for (const platform of ["linux", "windows"]) {
            const dir = path.join(root, platform);
            fs.mkdirSync(dir);
            fs.writeFileSync(path.join(dir, "extension.zip"), "stable archive bytes");
        }
        const report = compareBuildArtifacts(root);
        assert.equal(report.identical, true);
        assert.equal(report.files.length, 2);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("cross-platform artifact comparer fails when a platform build differs or is missing", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-build-hashes-"));
    try {
        const linux = path.join(root, "linux");
        const windows = path.join(root, "windows");
        fs.mkdirSync(linux);
        fs.mkdirSync(windows);
        fs.writeFileSync(path.join(linux, "extension.zip"), "linux");
        assert.throws(() => compareBuildArtifacts(root), /at least two/);
        fs.writeFileSync(path.join(windows, "extension.zip"), "windows");
        assert.equal(compareBuildArtifacts(root).identical, false);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
