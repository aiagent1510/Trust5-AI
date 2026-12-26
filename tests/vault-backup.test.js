// Daily encrypted vault snapshot and restore when vault.json is missing.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Vault } from "../service/vault.mjs";
import { BACKUP_DIR_NAME, snapshotVault, restoreVaultFromSnapshot } from "../service/vault-backup.mjs";
import { createService } from "../service/server.mjs";

const KEY = "AIza-secret-value-1234567890";

test("vault keeps one encrypted snapshot per day and restores it when vault.json is gone", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-vault-backup-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const v = new Vault(dir);
  v.create("correct horse battery");
  v.upsertProvider({
    id: "google",
    name: "Google AI Studio (Gemini)",
    kind: "openai",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    apiKey: KEY,
  });
  const backups = join(dir, BACKUP_DIR_NAME);
  const names = readdirSync(backups);
  assert.equal(names.length, 1);
  assert.match(names[0], /^vault-\d{4}-\d{2}-\d{2}\.json$/);
  assert.equal(readFileSync(join(backups, names[0]), "utf8").includes(KEY), false, "snapshot holds no plain key");

  unlinkSync(join(dir, "vault.json"));
  const restored = restoreVaultFromSnapshot(dir);
  assert.equal(restored.restored, true);
  const again = new Vault(dir);
  again.unlock("correct horse battery");
  assert.equal(again.getProviderSecret("google").apiKey, KEY);

  // An existing vault is never replaced by a snapshot.
  assert.equal(restoreVaultFromSnapshot(dir).restored, false);
});

test("snapshotVault prunes old days and keeps the newest copies", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-vault-prune-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const vaultPath = join(dir, "vault.json");
  writeFileSync(vaultPath, '{"one":1}');
  for (const day of ["2026-12-20", "2026-12-21", "2026-12-22"]) {
    const res = snapshotVault(vaultPath, { keep: 2, now: () => new Date(`${day}T06:00:00Z`) });
    assert.equal(res.ok, true);
  }
  const names = readdirSync(join(dir, BACKUP_DIR_NAME)).sort();
  assert.deepEqual(names, ["vault-2026-12-21.json", "vault-2026-12-22.json"]);
});

test("restoreVaultFromSnapshot does nothing when there is no snapshot", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-vault-none-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.deepEqual(restoreVaultFromSnapshot(dir), { restored: false, file: "" });
});

test("createService puts the vault snapshot back when vault.json was deleted", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-vault-service-"));
  const first = createService({ dataDir: dir, token: "test-token" });
  first.vault.create("long enough passphrase");
  first.vault.upsertProvider({
    id: "google",
    name: "Google AI Studio (Gemini)",
    kind: "openai",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    apiKey: KEY,
  });
  await first.close();
  unlinkSync(join(dir, "vault.json"));
  const second = createService({ dataDir: dir, token: "test-token" });
  t.after(async () => {
    await second.close();
    rmSync(dir, { recursive: true, force: true });
  });
  assert.equal(second.vault.exists, true, "snapshot is put back on start");
  second.vault.unlock("long enough passphrase");
  assert.equal(second.vault.getProviderSecret("google").apiKey, KEY);
});

test("a missing snapshot folder is harmless for the service", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-vault-fresh-"));
  const app = createService({ dataDir: dir, token: "test-token" });
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  assert.equal(app.vault.exists, false);
  mkdirSync(join(dir, BACKUP_DIR_NAME), { recursive: true });
  assert.equal(restoreVaultFromSnapshot(dir).restored, false);
});
