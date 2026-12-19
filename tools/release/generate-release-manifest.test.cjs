"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { buildReleaseManifest, writeReleaseManifest } = require("./generate-release-manifest.cjs");

function tempAssets() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-manifest-"));
    const release = path.join(dir, "Trust5-Release-v1.2.0-abc.zip");
    const chrome = path.join(dir, "Trust5-Chrome-v1.2.0.zip");
    fs.writeFileSync(release, Buffer.from("release-bytes"));
    fs.writeFileSync(chrome, Buffer.from("chrome-bytes"));
    return { dir, release, chrome };
}

test("builds a complete manifest with real sizes, checksums and public HTTPS asset URLs", () => {
    const { release, chrome } = tempAssets();
    const manifest = buildReleaseManifest({
        version: "1.2.0-beta.1",
        extensionVersion: "1.2.0",
        companionVersion: "1.2.0-beta.1",
        releaseAsset: release,
        chromeAsset: chrome,
        notes: "Beta notes",
        publishedAt: "2026-12-19T00:00:00Z",
    });
    assert.equal(manifest.schema, "trust5.release-manifest.v1");
    assert.equal(manifest.version, "1.2.0-beta.1");
    assert.equal(manifest.channel, "beta");
    assert.equal(manifest.extensionVersion, "1.2.0");
    assert.equal(manifest.companionVersion, "1.2.0-beta.1");
    assert.equal(manifest.packages.release.size, Buffer.byteLength("release-bytes"));
    assert.equal(manifest.packages.chrome.size, Buffer.byteLength("chrome-bytes"));
    assert.match(manifest.packages.release.sha256, /^[a-f0-9]{64}$/);
    assert.match(manifest.packages.chrome.sha256, /^[a-f0-9]{64}$/);
    assert.equal(
        manifest.packages.chrome.url,
        "https://github.com/aiagent1510/Trust5-AI/releases/download/v1.2.0-beta.1/Trust5-Chrome-v1.2.0.zip",
    );
    assert.ok(manifest.packages.release.signatureUrl.endsWith(".zip.sig"));
    assert.equal(manifest.minSupportedVersion, "0.1.0");
    assert.deepEqual(manifest.migrations, []);
    // no secrets ever enter the manifest
    assert.equal(/private key|secret|token/i.test(JSON.stringify(manifest)), false);
});

test("stable and dev channels are derived from the version and can be written to disk", () => {
    const { dir, release, chrome } = tempAssets();
    const stable = buildReleaseManifest({ version: "1.2.0", releaseAsset: release, chromeAsset: chrome });
    assert.equal(stable.channel, "stable");
    assert.equal(stable.extensionVersion, "1.2.0");
    const dev = buildReleaseManifest({ version: "1.3.0-dev.4", releaseAsset: release, chromeAsset: chrome });
    assert.equal(dev.channel, "dev");
    assert.equal(dev.extensionVersion, "1.3.0");
    const out = path.join(dir, "nested", "trust5-release-manifest.json");
    writeReleaseManifest(out, stable);
    const parsed = JSON.parse(fs.readFileSync(out, "utf8"));
    assert.equal(parsed.version, "1.2.0");
    assert.equal(parsed.schema, "trust5.release-manifest.v1");
});

test("rejects bad versions and missing inputs", () => {
    const { release, chrome } = tempAssets();
    assert.throws(() => buildReleaseManifest({ version: "latest", releaseAsset: release, chromeAsset: chrome }), /semantic version/);
    assert.throws(() => buildReleaseManifest({ version: "1.2.0", channel: "nightly", releaseAsset: release, chromeAsset: chrome }), /channel/);
    assert.throws(() => buildReleaseManifest({ version: "1.2.0", extensionVersion: "1.2.0-beta.1", releaseAsset: release, chromeAsset: chrome }), /extensionVersion/);
    assert.throws(() => buildReleaseManifest({ version: "1.2.0" }), /required/);
});
