const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { unzipSync } = require("fflate");
const { BUNDLE_ROOT, packageWindowsBundle } = require("./packageWindowsBundle.cjs");

test("Windows Companion bundle extracts as one complete portable source folder", () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-win-bundle-"));
    const first = path.join(temp, "first.zip");
    const second = path.join(temp, "second.zip");
    try {
        const result = packageWindowsBundle(first);
        packageWindowsBundle(second);
        const bytes = fs.readFileSync(first);
        const entries = unzipSync(bytes);
        const names = Object.keys(entries);
        assert.ok(result.fileCount >= 10);
        assert.ok(entries[BUNDLE_ROOT + "/README.md"]);
        assert.ok(entries[BUNDLE_ROOT + "/THIRD_PARTY_NOTICES.md"]);
        assert.match(Buffer.from(entries[BUNDLE_ROOT + "/THIRD_PARTY_NOTICES.md"]).toString("utf8"), /stablyai\/orca/);
        assert.ok(entries[BUNDLE_ROOT + "/install-startup.ps1"]);
        assert.ok(entries[BUNDLE_ROOT + "/uninstall-startup.ps1"]);
        assert.ok(entries[BUNDLE_ROOT + "/update-release.ps1"]);
        assert.ok(entries[BUNDLE_ROOT + "/src/server.js"]);
        assert.ok(entries[BUNDLE_ROOT + "/src/concurrency.cjs"]);
        assert.ok(entries[BUNDLE_ROOT + "/src/profileVault.js"]);
        assert.ok(entries[BUNDLE_ROOT + "/package.json"]);
        assert.ok(names.every((name) => name.startsWith(BUNDLE_ROOT + "/")));
        assert.ok(names.every((name) => !name.includes("node_modules/") && !name.endsWith(".zip") && !name.endsWith(".test.cjs")));
        assert.deepEqual(fs.readFileSync(first), fs.readFileSync(second));
    } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});
