"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { isAuthorized } = require("./auth.cjs");
const token = "a".repeat(64);
test("live voice server requires a sufficiently long exact bearer token", () => {
    assert.equal(isAuthorized({ headers: { authorization: "Bearer " + token } }, token), true);
    assert.equal(isAuthorized({ headers: { authorization: "Bearer " + "b".repeat(64) } }, token), false);
    assert.equal(isAuthorized({ headers: {} }, token), false);
    assert.equal(isAuthorized({ headers: { authorization: token } }, token), false);
    assert.equal(isAuthorized({ headers: { authorization: "Bearer short" } }, "short"), false);
    assert.equal(isAuthorized({ headers: { authorization: "Bearer " + token + " extra" } }, token), false);
});
