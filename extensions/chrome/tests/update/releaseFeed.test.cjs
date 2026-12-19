const test = require("node:test");
const assert = require("node:assert/strict");
const {
    parseVersion,
    channelFor,
    versionGt,
    isNewerThan,
} = require("../../src/services/update/releaseFeed.cjs");

test("parseVersion strips leading v and splits into components", () => {
    assert.deepEqual(parseVersion("v1.2.3"), { major: 1, minor: 2, patch: 3, raw: "1.2.3" });
    assert.deepEqual(parseVersion("1.0.0"), { major: 1, minor: 0, patch: 0, raw: "1.0.0" });
    assert.deepEqual(parseVersion("2.10.5-beta"), { major: 2, minor: 10, patch: 5, raw: "2.10.5-beta" });
});

test("channelFor classifies beta/rc as beta, everything else stable", () => {
    assert.equal(channelFor("v1.0.0"), "stable");
    assert.equal(channelFor("v1.0.1-beta.1"), "beta");
    assert.equal(channelFor("v2.0.0-rc.2"), "beta");
    assert.equal(channelFor("v0.1.0"), "stable");
});

test("versionGt compares semantic versions correctly", () => {
    assert.equal(versionGt("1.2.3", "1.2.2"), true);
    assert.equal(versionGt("1.2.3", "1.2.3"), false);
    assert.equal(versionGt("1.2.3", "1.3.0"), false);
    assert.equal(versionGt("2.0.0", "1.9.9"), true);
    assert.equal(versionGt("1.2.3", "1.2.3-beta"), false);
});

test("isNewerThan reports newer and equal/older correctly", () => {
    assert.equal(isNewerThan("1.1.0", "1.0.0"), true);
    assert.equal(isNewerThan("1.0.0", "1.0.0"), false);
    assert.equal(isNewerThan("0.9.0", "1.0.0"), false);
    assert.equal(isNewerThan("", "1.0.0"), false);
    assert.equal(isNewerThan("1.0.0", ""), false);
});
