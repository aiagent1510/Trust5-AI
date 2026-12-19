const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { createInstaller, sha256File } = require("../../src/services/update/updateInstaller.cjs");

function makeTmpDir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), "trust5-update-"));
}

function zipFolder(folder, outZip) {
    // Zip the contents of `folder` into outZip (zip stores relative paths).
    const parent = path.dirname(folder);
    const base = path.basename(folder);
    execFileSync("zip", ["-r", "-X", "-q", outZip, "."], { cwd: folder, stdio: "pipe" });
    return outZip;
}

function buildFakeRelease(dir, version, withBackground = true) {
    const folder = path.join(dir, `v${version}`);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, "manifest.json"), JSON.stringify({ version, name: "Trust5 Test" }));
    fs.writeFileSync(path.join(folder, "background.bundle.js"), `console.log("${version}");`);
    if (!withBackground) fs.rmSync(path.join(folder, "background.bundle.js"));
    zipFolder(folder, path.join(dir, `trust5-ai-assistant-enhanced.zip`));
    return path.join(dir, `trust5-ai-assistant-enhanced.zip`);
}

test("sha256File is deterministic and changes with content", () => {
    const dir = makeTmpDir();
    const f = path.join(dir, "a.txt");
    fs.writeFileSync(f, "hello");
    const a = sha256File(f);
    fs.writeFileSync(f, "hello2");
    const b = sha256File(f);
    assert.notEqual(a, b);
    assert.equal(a.length, 64);
});

test("installZip validates manifest, replaces dist, and records version", async () => {
    const dir = makeTmpDir();
    const dist = path.join(dir, "dist");
    fs.mkdirSync(dist, { recursive: true });
    fs.writeFileSync(path.join(dist, "manifest.json"), JSON.stringify({ version: "0.1.0" }));
    fs.writeFileSync(path.join(dist, "old.js"), "old");

    const zip = buildFakeRelease(dir, "0.2.0");
    const installer = createInstaller({ distDir: dist, updateDir: path.join(dir, "updates") });

    // Backup then install.
    const backup = await installer.backupCurrent("0.1.0");
    assert.equal(backup.ok, true);
    assert.ok(fs.existsSync(backup.backupPath + "/manifest.json"));

    const installed = await installer.installZip(zip);
    assert.equal(installed.ok, true);
    assert.equal(installed.version, "0.2.0");
    assert.equal(JSON.parse(fs.readFileSync(path.join(dist, "manifest.json"), "utf8")).version, "0.2.0");
    assert.ok(!fs.existsSync(path.join(dist, "old.js")), "old files removed");
});

test("installZip rejects a ZIP without manifest.json", async () => {
    const dir = makeTmpDir();
    const dist = path.join(dir, "dist");
    fs.mkdirSync(dist, { recursive: true });
    const noManifest = path.join(dir, "no-manifest");
    fs.mkdirSync(noManifest, { recursive: true });
    fs.writeFileSync(path.join(noManifest, "readme.txt"), "hi");
    execFileSync("zip", ["-r", "-X", "-q", path.join(dir, "bad.zip"), "."], { cwd: noManifest, stdio: "pipe" });

    const installer = createInstaller({ distDir: dist, updateDir: path.join(dir, "updates") });
    const res = await installer.installZip(path.join(dir, "bad.zip"));
    assert.equal(res.ok, false);
    assert.match(res.error, /manifest/);
});

test("rollback restores the backed-up dist", async () => {
    const dir = makeTmpDir();
    const dist = path.join(dir, "dist");
    fs.mkdirSync(dist, { recursive: true });
    fs.writeFileSync(path.join(dist, "manifest.json"), JSON.stringify({ version: "0.1.0" }));
    fs.writeFileSync(path.join(dist, "old.js"), "old");

    const zip = buildFakeRelease(dir, "0.2.0");
    const installer = createInstaller({ distDir: dist, updateDir: path.join(dir, "updates") });
    await installer.backupCurrent("0.1.0");
    const installed = await installer.installZip(zip);
    assert.equal(installed.ok, true);

    const rolled = await installer.rollback();
    assert.equal(rolled.ok, true);
    assert.equal(rolled.version, "0.1.0");
    assert.equal(JSON.parse(fs.readFileSync(path.join(dist, "manifest.json"), "utf8")).version, "0.1.0");
    assert.ok(fs.existsSync(path.join(dist, "old.js")), "old files restored");
});

test("rollback without a backup fails cleanly", async () => {
    const dir = makeTmpDir();
    const installer = createInstaller({ distDir: path.join(dir, "dist"), updateDir: path.join(dir, "updates") });
    const res = await installer.rollback();
    assert.equal(res.ok, false);
    assert.match(res.error, /No backup/);
});

test("applyUpdate full flow installs new version and health-checks", async () => {
    const dir = makeTmpDir();
    const dist = path.join(dir, "dist");
    fs.mkdirSync(dist, { recursive: true });
    fs.writeFileSync(path.join(dist, "manifest.json"), JSON.stringify({ version: "0.1.0" }));
    fs.writeFileSync(path.join(dist, "background.bundle.js"), "old-bg");

    const zip = buildFakeRelease(dir, "0.2.0");
    const installer = createInstaller({ distDir: dist, updateDir: path.join(dir, "updates") });

    const result = await installer.applyUpdate(zip, null);
    assert.equal(result.ok, true);
    assert.equal(result.version, "0.2.0");
    assert.equal(JSON.parse(fs.readFileSync(path.join(dist, "manifest.json"), "utf8")).version, "0.2.0");
    assert.ok(result.steps.some((s) => s.step === "download" && s.ok));
    assert.ok(result.steps.some((s) => s.step === "health" && s.ok));
});

test("applyUpdate rolls back automatically when health check fails (missing bundle in new release)", async () => {
    const dir = makeTmpDir();
    const dist = path.join(dir, "dist");
    fs.mkdirSync(dist, { recursive: true });
    fs.writeFileSync(path.join(dist, "manifest.json"), JSON.stringify({ version: "0.1.0" }));
    fs.writeFileSync(path.join(dist, "background.bundle.js"), "old-bg");

    const zip = buildFakeRelease(dir, "0.2.0", false); // missing background.bundle.js
    const installer = createInstaller({ distDir: dist, updateDir: path.join(dir, "updates") });

    const result = await installer.applyUpdate(zip, null);
    assert.equal(result.ok, false);
    assert.match(result.error, /health/i);
    // After rollback, dist should be back to 0.1.0 with background.bundle.js.
    assert.equal(JSON.parse(fs.readFileSync(path.join(dist, "manifest.json"), "utf8")).version, "0.1.0");
    assert.ok(fs.existsSync(path.join(dist, "background.bundle.js")));
});

test("downloadRelease verifies SHA256 and rejects mismatch", async () => {
    const dir = makeTmpDir();
    const zip = buildFakeRelease(dir, "0.2.0");
    const sha = sha256File(zip);
    const installer = createInstaller({ distDir: path.join(dir, "dist"), updateDir: path.join(dir, "updates") });

    // serve the zip over a local HTTP server via file:// is not supported by fetch in node <18; use a data URL-free approach: point at the file via http.
    // Simpler: test mismatch by passing wrong hash against a file:// URL is not supported; use a tiny http server.
    const http = require("node:http");
    const server = http.createServer((req, res) => {
        const data = fs.readFileSync(zip);
        res.writeHead(200, { "Content-Type": "application/zip" });
        res.end(data);
    });
    await new Promise((r) => server.listen(0, r));
    const port = server.address().port;
    try {
        const url = `http://127.0.0.1:${port}/trust5-ai-assistant-enhanced.zip`;
        const good = await installer.downloadRelease(url, sha);
        assert.equal(good.ok, true);

        const bad = await installer.downloadRelease(url, "0".repeat(64));
        assert.equal(bad.ok, false);
        assert.match(bad.error, /SHA256 mismatch/);
        assert.equal(bad.filePath, null);
    } finally {
        server.close();
    }
});
