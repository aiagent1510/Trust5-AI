const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { getOriginPermissionPattern, isSiteAccessGranted, getActiveAgentTabIds } = require("../src/background/siteAccess.cjs");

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

test("unsupported pages and revoked origin grants fail closed", async () => {
    let granted = true;
    const containsPermission = async () => granted;
    assert.equal(await isSiteAccessGranted({ url: "https://docs.example.com", containsPermission }), true);
    granted = false;
    assert.equal(await isSiteAccessGranted({ url: "https://docs.example.com", containsPermission }), false);
    assert.equal(await isSiteAccessGranted({ url: "chrome://settings", containsPermission }), false);
});

test("allowlist edits are applied immediately and active debugger/agent tabs are both revalidated", async () => {
    let allowedSites = ["example.com"];
    const args = { url: "https://app.example.com", mode: "allowlist", containsPermission: async () => true };
    assert.equal(await isSiteAccessGranted({ ...args, allowedSites }), true);
    allowedSites = [];
    assert.equal(await isSiteAccessGranted({ ...args, allowedSites }), false);
    assert.deepEqual(getActiveAgentTabIds({ debuggerTabId: 12, browserAgentTabId: 12 }), [12]);
    assert.deepEqual(getActiveAgentTabIds({ debuggerTabId: 12, browserAgentTabId: 19 }), [12, 19]);
    assert.deepEqual(getActiveAgentTabIds({ debuggerTabId: undefined, browserAgentTabId: null }), []);
});

test("navigation, permission revocation, preference changes, and panel close are wired to revalidate or clean up", () => {
    const background = fs.readFileSync(path.join(__dirname, "../src/background/mainBackground.js"), "utf8");
    assert.match(background, /chrome\.tabs\.onUpdated\.addListener\([\s\S]*?injectContentScriptForTab\(tab\)/);
    assert.match(background, /chrome\.permissions\.onRemoved\.addListener\(revalidateAgentTabAccess\)/);
    assert.match(background, /chrome\.storage\.onChanged\.addListener\([\s\S]*?revalidateAgentTabAccess\(\)/);
    assert.match(background, /message\.type === "PANEL_CLOSED"[\s\S]*?TRUST5_DISABLE_CONTENT_SCRIPT[\s\S]*?cleanupDebuggerHandler\(\)/);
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
