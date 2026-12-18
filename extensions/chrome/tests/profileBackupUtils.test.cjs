const test = require("node:test");
const assert = require("node:assert/strict");
const { createProfileBackup, prepareProfileRestore, applyProfileRestore } = require("../src/services/storage/profileBackupUtils.cjs");

test("profile backup excludes machine-specific Companion connection and pairing data", () => {
    const backup = createProfileBackup({ theme: "dark", companionBaseUrl: "http://127.0.0.1:43127", companionApiMode: "platform", profileSyncEnabled: true }, { openai: "secret", companion_token: "pairing-secret" });
    assert.deepEqual(backup, { schemaVersion: 1, preferences: { theme: "dark" }, apiKeys: { openai: "secret" } });
});

test("profile restore validates known keys and preserves the destination Companion pairing", () => {
    const backup = { schemaVersion: 1, preferences: { theme: "light", companionApiMode: "legacy" }, apiKeys: { openai: "restored", companion_token: "other-machine-token" } };
    const changes = prepareProfileRestore(backup, { theme: "dark", companionApiMode: "platform" }, { openai: "old", companion_token: "local-token" });
    assert.deepEqual(changes.map(({ category, key, value }) => ({ category, key, value })), [
        { category: "Preferences", key: "theme", value: "light" },
        { category: "ApiKeys", key: "openai", value: "restored" },
    ]);
    assert.throws(() => prepareProfileRestore({ ...backup, preferences: { missingField: 1 } }, { theme: "dark" }, { openai: "old" }), /unsupported setting/);
});

test("profile restore rolls back already written settings if a storage write fails", async () => {
    const changes = prepareProfileRestore({ schemaVersion: 1, preferences: { theme: "light" }, apiKeys: { openai: "new" } }, { theme: "dark" }, { openai: "old" });
    const saved = { theme: "dark", openai: "old" };
    const calls = [];
    await assert.rejects(applyProfileRestore(changes, async (category, key, value) => {
        calls.push([category, key, value]);
        if (key === "openai" && value === "new") throw new Error("write failed");
        saved[key] = value;
    }), /Local changes were reverted/);
    assert.deepEqual(saved, { theme: "dark", openai: "old" });
    assert.deepEqual(calls.slice(-2), [["ApiKeys", "openai", "old"], ["Preferences", "theme", "dark"]]);
});
