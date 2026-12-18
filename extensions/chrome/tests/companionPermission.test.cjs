const test = require("node:test");
const assert = require("node:assert/strict");
const { getCompanionOriginPattern, requestCompanionHostPermission } = require("../src/services/work/companionPermission.cjs");

test("Companion host access is restricted to the exact configured HTTP loopback host", () => {
    assert.equal(getCompanionOriginPattern("http://127.0.0.1:3216"), "http://127.0.0.1/*");
    assert.equal(getCompanionOriginPattern("http://[::1]:3216"), "http://[::1]/*");
    for (const unsafe of ["https://localhost:3216", "http://192.168.1.2:3216", "http://user:pass@localhost", "http://localhost:3216?token=x", "bad-url"]) assert.throws(() => getCompanionOriginPattern(unsafe));
});

test("Companion origin access is requested on one precise host and denial is explicit", async () => {
    const calls = [];
    const permissions = { request(options, callback) { calls.push(options); callback(true); } };
    assert.equal(await requestCompanionHostPermission("http://localhost:3216", permissions, {}), "http://localhost/*");
    assert.deepEqual(calls, [{ origins: ["http://localhost/*"] }]);
    await assert.rejects(requestCompanionHostPermission("http://localhost:3216", { request(_options, callback) { callback(false); } }, {}), /Grant access/);
});
