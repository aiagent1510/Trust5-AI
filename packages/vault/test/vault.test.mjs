import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  openVault,
  encryptValue,
  decryptValue,
  getProviders,
  envVarForProvider,
  vaultPaths,
  resetVault,
  vaultFileStatus,
  VaultCorruptError,
  VaultNewerVersionError,
} from "../src/index.mjs";

function makeDir() {
  return mkdtempSync(join(tmpdir(), "tf-vault-"));
}

test("AES-256-GCM encrypt/decrypt round trip and ciphertext differs from plaintext", () => {
  const key = Buffer.alloc(32, 7);
  const enc = encryptValue("sk-test-value-1234567890", key);
  assert.equal(enc.nonce.length, 12);
  assert.ok(!enc.ciphertext.toString("utf8").includes("sk-test"));
  assert.equal(decryptValue(enc.ciphertext, enc.nonce, key), "sk-test-value-1234567890");
  assert.throws(() => decryptValue(enc.ciphertext, enc.nonce, Buffer.alloc(32, 8)));
});

test("vault stores ciphertext on disk and returns masked or decrypted records", () => {
  const dataDir = makeDir();
  try {
    const vault = openVault({ dataDir });
    const saved = vault.saveProvider({ provider: "openai", value: "sk-proj-abcdefghijklmnopqrstuvwxyz123456", path: "C:\\Users\\me\\.env", at: "2026-12-23T10:00:00.000Z" });
    assert.equal(saved.created, true);
    const dup = vault.saveProvider({ provider: "openai", value: "sk-proj-abcdefghijklmnopqrstuvwxyz123456", path: "C:\\Users\\me\\Documents\\b.txt", at: "2026-12-23T11:00:00.000Z" });
    assert.equal(dup.created, false);
    assert.equal(dup.id, saved.id);

    const list = vault.listProviders();
    assert.equal(list.length, 1);
    assert.equal(list[0].first_seen_path, "C:\\Users\\me\\.env");
    assert.equal(list[0].last_seen_path, "C:\\Users\\me\\Documents\\b.txt");
    assert.equal(list[0].key_hash.length, 16);
    assert.ok(!JSON.stringify(list).includes("sk-proj-abcdefghijklmnopqrstuvwxyz123456"));

    const full = getProviders(vault);
    assert.equal(full.length, 1);
    assert.equal(full[0].apiKey, "sk-proj-abcdefghijklmnopqrstuvwxyz123456");
    assert.equal(full[0].baseUrl, "https://api.openai.com/v1");

    const raw = new DatabaseSync(join(dataDir, "vault.db"));
    const row = raw.prepare("SELECT key_ciphertext, key_nonce FROM providers").get();
    raw.close();
    assert.ok(!Buffer.from(row.key_ciphertext).toString("utf8").includes("sk-proj"));
    assert.equal(Buffer.from(row.key_nonce).length, 12);

    assert.deepEqual(vault.loadProvidersEnv(), { OPENAI_API_KEY: "sk-proj-abcdefghijklmnopqrstuvwxyz123456" });
    assert.equal(envVarForProvider("gemini"), "GEMINI_API_KEY");
    assert.equal(vault.saveProvider({ provider: "openai", value: "sk-proj-abcdefghijklmnopqrstuvwxyz123456" }).created, false);
    assert.equal(vault.listProviders().length, 1);
    vault.close();
    assert.equal(vaultFileStatus({ dataDir }).exists, true);
    resetVault({ dataDir, keepKey: true });
    assert.equal(vaultFileStatus({ dataDir }).exists, false);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("schema migration v0 to v1 adds missing columns and records schema_version", () => {
  const dataDir = makeDir();
  try {
    const paths = vaultPaths({ dataDir });
    const legacy = new DatabaseSync(paths.dbPath);
    legacy.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO meta(key,value) VALUES('schema_version','0');");
    legacy.close();
    const vault = openVault({ dataDir });
    assert.equal(vault.getMeta("schema_version"), "1");
    const cols = vault.db.prepare("PRAGMA table_info(providers)").all().map((c) => c.name);
    assert.ok(cols.includes("scopes"));
    vault.close();
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("newer schema version is refused with the documented message", () => {
  const dataDir = makeDir();
  try {
    const paths = vaultPaths({ dataDir });
    const db = new DatabaseSync(paths.dbPath);
    db.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO meta(key,value) VALUES('schema_version','99');");
    db.close();
    assert.throws(() => openVault({ dataDir }), (e) => e instanceof VaultNewerVersionError && /newer version/.test(e.message));
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("corrupt database raises VaultCorruptError", () => {
  const dataDir = makeDir();
  try {
    const paths = vaultPaths({ dataDir });
    writeFileSync(paths.dbPath, "this is not a sqlite database at all, only text");
    assert.throws(() => openVault({ dataDir }), (e) => e instanceof VaultCorruptError);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
