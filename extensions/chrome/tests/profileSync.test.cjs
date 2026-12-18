const test = require("node:test");
const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const { encryptProfileSnapshot, decryptProfileSnapshot } = require("../src/services/storage/profileSync.cjs");

test("profile sync encrypts secrets so the Companion only stores ciphertext and restores them with the same pairing token", async () => {
    globalThis.crypto = webcrypto;
    const snapshot = { version: 1, updatedAt: "2026-12-19T12:00:00.000Z", categories: { apiKeys: { openai: "top-secret-api-key" }, preferences: { provider: "openai" } } };
    const encrypted = await encryptProfileSnapshot(snapshot, "a".repeat(64), snapshot.updatedAt);
    assert.equal(encrypted.version, 1);
    assert.doesNotMatch(JSON.stringify(encrypted), /top-secret-api-key/);
    assert.deepEqual(await decryptProfileSnapshot(encrypted, "a".repeat(64)), snapshot);
    await assert.rejects(decryptProfileSnapshot(encrypted, "b".repeat(64)), /same Trust5 Companion pairing token/);
});

test("profile sync rejects weak pairing tokens and malformed/oversize envelopes", async () => {
    globalThis.crypto = webcrypto;
    await assert.rejects(encryptProfileSnapshot({}, "short"), /pairing token/);
    await assert.rejects(decryptProfileSnapshot({ version: 1, updatedAt: "now", iv: "bad", ciphertext: "!!!" }, "a".repeat(64)), /malformed|initialization vector/i);
    await assert.rejects(encryptProfileSnapshot({ data: "x".repeat(4 * 1024 * 1024 + 10) }, "a".repeat(64)), /4 MB limit/);
});
