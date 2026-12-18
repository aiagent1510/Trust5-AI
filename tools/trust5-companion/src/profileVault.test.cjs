const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createProfileVault, createDpapiProtector, validateBackup } = require("./profileVault");

function fixture() {
    const root = path.join(os.tmpdir(), "trust5-vault-test-" + process.pid + "-" + Math.random().toString(16).slice(2));
    const protector = {
        protect: async (value) => Buffer.from(value).map((byte) => byte ^ 0x5a),
        unprotect: async (value) => Buffer.from(value).map((byte) => byte ^ 0x5a)
    };
    return { root, vault: createProfileVault({ filePath: path.join(root, "profile.vault"), protector }) };
}
const sample = { schemaVersion: 1, exportedAt: "2026-01-01T00:00:00.000Z", preferences: { model: "local-model" }, apiKeys: { provider: "secret-value" } };

test("profile vault round-trips settings and API keys only through encrypted bytes", async () => {
    const { root, vault } = fixture();
    try {
        assert.equal(await vault.read(), null);
        const result = await vault.write(sample);
        assert.equal(result.encrypted, true);
        const disk = await fs.readFile(path.join(root, "profile.vault"), "utf8");
        assert.equal(disk.includes("secret-value"), false);
        assert.deepEqual(await vault.read(), sample);
        assert.equal((await vault.status()).exists, true);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("invalid backup shapes and schema versions are rejected", () => {
    assert.throws(() => validateBackup({}), /version|preferences/i);
    assert.throws(() => validateBackup({ ...sample, schemaVersion: 99 }), /version/i);
    assert.throws(() => validateBackup({ ...sample, apiKeys: [] }), /API key/i);
});

test("a damaged or undecryptable vault is never silently replaced", async () => {
    const { root, vault } = fixture();
    try {
        await fs.mkdir(root, { recursive: true });
        await fs.writeFile(path.join(root, "profile.vault"), "corrupt");
        await assert.rejects(vault.read(), /could not be decrypted/i);
        assert.equal(await fs.readFile(path.join(root, "profile.vault"), "utf8"), "corrupt");
    } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("Windows DPAPI CurrentUser protects and restores the profile payload", { skip: process.platform !== "win32" }, () => {
    const protector = createDpapiProtector();
    const original = Buffer.from("Trust5 profile secret round-trip");
    const encrypted = protector.protect(original);
    assert.notDeepEqual(encrypted, original);
    assert.deepEqual(protector.unprotect(encrypted), original);
});
