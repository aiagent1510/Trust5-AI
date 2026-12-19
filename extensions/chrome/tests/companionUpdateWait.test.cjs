"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { waitForCompanionUpdate, compareStableVersions } = require("../src/services/work/companionUpdateWait.cjs");

test("Companion update verification survives the service restart gap", async () => {
    const states = [
        new Error("connection refused while Companion restarts"),
        { currentVersion: "1.0.2", latestVersion: "1.0.3", updateAvailable: true },
        { currentVersion: "1.0.3", latestVersion: "1.0.3", updateAvailable: false },
    ];
    const result = await waitForCompanionUpdate({
        targetVersion: "1.0.3",
        attempts: 4,
        intervalMs: 1,
        sleep: async () => {},
        check: async () => {
            const state = states.shift();
            if (state instanceof Error) throw state;
            return state;
        },
    });

    assert.deepEqual(result, {
        verified: true,
        currentVersion: "1.0.3",
        latestVersion: "1.0.3",
        updateAvailable: false,
        attempts: 3,
    });
});

test("a later stable release also satisfies the requested update", async () => {
    const result = await waitForCompanionUpdate({
        targetVersion: "1.0.3",
        attempts: 1,
        check: async () => ({ currentVersion: "1.0.4", latestVersion: "1.0.4", updateAvailable: false }),
    });
    assert.equal(result.verified, true);
    assert.equal(result.currentVersion, "1.0.4");
});

test("semantic version comparison is numeric and accepts a v prefix", () => {
    assert.equal(compareStableVersions("1.10.0", "1.9.9"), 1);
    assert.equal(compareStableVersions("v1.0.3", "1.0.3"), 0);
    assert.equal(compareStableVersions("1.0.2", "1.0.3"), -1);
    assert.equal(compareStableVersions("main", "1.0.3"), null);
});

test("verification times out explicitly instead of claiming success", async () => {
    const result = await waitForCompanionUpdate({
        targetVersion: "1.0.3",
        attempts: 2,
        intervalMs: 1,
        sleep: async () => {},
        check: async () => ({ currentVersion: "1.0.2", latestVersion: "1.0.3", updateAvailable: true }),
    });
    assert.equal(result.verified, false);
    assert.equal(result.targetVersion, "1.0.3");
    assert.equal(result.attempts, 2);
});

test("invalid verification configuration is rejected", async () => {
    await assert.rejects(() => waitForCompanionUpdate({ targetVersion: "main", check: async () => ({}) }), /valid target Companion version/);
    await assert.rejects(() => waitForCompanionUpdate({ targetVersion: "1.0.3" }), /status check function/);
});
