const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeAllowedDomain, isAllowedSite } = require("../src/background/agent/siteAccess.cjs");

test("domain normalization accepts host-only entries and strips www", () => {
    assert.equal(normalizeAllowedDomain("www.Example.com"), "example.com");
    assert.equal(normalizeAllowedDomain("https://example.com/"), "example.com");
    assert.equal(normalizeAllowedDomain("example.com/path"), "");
    assert.equal(normalizeAllowedDomain("user@example.com"), "");
});
test("allowlist matches the exact domain and its subdomains only", () => {
    const allow = ["example.com"];
    assert.equal(isAllowedSite("https://example.com", allow), true);
    assert.equal(isAllowedSite("https://www.example.com/path", allow), true);
    assert.equal(isAllowedSite("https://shop.eu.example.com", allow), true);
    assert.equal(isAllowedSite("https://notexample.com", allow), false);
    assert.equal(isAllowedSite("https://example.com.attacker.test", allow), false);
});
test("non-web browser pages and invalid URLs are always denied in allowlist mode", () => {
    for (const url of ["chrome://settings", "chrome-extension://abcdefghijklmnopabcdefghijklmnop/page.html", "file:///C:/secret.txt", "not a URL"]) {
        assert.equal(isAllowedSite(url, ["example.com"]), false);
    }
});
