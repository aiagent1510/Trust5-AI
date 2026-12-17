const test = require("node:test");
const assert = require("node:assert/strict");
const { getProviderOriginPattern, requestProviderOriginPermission } = require("../src/options/providerOriginPermission.cjs");

test("provider permission scopes the grant to the endpoint hostname, not a broad host wildcard", () => {
    assert.equal(getProviderOriginPattern("https://opencode.ai/zen/v1"), "https://opencode.ai/*");
    assert.equal(getProviderOriginPattern("http://127.0.0.1:8082/v1"), "http://127.0.0.1/*");
    assert.equal(getProviderOriginPattern("http://[::1]:8082/v1"), "http://[::1]/*");
});

test("provider permission rejects unsafe endpoint URL forms", () => {
    for (const value of ["not a url", "ftp://api.example.com", "http://api.example.com/v1", "http://example.com:8080", "https://user:pass@example.com/v1", "https://api.example.com/v1?key=secret", "https://api.example.com/v1#fragment"]) {
        assert.throws(() => getProviderOriginPattern(value));
    }
});

test("provider permission is requested for one exact origin and denial is explicit", async () => {
    const calls = [];
    const permissions = { request(options, callback) { calls.push(options); callback(true); } };
    assert.equal(await requestProviderOriginPermission("https://opencode.ai/zen/v1", permissions, {}), "https://opencode.ai/*");
    assert.deepEqual(calls, [{ origins: ["https://opencode.ai/*"] }]);
    await assert.rejects(requestProviderOriginPermission("https://opencode.ai/v1", { request(_options, callback) { callback(false); } }, {}), /was not granted/);
});
