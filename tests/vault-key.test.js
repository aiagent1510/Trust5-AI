// Shared vault machine key: automatic create/unlock, DPAPI on Windows,
// owner-only fallback elsewhere, and passphrase-only vaults left locked.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Vault } from "../service/vault.mjs";
import {
  protectVaultPassphrase,
  unprotectVaultPassphrase,
  autoUnlockVault,
  autoUnlockVaultAsync,
  readVaultKey,
  VAULT_KEY_FILE,
} from "../service/vault-key.mjs";

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "trust5-vault-key-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("vault key: file-owner-only round trip never writes the passphrase raw", (t) => {
  const dir = tempDir(t);
  const pass = "p".repeat(48);
  const rec = protectVaultPassphrase(pass, { platform: "linux" });
  assert.equal(rec.scheme, "file-owner-only");
  assert.ok(!rec.data.includes(pass));
  assert.equal(unprotectVaultPassphrase(rec, { platform: "linux" }), pass);
  assert.throws(() => protectVaultPassphrase("short", { platform: "linux" }), /too short/);
  assert.ok(!existsSync(join(dir, VAULT_KEY_FILE)));
});

test("vault key: Windows DPAPI path sends the secret in the environment, not arguments", () => {
  const pass = "w".repeat(48);
  const calls = [];
  const exec = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return Buffer.from("sealed-value", "utf8").toString("base64");
  };
  const rec = protectVaultPassphrase(pass, { platform: "win32", exec });
  assert.equal(rec.scheme, "dpapi-current-user");
  assert.equal(rec.data, "sealed-value");
  assert.equal(calls[0].cmd, "powershell.exe");
  assert.ok(!calls[0].args.join(" ").includes(pass), "passphrase is not on the command line");
  assert.ok(calls[0].opts.env.TRUST5_VAULT_KEY_PAYLOAD);
});

test("autoUnlockVault creates a shared vault, seals the key and unlocks on restart", (t) => {
  const dir = tempDir(t);
  const v1 = new Vault(dir);
  const first = autoUnlockVault(v1, dir, { platform: "linux" });
  assert.equal(first.created, true);
  assert.equal(first.unlocked, true);
  assert.equal(v1.locked, false);
  assert.equal(existsSync(join(dir, VAULT_KEY_FILE)), true);
  v1.upsertProvider({ id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1/model", apiKey: "sk-shared-secret-1234567890" });
  const vaultRaw = readFileSync(join(dir, "vault.json"), "utf8");
  const keyRaw = readFileSync(join(dir, VAULT_KEY_FILE), "utf8");
  assert.ok(!vaultRaw.includes("sk-shared-secret-1234567890"));
  assert.ok(!keyRaw.includes("sk-shared-secret-1234567890"), "vault.key holds only the sealed random passphrase");
  const key = readVaultKey(dir, { platform: "linux" });
  assert.equal(key.exists, true);
  assert.ok(key.passphrase.length >= 32);

  // A new process (Vault instance) unlocks with the machine key.
  const v2 = new Vault(dir);
  assert.equal(v2.locked, true);
  const second = autoUnlockVault(v2, dir, { platform: "linux" });
  assert.equal(second.created, false);
  assert.equal(second.unlocked, true);
  assert.equal(v2.locked, false);
  assert.equal(v2.getProviderSecret("openai").apiKey, "sk-shared-secret-1234567890");
});

test("autoUnlockVault leaves a passphrase-only vault locked and untouched", (t) => {
  const dir = tempDir(t);
  const v1 = new Vault(dir);
  v1.create("my own passphrase");
  v1.upsertProvider({ id: "groq", name: "Groq", apiKey: "gsk_private_1234567890" });
  const v2 = new Vault(dir);
  const res = autoUnlockVault(v2, dir, { platform: "linux" });
  assert.equal(res.created, false);
  assert.equal(res.unlocked, false);
  assert.equal(v2.locked, true);
  assert.equal(existsSync(join(dir, VAULT_KEY_FILE)), false, "no machine key is written for a user vault");
  v2.unlock("my own passphrase");
  assert.equal(v2.getProviderSecret("groq").apiKey, "gsk_private_1234567890");
});

test("autoUnlockVault reports locked when the key file cannot open the vault", (t) => {
  const dir = tempDir(t);
  const v1 = new Vault(dir);
  v1.create("one passphrase here");
  // A wrong sealed key must not throw or overwrite the vault.
  const keyPath = join(dir, VAULT_KEY_FILE);
  writeFileSync(keyPath, JSON.stringify({ v: 1, scheme: "file-owner-only", data: Buffer.from("wrong passphrase value").toString("base64") }));
  const v2 = new Vault(dir);
  const res = autoUnlockVault(v2, dir, { platform: "linux" });
  assert.equal(res.unlocked, false);
  assert.equal(v2.locked, true);
});

test("autoUnlockVaultAsync recovers a broken automatic vault and keeps a backup", async (t) => {
  const dir = tempDir(t);
  const v1 = new Vault(dir);
  v1.create("original passphrase value");
  v1.upsertProvider({ id: "groq", name: "Groq", apiKey: "gsk_old_secret_1234567890" });
  writeFileSync(join(dir, VAULT_KEY_FILE), JSON.stringify({ v: 1, scheme: "file-owner-only", data: Buffer.from("wrong passphrase value").toString("base64") }));
  const v2 = new Vault(dir);
  const res = await autoUnlockVaultAsync(v2, dir, { platform: "linux" });
  assert.equal(res.recovered, true);
  assert.equal(res.created, true);
  assert.equal(res.unlocked, true);
  assert.equal(v2.locked, false);
  assert.equal(v2.getProviderSecret("groq"), null, "the new vault starts clean");
  const files = readdirSync(dir);
  assert.ok(files.some((f) => f.startsWith("vault.json.broken-")), "old vault is kept as a backup");
  assert.ok(files.some((f) => f.startsWith("vault.key.broken-")), "old key is kept as a backup");
  // The new automatic vault unlocks on the next start.
  const v3 = new Vault(dir);
  const next = await autoUnlockVaultAsync(v3, dir, { platform: "linux" });
  assert.equal(next.unlocked, true);
  assert.equal(v3.locked, false);
});

test("autoUnlockVaultAsync leaves a passphrase-only vault locked and untouched", async (t) => {
  const dir = tempDir(t);
  const v1 = new Vault(dir);
  v1.create("my own passphrase");
  const v2 = new Vault(dir);
  const res = await autoUnlockVaultAsync(v2, dir, { platform: "linux" });
  assert.equal(res.unlocked, false);
  assert.equal(v2.locked, true);
  assert.equal(readdirSync(dir).some((f) => f.includes("broken")), false);
});

test("autoUnlockVaultAsync does not leave a vault without a key when protection fails", async (t) => {
  const dir = tempDir(t);
  const v = new Vault(dir);
  await assert.rejects(() => autoUnlockVaultAsync(v, dir, {
    platform: "win32",
    exec: async () => { throw new Error("no dpapi"); },
  }), /no dpapi/);
  assert.equal(v.exists, false);
  assert.equal(existsSync(join(dir, VAULT_KEY_FILE)), false);
});
