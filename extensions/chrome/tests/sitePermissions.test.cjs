const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { checkSiteAccess, originPatternForUrl, hostMatchesDomain, normalizeDomain, domainFromUrl } = require("../src/services/security/sitePermissionsUtils.cjs");

const root = path.join(__dirname, "..");

test("manifest uses optional per-site host access instead of all-site access", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
    assert.equal(manifest.host_permissions, undefined);
    assert.equal(manifest.content_scripts, undefined);
    assert.deepEqual(manifest.optional_host_permissions, ["http://*/*", "https://*/*"]);
    assert.ok(manifest.permissions.includes("scripting"));
    assert.ok(manifest.permissions.includes("activeTab"));
    assert.ok(manifest.permissions.includes("debugger"), "debugger stays required for browser control and must be disclosed");
    assert.equal(JSON.stringify(manifest).includes("<all_urls>"), false);
});

test("site permission helpers build one-origin patterns and validate domains", () => {
    assert.equal(originPatternForUrl("https://Example.com:8443/path?q=1"), "https://example.com/*");
    assert.equal(originPatternForUrl("http://localhost:3000/"), "http://localhost/*");
    assert.equal(originPatternForUrl("chrome://extensions"), null);
    assert.equal(originPatternForUrl("file:///C:/secret.txt"), null);
    assert.equal(originPatternForUrl("https://user:pass@example.com"), null);
    assert.equal(normalizeDomain("www.example.com"), "example.com");
    assert.equal(normalizeDomain("https://example.com/"), "example.com");
    assert.equal(normalizeDomain("example.com/path"), "");
    assert.equal(domainFromUrl("https://sub.example.com/page"), "sub.example.com");
    assert.equal(hostMatchesDomain("docs.example.com", "example.com"), true);
    assert.equal(hostMatchesDomain("notexample.com", "example.com"), false);
});

test("site allowlist mode blocks unlisted domains and allows subdomains", () => {
    const preferences = { sitePermissionMode: "allowlist", allowedSites: ["example.com"] };
    const allowed = checkSiteAccess("https://docs.example.com/page", preferences);
    assert.equal(allowed.allowed, true);
    assert.equal(allowed.pattern, "https://docs.example.com/*");
    const blocked = checkSiteAccess("https://other.test/page", preferences);
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.reason, "allowlist");
    const blockedFile = checkSiteAccess("file:///C:/secret.txt", preferences);
    assert.equal(blockedFile.allowed, false);
    assert.equal(blockedFile.reason, "unsupported_url");
    const any = checkSiteAccess("https://other.test/page", { sitePermissionMode: "any", allowedSites: [] });
    assert.equal(any.allowed, true);
});
