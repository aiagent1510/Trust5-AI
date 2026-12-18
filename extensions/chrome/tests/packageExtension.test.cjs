const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { unzipSync } = require("fflate");
const { packageExtension } = require("../scripts/packageExtension.cjs");

test("extension package has manifest and bundle paths at archive root", () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-package-"));
    const dist = path.join(temp, "dist");
    const output = path.join(temp, "artifact.zip");
    fs.mkdirSync(path.join(dist, "images"), { recursive: true });
    fs.writeFileSync(path.join(dist, "manifest.json"), JSON.stringify({ manifest_version: 3 }));
    fs.writeFileSync(path.join(dist, "options.html"), "<html></html>");
    fs.writeFileSync(path.join(dist, "images", "icon.png"), "icon-data");
    try {
        const result = packageExtension(dist, output);
        const archive = unzipSync(fs.readFileSync(output));
        assert.equal(result.fileCount, 3);
        assert.ok(archive["manifest.json"]);
        assert.ok(archive["options.html"]);
        assert.ok(archive["images/icon.png"]);
        assert.equal(archive["dist/manifest.json"], undefined);
    } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

test("production manifest paths match the flat webpack output layout", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "../manifest.json"), "utf8"));
    const references = [
        ...Object.values(manifest.icons || {}),
        manifest.options_ui?.page,
        manifest.background?.service_worker,
        manifest.side_panel?.default_path,
        ...Object.values(manifest.action?.default_icon || {}),
    ].filter(Boolean);
    assert.ok(references.length > 0);
    for (const file of references) {
        assert.equal(file.startsWith("dist/"), false, "manifest path must be relative to the packaged archive root: " + file);
        assert.equal(path.isAbsolute(file), false, "manifest path must be relative: " + file);
    }
});

test("extension packaging is byte-for-byte reproducible for unchanged build files", () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-package-repro-"));
    const dist = path.join(temp, "dist");
    const first = path.join(temp, "first.zip");
    const second = path.join(temp, "second.zip");
    fs.mkdirSync(dist);
    fs.writeFileSync(path.join(dist, "manifest.json"), JSON.stringify({ manifest_version: 3 }));
    fs.writeFileSync(path.join(dist, "bundle.js"), "console.log('same');");
    try {
        packageExtension(dist, first);
        packageExtension(dist, second);
        assert.deepEqual(fs.readFileSync(first), fs.readFileSync(second));
    } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

test("extension packager rejects a directory without a root manifest", () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-package-empty-"));
    try { assert.throws(() => packageExtension(temp, path.join(temp, "out.zip")), /manifest.json at its root/); }
    finally { fs.rmSync(temp, { recursive: true, force: true }); }
});
