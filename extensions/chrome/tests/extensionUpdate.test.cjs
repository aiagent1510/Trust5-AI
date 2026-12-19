"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const u = require("../src/services/updates/extensionUpdateUtils.cjs");

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);

function manifest(overrides = {}) {
    return {
        schema: u.EXT_UPDATE_SCHEMA,
        version: "1.2.0",
        channel: "stable",
        extensionVersion: "1.2.0",
        companionVersion: "1.2.0",
        minSupportedVersion: "0.1.0",
        publishedAt: "2026-12-19T00:00:00Z",
        notes: "New features and fixes",
        migrations: [],
        packages: {
            release: {
                name: "Trust5-Release-v1.2.0-" + SHA_A + ".zip",
                url: "https://github.com/aiagent1510/Trust5-AI/releases/download/v1.2.0/Trust5-Release-v1.2.0-" + SHA_A + ".zip",
                size: 1000,
                sha256: SHA_A,
                signatureUrl: "https://github.com/aiagent1510/Trust5-AI/releases/download/v1.2.0/pkg.zip.sig",
            },
            chrome: {
                name: "Trust5-Chrome-v1.2.0.zip",
                url: "https://github.com/aiagent1510/Trust5-AI/releases/download/v1.2.0/Trust5-Chrome-v1.2.0.zip",
                size: 500,
                sha256: SHA_B,
            },
        },
        ...overrides,
    };
}

function release(tag, { prerelease = false, assets = [] } = {}) {
    return {
        tag_name: tag,
        prerelease,
        draft: false,
        body: "Release notes for " + tag,
        published_at: "2026-12-19T00:00:00Z",
        html_url: "https://github.com/aiagent1510/Trust5-AI/releases/tag/" + tag,
        assets,
    };
}

test("version parsing and ordering", () => {
    assert.ok(u.isNewerVersion("1.2.0", "1.1.9"));
    assert.ok(u.isNewerVersion("1.2.0", "1.2.0-beta.1"));
    assert.ok(u.isNewerVersion("1.2.0-beta.10", "1.2.0-beta.2"));
    assert.equal(u.isNewerVersion("1.2.0", "1.2.0"), false);
    assert.equal(u.isNewerVersion("bogus", "1.0.0"), false);
    assert.equal(u.compareVersions("2.0.0", "10.0.0") < 0, true);
});

test("channels: stable never jumps to beta/dev; beta includes beta; dev includes all", () => {
    assert.equal(u.normalizeChannel("nonsense"), "stable");
    assert.equal(u.channelAllows("stable", "stable"), true);
    assert.equal(u.channelAllows("beta", "stable"), false);
    assert.equal(u.channelAllows("beta", "beta"), true);
    assert.equal(u.channelAllows("dev", "beta"), false);
    assert.equal(u.channelAllows("dev", "dev"), true);
    const releases = [release("v1.3.0-dev.1", { prerelease: true }), release("v1.3.0-beta.2", { prerelease: true }), release("v1.2.0")];
    assert.equal(u.chooseRelease(releases, { channel: "stable" }).tag_name, "v1.2.0");
    assert.equal(u.chooseRelease(releases, { channel: "beta" }).tag_name, "v1.3.0-beta.2");
    assert.equal(u.chooseRelease(releases, { channel: "dev" }).tag_name, "v1.3.0-dev.1");
    assert.equal(u.chooseRelease([{ ...release("v9.0.0"), draft: true }], { channel: "dev" }), null);
});

test("manifest validation rejects bad schema, http URLs, missing or bad checksum and wrong channel", () => {
    const ok = u.validateReleaseManifest(manifest());
    assert.equal(ok.version, "1.2.0");
    assert.equal(ok.packages.chrome.sha256, SHA_B);
    assert.throws(() => u.validateReleaseManifest(manifest({ schema: "other" })), /schema/);
    assert.throws(() => u.validateReleaseManifest(manifest({ channel: "nightly" })), /channel/);
    assert.throws(() => u.validateReleaseManifest(manifest({ version: "latest" })), /version/);
    assert.throws(() => u.validateReleaseManifest(manifest({ channel: "beta" }), { channel: "stable" }), /channel/);
    const http = manifest();
    http.packages.chrome.url = "http://example.com/a.zip";
    assert.throws(() => u.validateReleaseManifest(http), /HTTPS/);
    const creds = manifest();
    creds.packages.chrome.url = "https://user:pass@example.com/a.zip";
    assert.throws(() => u.validateReleaseManifest(creds), /HTTPS/);
    const badHash = manifest();
    badHash.packages.chrome.sha256 = "xyz";
    assert.throws(() => u.validateReleaseManifest(badHash), /SHA-256/);
    const signed = manifest();
    signed.packages.release.signatureUrl = "http://example.com/a.sig";
    assert.throws(() => u.validateReleaseManifest(signed), /signature/i);
    assert.equal(u.validateReleaseManifest(manifest({ notes: "a\u0000b" })).notes, "ab");
    assert.deepEqual(u.validateReleaseManifest(manifest({ migrations: ["reindex", 7, " "] })).migrations, ["reindex"]);
});

test("manifest-based update selection: newer available, same version ignored, older ignored (no downgrade)", () => {
    const rel = release("v1.2.0", { assets: [{ name: "trust5-release-manifest.json", browser_download_url: "https://github.com/x/y/releases/download/v1.2.0/trust5-release-manifest.json" }] });
    const found = u.selectExtensionUpdate({ releases: [rel], manifest: manifest(), currentVersion: "1.1.0", channel: "stable" });
    assert.equal(found.version, "1.2.0");
    assert.equal(found.chrome.sha256, SHA_B);
    assert.equal(found.companionVersion, "1.2.0");
    assert.equal(found.requiresManual, false);
    assert.equal(u.selectExtensionUpdate({ releases: [rel], manifest: manifest(), currentVersion: "1.2.0", channel: "stable" }), null);
    assert.equal(u.selectExtensionUpdate({ releases: [rel], manifest: manifest(), currentVersion: "2.0.0", channel: "stable" }), null);
    // manifest version must match the release tag
    assert.equal(u.selectExtensionUpdate({ releases: [rel], manifest: manifest({ version: "9.9.9" }), currentVersion: "1.0.0", channel: "stable" }), null);
});

test("beta release is not offered on stable; beta/dev channels see it", () => {
    const rel = release("v1.3.0-beta.1", {
        prerelease: true,
        assets: [{ name: "trust5-release-manifest.json", browser_download_url: "https://github.com/x/y/releases/download/v1.3.0-beta.1/trust5-release-manifest.json" }],
    });
    const m = manifest({ version: "1.3.0-beta.1", channel: "beta", extensionVersion: "1.3.0", companionVersion: "1.3.0-beta.1" });
    assert.equal(u.selectExtensionUpdate({ releases: [rel], manifest: m, currentVersion: "1.2.0", channel: "stable" }), null);
    const beta = u.selectExtensionUpdate({ releases: [rel], manifest: m, currentVersion: "1.2.0", channel: "beta" });
    assert.equal(beta.version, "1.3.0-beta.1");
    assert.equal(beta.extensionVersion, "1.3.0");
});

test("current version below minSupportedVersion is flagged for a manual install", () => {
    const rel = release("v2.0.0");
    const m = manifest({ version: "2.0.0", extensionVersion: "2.0.0", companionVersion: "2.0.0", minSupportedVersion: "1.5.0" });
    const found = u.selectExtensionUpdate({ releases: [rel], manifest: m, currentVersion: "1.0.0", channel: "stable" });
    assert.equal(found.requiresManual, true);
});

test("fallback: release without manifest uses the Chrome ZIP asset and its digest", () => {
    const rel = release("v1.4.0", {
        assets: [
            { name: "Trust5-Chrome-v1.4.0.zip", browser_download_url: "https://github.com/x/y/releases/download/v1.4.0/Trust5-Chrome-v1.4.0.zip", digest: "sha256:" + SHA_B, size: 1234 },
            { name: "Trust5-Release-v1.4.0.zip", browser_download_url: "https://github.com/x/y/releases/download/v1.4.0/Trust5-Release-v1.4.0.zip" },
        ],
    });
    const found = u.selectExtensionUpdate({ releases: [rel], currentVersion: "1.3.0", channel: "stable" });
    assert.equal(found.version, "1.4.0");
    assert.equal(found.source, "release-asset");
    assert.equal(found.chrome.sha256, SHA_B);
    assert.equal(found.chrome.size, 1234);
    // Without any verified checksum the release is refused.
    rel.assets[0].digest = "";
    assert.equal(u.selectExtensionUpdate({ releases: [rel], currentVersion: "1.3.0", channel: "stable" }), null);
    assert.equal(u.findManifestAsset(rel), null);
});

test("download verification checks ZIP header, size and SHA-256", async () => {
    const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]);
    const digest = await u.sha256Hex(zip);
    const ok = await u.verifyDownloadedPackage(zip, { sha256: digest, size: zip.length });
    assert.equal(ok.sha256, digest);
    await assert.rejects(() => u.verifyDownloadedPackage(zip, { sha256: "0".repeat(64), size: zip.length }), /SHA-256/);
    await assert.rejects(() => u.verifyDownloadedPackage(zip, { sha256: digest, size: 99 }), /size/);
    await assert.rejects(() => u.verifyDownloadedPackage(new Uint8Array([1, 2, 3, 4]), { sha256: digest }), /ZIP/);
    await assert.rejects(() => u.verifyDownloadedPackage(zip, { sha256: "" }), /SHA-256/);
    await assert.rejects(() => u.verifyDownloadedPackage(zip, { sha256: digest, maxBytes: 2 }), /larger/);
});

test("history is newest first, bounded and sanitized", () => {
    let history = [];
    for (let i = 0; i < 25; i++) history = u.appendHistory(history, { version: "1.0." + i, channel: "stable", outcome: "checked", at: i, message: "ok" }, 20);
    assert.equal(history.length, 20);
    assert.equal(history[0].version, "1.0.24");
    assert.equal(u.appendHistory(history, null, 20).length, 20);
    assert.equal(u.appendHistory(null, { version: "2.0.0", outcome: "installed" }).length, 1);
});

test("retry backoff grows and is capped; shouldCheck respects interval and failures", () => {
    assert.equal(u.backoffDelayMs(1), 5 * 60 * 1000);
    assert.equal(u.backoffDelayMs(2), 10 * 60 * 1000);
    assert.equal(u.backoffDelayMs(9), 60 * 60 * 1000);
    const now = 10_000_000;
    assert.equal(u.shouldCheck({ lastCheckedAt: 0, now }), true);
    assert.equal(u.shouldCheck({ lastCheckedAt: now - 1000, now, failures: 0 }), false);
    assert.equal(u.shouldCheck({ lastCheckedAt: now - 6 * 60 * 1000, now, failures: 1 }), true);
    assert.equal(u.shouldCheck({ lastCheckedAt: now - 30 * 60 * 1000, now, failures: 0 }), false);
    assert.equal(u.shouldCheck({ lastCheckedAt: now - 61 * 60 * 1000, now, failures: 0 }), true);
    assert.equal(u.updateFileName({ version: "1.2.0-beta.1" }), "trust5-chrome-v1.2.0-beta.1.zip");
});

test("state text exists for every state the banner shows", () => {
    for (const status of ["idle", "checking", "up-to-date", "available", "downloading", "verifying", "installing", "restarting", "ready", "downloaded", "complete", "failed"]) {
        assert.ok(u.describeUpdateState(status).title);
    }
    assert.equal(u.describeUpdateState("unknown").title, "Updates");
});
