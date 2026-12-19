const test = require("node:test");
const assert = require("node:assert/strict");
const { callChromeStorage } = require("../src/services/storage/chromeStorageUtils.cjs");

function fakeArea(method, callbackResult) {
    return {
        [method](...args) {
            const callback = args.at(-1);
            callback(callbackResult);
        },
    };
}

test("Chrome storage callback results resolve", async () => {
    const area = fakeArea("get", { preferences: { darkMode: true } });
    const result = await callChromeStorage(area, "get", [["preferences"]], () => null);
    assert.deepEqual(result, { preferences: { darkMode: true } });
});

test("Chrome storage lastError rejects rather than appearing successful", async () => {
    const area = fakeArea("set", undefined);
    await assert.rejects(
        callChromeStorage(area, "set", [{ key: "value" }], () => ({ message: "quota exceeded" })),
        /quota exceeded/
    );
});

test("synchronous Chrome API errors reject", async () => {
    const area = { get() { throw new Error("API unavailable"); } };
    await assert.rejects(callChromeStorage(area, "get", [[]], () => null), /API unavailable/);
});
