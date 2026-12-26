// Encrypted profile backup: round-trip, wrong passphrase, tamper detection.
import test from "node:test";
import assert from "node:assert/strict";
import {
  encryptBackup,
  decryptBackup,
  isEncryptedBackup,
  ENCRYPTED_BACKUP_TOOL,
  MIN_PASSPHRASE_LENGTH,
} from "../src/common/backup-crypto.js";

const sample = {
  tool: "trust5-full-backup",
  version: 1,
  config: { providers: [{ id: "p1", apiKey: "sk-secret-value" }], settings: { autonomy: "ask" } },
  vault: [{ value: "sk-vault-key" }],
  memories: [{ text: "Prefers trains — ünïcode ✓" }],
};

test("encrypted backup: round-trip hides secrets and restores the same data", async () => {
  // Low iteration count only to keep the unit test fast; the default is used in production.
  const env = await encryptBackup(sample, "correct horse battery", { iterations: 10000 });
  assert.equal(env.tool, ENCRYPTED_BACKUP_TOOL);
  assert.equal(isEncryptedBackup(env), true);
  assert.equal(isEncryptedBackup(sample), false);
  const onDisk = JSON.stringify(env);
  assert.ok(!onDisk.includes("sk-secret-value"), "plaintext key must not be in the envelope");
  assert.ok(!onDisk.includes("Prefers trains"));
  const back = await decryptBackup(env, "correct horse battery");
  assert.deepEqual(back, sample);
});

test("encrypted backup: two exports with the same passphrase differ (random salt and IV)", async () => {
  const a = await encryptBackup(sample, "correct horse battery", { iterations: 10000 });
  const b = await encryptBackup(sample, "correct horse battery", { iterations: 10000 });
  assert.notEqual(a.salt, b.salt);
  assert.notEqual(a.iv, b.iv);
  assert.notEqual(a.ciphertext, b.ciphertext);
});

test("encrypted backup: wrong passphrase and tampered file are refused", async () => {
  const env = await encryptBackup(sample, "correct horse battery", { iterations: 10000 });
  await assert.rejects(() => decryptBackup(env, "wrong passphrase"), /Wrong passphrase/);
  // Flip one byte of the ciphertext.
  const raw = atob(env.ciphertext);
  const changed = raw.slice(0, 4) + String.fromCharCode(raw.charCodeAt(4) ^ 1) + raw.slice(5);
  await assert.rejects(() => decryptBackup({ ...env, ciphertext: btoa(changed) }, "correct horse battery"), /Wrong passphrase/);
  // Changing the iteration count changes the derived key, so decryption fails.
  await assert.rejects(() => decryptBackup({ ...env, iterations: 99999 }, "correct horse battery"), /Wrong passphrase/);
  await assert.rejects(() => decryptBackup({ tool: "trust5-full-backup", config: {} }, "x"), /not a Trust5 encrypted backup/);
});

test("encrypted backup: short passphrases and bad iteration counts are refused", async () => {
  assert.ok(MIN_PASSPHRASE_LENGTH >= 8);
  await assert.rejects(() => encryptBackup(sample, "short"), /at least/);
  await assert.rejects(() => encryptBackup(sample, "long enough pass", { iterations: 10 }), /too low/);
  const env = await encryptBackup(sample, "long enough pass", { iterations: 10000 });
  await assert.rejects(() => decryptBackup({ ...env, iterations: 100000000 }, "long enough pass"), /invalid iteration/);
  await assert.rejects(() => decryptBackup({ ...env, kdf: "MD5" }, "long enough pass"), /Unsupported/);
});
