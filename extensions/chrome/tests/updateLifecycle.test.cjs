const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const feed = require("../src/services/updates/releaseFeed.cjs");

const background = fs.readFileSync(path.join(__dirname, "../src/background/mainBackground.js"), "utf8");
const chat = fs.readFileSync(path.join(__dirname, "../src/chat/ChatApp.jsx"), "utf8");
const options = fs.readFileSync(path.join(__dirname, "../src/options/Options.jsx"), "utf8");

test("Chrome-delivered extension update is surfaced and cleared after activation", () => {
    assert.match(background, /chrome\.runtime\.onUpdateAvailable\.addListener/);
    assert.match(background, /trust5ExtensionUpdateReady/);
    assert.match(background, /chrome\.notifications\.create\("trust5-extension-update-ready"/);
    assert.match(background, /details\?\.reason === "update"\) chrome\.storage\.local\.remove\(\["trust5ExtensionUpdateReady", "trust5GitHubUpdateAvailable"\]\)/);
    assert.match(chat, /Update Trust5 &amp; restart/);
    assert.match(chat, /chrome\.runtime\.reload\(\)/);
});

test("release check UI offers Companion activation only through the authenticated Platform route", () => {
    assert.match(options, /requestCompanionUpdate\(settings\.updateChannel/);
    assert.match(options, /settings\.companionApiMode === "platform" && keys\.companion_token/);
    assert.match(options, /health-checks it, and attempts rollback/);
});

test("release version selection distinguishes current and genuinely newer versions", () => {
    const current = { tag_name: "v1.2.3", prerelease: false, assets: [] };
    const newer = { tag_name: "v1.2.4", prerelease: false, assets: [] };
    assert.equal(feed.isUpdateAvailable("1.2.3", current), false);
    assert.equal(feed.isUpdateAvailable("1.2.3", newer), true);
    assert.equal(feed.isUpdateAvailable("1.2.4", current), false);
});
