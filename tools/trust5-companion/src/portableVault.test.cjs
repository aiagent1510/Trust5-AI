const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createPortableVault, encryptObject, decryptObject } = require("./portableVault.cjs");

test("portable provider vault encrypts secrets and supports passphrase transfer", async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-portable-vault-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const file = path.join(root, "provider.vault.json");
    const vault = createPortableVault({ filePath: file });
    assert.equal((await vault.status()).exists, false);
    await assert.rejects(() => vault.read(), /Unlock/);
    vault.setPassphrase("correct horse battery staple");
    await vault.write({ baseUrl: "https://api.example/v1", model: "test-model", apiKey: "provider-secret-value" });
    const ciphertext = await fs.readFile(file, "utf8");
    assert.equal(ciphertext.includes("provider-secret-value"), false);
    const imported = createPortableVault({ filePath: path.join(root, "imported.vault.json") });
    imported.setPassphrase("correct horse battery staple");
    await imported.importEncrypted(ciphertext);
    assert.deepEqual(await imported.read(), { baseUrl: "https://api.example/v1", model: "test-model", apiKey: "provider-secret-value" });
});
test("portable provider vault rejects wrong passphrases and weak passphrases", () => {
    const blob = encryptObject({ apiKey: "secret" }, "correct horse battery staple");
    assert.throws(() => decryptObject(blob, "incorrect passphrase"), /incorrect/);
    assert.throws(() => encryptObject({}, "short"), /at least 12/);
});
