const test = require("node:test");
const assert = require("node:assert/strict");
const feed = require("../src/services/updates/releaseFeed.cjs");
const digest = "a".repeat(64);
const release = (tag_name, prerelease = false, options = {}) => ({ tag_name, prerelease, draft: false, assets: [{ name: feed.ASSET_NAMES.extension, browser_download_url: `https://github.com/${feed.OFFICIAL_OWNER}/${feed.OFFICIAL_REPO}/releases/download/${tag_name}/${feed.ASSET_NAMES.extension}`, size: 1024, digest: "sha256:" + digest }], ...options });

test("version ordering follows semantic version prerelease rules", () => {
    assert.equal(feed.compareVersions("1.0.0", "1.0.0-rc.1"), 1);
    assert.equal(feed.compareVersions("1.0.0-beta.10", "1.0.0-beta.2"), 1);
    assert.equal(feed.compareVersions("v1.2.0", "1.10.0"), -1);
    assert.equal(feed.parseVersion("not-a-version"), null);
});

test("stable channel excludes prereleases and beta channel selects the newest valid release", () => {
    const draft = release("v9.0.0"); draft.draft = true;
    const releases = [release("v1.2.0-beta.2", true), release("v1.1.0"), release("v1.2.0-beta.10", true), draft];
    assert.equal(feed.selectRelease(releases, "stable").tag_name, "v1.1.0");
    assert.equal(feed.selectRelease(releases, "beta").tag_name, "v1.2.0-beta.10");
    assert.equal(feed.isUpdateAvailable("1.1.0", feed.selectRelease(releases, "stable")), false);
    assert.equal(feed.isUpdateAvailable("1.0.0", feed.selectRelease(releases, "stable")), true);
});

test("release assets must be from official repo, size bounded, and have GitHub SHA-256 digest", () => {
    const target = release("v2.0.0");
    assert.equal(feed.getReleaseAsset(target, "extension").sha256, digest);
    assert.throws(() => feed.getReleaseAsset({ ...target, assets: [{ ...target.assets[0], browser_download_url: "https://evil.example/file.zip" }] }, "extension"), /not from the official/);
    assert.throws(() => feed.getReleaseAsset({ ...target, assets: [{ ...target.assets[0], digest: null }] }, "extension"), /no GitHub-published SHA-256/);
    assert.throws(() => feed.getReleaseAsset({ ...target, assets: [{ ...target.assets[0], size: feed.MAX_ASSET_BYTES + 1 }] }, "extension"), /invalid or excessive size/);
    assert.equal(feed.getReleaseAsset(target, "companion"), null);
});

test("malformed feeds and unknown channels/components fail closed", () => {
    assert.throws(() => feed.normalizeReleaseList({}), /invalid response/);
    assert.equal(feed.selectRelease([release("bad-version")]), null);
    assert.throws(() => feed.getReleaseAsset(release("v1.0.0"), "unknown"), /Unknown Trust5 update component/);
});
