const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { getOriginPermissionPattern, isSiteAccessGranted } = require("../src/background/siteAccess.cjs");

test("origin patterns request only the precise HTTP or HTTPS host", () => {
    assert.equal(getOriginPermissionPattern("https://docs.example.com/path?q=1"), "https://docs.example.com/*");
    assert.equal(getOriginPermissionPattern("http://127.0.0.1:8080/app"), "http://127.0.0.1/*");
    for (const url of ["chrome://extensions", "file:///tmp/a", "javascript:alert(1)", "https://user:pass@example.com"]) assert.equal(getOriginPermissionPattern(url), null);
});

test("site access requires both a Chrome origin grant and the Trust5 allowlist", async () => {
    let checks = 0;
    const hasPermission = async (pattern) => { checks += 1; return pattern === "https://allowed.example/*"; };
    assert.equal(await isSiteAccessGranted({ url: "https://allowed.example/path", mode: "any", containsPermission: hasPermission }), true);
    assert.equal(await isSiteAccessGranted({ url: "https://blocked.example/path", mode: "any", containsPermission: hasPermission }), false);
    assert.equal(await isSiteAccessGranted({ url: "https://allowed.example/path", mode: "allowlist", allowedSites: ["other.example"], containsPermission: hasPermission }), false);
    assert.equal(checks, 2, "blocked allowlist sites must not query Chrome permission");
});

test("manifest no longer auto-injects or requests every website at install time", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "../manifest.json"), "utf8"));
    assert.equal(manifest.host_permissions, undefined);
    assert.equal(manifest.content_scripts, undefined);
    assert.deepEqual(manifest.optional_host_permissions, ["http://*/*", "https://*/*"]);
    assert.ok(manifest.permissions.includes("scripting"));
    assert.ok(manifest.permissions.includes("debugger"), "debugger stays an explicit user-visible extension permission");
    const background = fs.readFileSync(path.join(__dirname, "../src/background/mainBackground.js"), "utf8");
    const chat = fs.readFileSync(path.join(__dirname, "../src/chat/ChatApp.jsx"), "utf8");
    assert.ok(background.includes('files: ["main.bundle.js"]'));
    assert.ok(chat.includes('files: ["main.bundle.js"]'));
    assert.ok(!background.includes('files: ["dist/main.bundle.js"]') && !chat.includes('files: ["dist/main.bundle.js"]'));
});
