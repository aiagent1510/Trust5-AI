const test = require("node:test");
const assert = require("node:assert/strict");

// Mock chrome.storage before requiring the manager.
const storage = new Map();
global.chrome = {
    storage: {
        local: {
            get: async (key) => {
                if (typeof key === "string") return { [key]: storage.get(key) };
                const out = {};
                for (const k of key) out[k] = storage.get(k);
                return out;
            },
            set: async (items) => {
                for (const [k, v] of Object.entries(items)) storage.set(k, v);
            },
        },
    },
};

const { updateManager, CURRENT_VERSION, DEFAULT_CHANNEL } = require("../../src/services/update/updateManager.cjs");

test("default settings are stable channel, idle, no update available", async () => {
    storage.clear();
    const s = await updateManager.readSettings();
    assert.equal(s.channel, DEFAULT_CHANNEL);
    assert.equal(s.state, "idle");
    assert.equal(s.updateAvailable, false);
    assert.equal(CURRENT_VERSION, "0.1.0");
});

test("setChannel persists and readSettings reflects it", async () => {
    await updateManager.setChannel("beta");
    const s = await updateManager.readSettings();
    assert.equal(s.channel, "beta");
    await updateManager.setChannel("stable");
    assert.equal((await updateManager.readSettings()).channel, "stable");
});

test("clearPending resets state", async () => {
    await updateManager.writeSettings({ state: "updating", updateAvailable: true, targetVersion: "1.0.0" });
    await updateManager.clearPending();
    const s = await updateManager.readSettings();
    assert.equal(s.state, "idle");
    assert.equal(s.updateAvailable, false);
    assert.equal(s.targetVersion, null);
});
