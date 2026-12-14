const test = require("node:test");
const assert = require("node:assert/strict");
const { storageWriteError, describeError } = require("../src/services/storage/storageWriteUtils.cjs");

test("storage write errors identify the key, operation and underlying failure", () => {
    const error = storageWriteError("api-keys", "set", "QUOTA_BYTES quota exceeded");
    assert.ok(error instanceof Error);
    assert.match(error.message, /api-keys/);
    assert.match(error.message, /chrome\.storage/);
    assert.match(error.message, /QUOTA_BYTES quota exceeded/);
});

test("storage write errors accept Error objects and empty details", () => {
    const fromError = storageWriteError("preferences", "remove", new Error("the database is locked"));
    assert.match(fromError.message, /the database is locked/);
    assert.match(fromError.message, /remove/);

    const empty = storageWriteError("user-data", "set", "");
    assert.match(empty.message, /unknown storage failure/);

    const noKey = storageWriteError(null, "clear", "failure");
    assert.doesNotMatch(noKey.message, /for key/);
    assert.match(noKey.message, /clear/);
});

test("describeError keeps non-Error rejections useful instead of reporting 'Unknown error'", () => {
    assert.equal(describeError(new Error("boom")), "boom");
    assert.equal(describeError("plain string rejection"), "plain string rejection");
    assert.equal(describeError(undefined), "unknown error");
    assert.equal(describeError(null), "unknown error");
    assert.equal(describeError({ code: 42 }), "unknown error");
});
