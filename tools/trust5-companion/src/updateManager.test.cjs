"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createUpdateManager, compareVersions, buildUpdaterScript, verifyChecksum } = require("./updateManager");
const crypto = require("node:crypto");
const path = require("node:path");
const os = require("node:os");

const release = {
    tag_name: "v1.0.2", draft: false, prerelease: false,
    html_url: "https://github.com/aiagent1510/Trust5-AI/releases/tag/v1.0.2",
    assets: [
        { name: "trust5-windows-companion.zip", browser_download_url: "https://github.com/aiagent1510/Trust5-AI/releases/download/v1.0.2/trust5-windows-companion.zip" },
        { name: "SHA256SUMS.txt", browser_download_url: "https://github.com/aiagent1510/Trust5-AI/releases/download/v1.0.2/SHA256SUMS.txt" }
    ]
};

test("semantic versions compare numerically and reject invalid values", () => {
    assert.equal(compareVersions("1.10.0", "1.9.9"), 1);
    assert.equal(compareVersions("v1.0.0", "1.0.0"), 0);
    assert.equal(compareVersions("1.0.0", "1.0.1"), -1);
    assert.throws(() => compareVersions("main", "1.0.0"));
});

test("check reports a newer stable release", async () => {
    const manager = createUpdateManager({ currentVersion: "1.0.1", fetch: async () => ({ ok: true, json: async () => release }) });
    const result = await manager.check();
    assert.equal(result.updateAvailable, true);
    assert.equal(result.currentVersion, "1.0.1");
    assert.equal(result.latestVersion, "1.0.2");
});

test("check reports no update when the installed version is current", async () => {
    const manager = createUpdateManager({ currentVersion: "1.0.2", fetch: async () => ({ ok: true, json: async () => release }) });
    const result = await manager.check();
    assert.equal(result.updateAvailable, false);
    assert.equal(result.upToDate, true);
});

test("release assets must come from the exact Trust5 release path", async () => {
    const unsafe = { ...release, assets: release.assets.map((asset) => ({ ...asset, browser_download_url: "https://attacker.example/" + asset.name })) };
    const manager = createUpdateManager({ currentVersion: "1.0.1", fetch: async () => ({ ok: true, json: async () => unsafe }) });
    await assert.rejects(manager.check(), { code: "UPDATE_ASSET_MISSING" });
});

test("pre-releases are never offered as stable updates", async () => {
    const manager = createUpdateManager({ currentVersion: "1.0.1", fetch: async () => ({ ok: true, json: async () => ({ ...release, prerelease: true }) }) });
    await assert.rejects(manager.check(), { code: "UPDATE_METADATA_INVALID" });
});

test("non-Windows hosts cannot start the Windows updater", async () => {
    const manager = createUpdateManager({ currentVersion: "1.0.1", platform: "linux", fetch: async () => ({ ok: true, json: async () => release }) });
    await assert.rejects(manager.apply(), { code: "UNSUPPORTED" });
});

test("updater refuses a data directory inside the replaceable application directory", async () => {
    const manager = createUpdateManager({
        currentVersion: "1.0.1", platform: "win32", installRoot: path.join(os.tmpdir(), "trust5-test-install"),
        dataRoot: path.join(os.tmpdir(), "trust5-test-install", "data"),
        fetch: async () => ({ ok: true, json: async () => release })
    });
    await assert.rejects(manager.apply(), { code: "DATA_DIRECTORY_UNSAFE" });
});

test("Windows data-directory protection is case-insensitive", async () => {
    const manager = createUpdateManager({
        currentVersion: "1.0.1", platform: "win32",
        installRoot: "C:\\Trust5\\Companion",
        dataRoot: "c:\\trust5\\companion\\DATA",
        fetch: async () => ({ ok: true, json: async () => release })
    });
    await assert.rejects(manager.apply(), { code: "DATA_DIRECTORY_UNSAFE" });
});

test("PowerShell updater stages beside install, stops task, validates, health-checks and rolls back", () => {
    const script = buildUpdaterScript({
        root: "C:\\Trust5\\Companion", dataRoot: "C:\\Users\\Gary\\.trust5-companion",
        temp: "C:\\Temp\\update", zipPath: "C:\\Temp\\update\\bundle.zip", version: "1.0.2", pid: 1234
    });
    assert.match(script, /Stop-ScheduledTask/);
    assert.match(script, /Move-Item -LiteralPath \$root -Destination \$backup/);
    assert.match(script, /Update package identity or version did not match/);
    assert.match(script, /\/v1\/health/);
    assert.match(script, /previous version will be restored/);
    assert.match(script, /Move-Item -LiteralPath \$backup -Destination \$root/);
    assert.match(script, /dataRoot/);
    assert.match(script, /unsafe path/);
    assert.match(script, /ZipFile]::OpenRead/);
});

test("update package checksum accepts exact archive and rejects tampering", () => {
    const archive = Buffer.from("verified Trust5 package");
    const hash = crypto.createHash("sha256").update(archive).digest("hex");
    assert.equal(verifyChecksum(archive, hash + "  trust5-windows-companion.zip\n"), true);
    assert.throws(() => verifyChecksum(archive, "0".repeat(64) + "  trust5-windows-companion.zip"), { code: "UPDATE_CHECKSUM_FAILED" });
    assert.throws(() => verifyChecksum(archive, "malformed checksum"), { code: "UPDATE_CHECKSUM_FAILED" });
});
