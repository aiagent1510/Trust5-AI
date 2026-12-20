const test = require("node:test");
const assert = require("node:assert/strict");
const { mapWithConcurrency, mapSettledWithConcurrency } = require("./concurrency.cjs");

test("bounded mapper preserves item order and caps simultaneous provider calls", async () => {
    let active = 0;
    let peak = 0;
    const result = await mapWithConcurrency([0, 1, 2, 3, 4, 5], 2, async (item) => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, item % 2 ? 2 : 1));
        active -= 1;
        return item * 2;
    });
    assert.deepEqual(result, [0, 2, 4, 6, 8, 10]);
    assert.equal(peak, 2);
});

test("settled mapper captures sync and async failures without losing other agent reports", async () => {
    const settled = await mapSettledWithConcurrency(["ok", "sync", "async"], 2, (value) => {
        if (value === "sync") throw new Error("sync failure");
        if (value === "async") return Promise.reject(new Error("async failure"));
        return Promise.resolve("report");
    });
    assert.deepEqual(settled.map((item) => item.status), ["fulfilled", "rejected", "rejected"]);
    assert.equal(settled[0].value, "report");
    assert.match(settled[1].reason.message, /sync failure/);
    assert.match(settled[2].reason.message, /async failure/);
});

test("bounded mapper normalizes zero, fractional and invalid concurrency values", async () => {
    assert.deepEqual(await mapWithConcurrency([1, 2], 0, async (value) => value), [1, 2]);
    assert.deepEqual(await mapWithConcurrency([1, 2], 1.9, async (value) => value), [1, 2]);
    assert.deepEqual(await mapWithConcurrency([1, 2], Number.NaN, async (value) => value), [1, 2]);
});
