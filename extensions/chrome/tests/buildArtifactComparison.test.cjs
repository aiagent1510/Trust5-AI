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
            fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
            fs.writeFileSync(path.join(dir, "extension.zip"), "stable archive bytes");
            fs.writeFileSync(path.join(dir, "dist", "manifest.json"), "stable manifest");
            fs.writeFileSync(path.join(dir, "dist", "bundle.js"), "stable bundle");
        }
        const report = compareBuildArtifacts(root);
        assert.equal(report.identical, true);
        assert.equal(report.files.length, 2);
        assert.deepEqual(report.fileDifferences, []);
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
        fs.mkdirSync(path.join(linux, "dist"));
        fs.mkdirSync(path.join(windows, "dist"));
        for (const platform of [linux, windows]) fs.writeFileSync(path.join(platform, "dist", "manifest.json"), "same");
        fs.writeFileSync(path.join(linux, "dist", "bundle.js"), "linux bundle");
        fs.writeFileSync(path.join(windows, "dist", "bundle.js"), "windows bundle");
        const report = compareBuildArtifacts(root);
        assert.equal(report.identical, false);
        assert.deepEqual(report.fileDifferences.map((item) => item.file), ["bundle.js"]);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
