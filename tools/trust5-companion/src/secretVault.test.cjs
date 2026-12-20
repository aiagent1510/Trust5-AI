const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createSecretVault, validateName } = require("./secretVault");

function fakeProtector() {
    return {
        protect: async (value) => "fake:" + Buffer.from(value, "utf8").toString("base64"),
        unprotect: async (blob) => {
            if (!blob.startsWith("fake:")) throw new Error("invalid protected blob");
            return Buffer.from(blob.slice(5), "base64").toString("utf8");
        },
    };
}

test("secret vault encrypts at rest, lists names and removes secrets", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-vault-"));
    const file = path.join(dir, "secrets.dpapi");
    const vault = createSecretVault({ file, ...fakeProtector() });
    try {
        await vault.set("provider.openai", "sk-live-secret-123");
        assert.equal(await vault.get("provider.openai"), "sk-live-secret-123");
        assert.deepEqual(await vault.list(), ["provider.openai"]);
        const raw = await fs.readFile(file, "utf8");
        assert.equal(raw.includes("sk-live-secret-123"), false);
        assert.deepEqual(await vault.remove("provider.openai"), { name: "provider.openai", removed: true });
        assert.equal(await vault.get("provider.openai"), null);
        assert.deepEqual(await vault.list(), []);
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
});

test("secret vault rejects bad names, oversized values and tampered files", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-vault-"));
    const file = path.join(dir, "secrets.dpapi");
    const vault = createSecretVault({ file, ...fakeProtector() });
    try {
        assert.throws(() => validateName("../escape"), /Secret name/);
        assert.throws(() => validateName("UPPERCASE"), /Secret name/);
        await assert.rejects(() => vault.set("provider.openai", "x".repeat(9000)), /up to 8192/);
        await vault.set("provider.openai", "secret");
        await fs.writeFile(file, JSON.stringify({ "provider.openai": "not-a-valid-blob" }), "utf8");
        await assert.rejects(() => vault.get("provider.openai"), /Could not decrypt secret/);
        await fs.writeFile(file, "{broken", "utf8");
        await assert.rejects(() => vault.get("provider.openai"), /unreadable or was modified/);
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
});

test("secret vault reports Windows-only when no DPAPI backend is available", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-vault-"));
    const vault = createSecretVault({ file: path.join(dir, "secrets.dpapi"), platform: "linux" });
    try {
        await assert.rejects(() => vault.set("provider.openai", "secret"), (error) => error.code === "WINDOWS_ONLY");
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
});
