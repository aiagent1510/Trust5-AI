// Daily snapshot of the shared vault. vault.json is already encrypted with
// AES-256-GCM, so a copy of it never holds plain keys. The helper keeps the
// newest snapshots in <dataDir>/backups and puts the newest one back when
// vault.json is missing (for example after a damaged or deleted file).

import { copyFileSync, existsSync, mkdirSync, readdirSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const BACKUP_DIR_NAME = "backups";
export const DEFAULT_KEEP = 7;
const SNAPSHOT_RE = /^vault-\d{4}-\d{2}-\d{2}\.json$/;

function dayStamp(now = new Date()) {
  try {
    return now.toISOString().slice(0, 10);
  } catch {
    return "0000-00-00";
  }
}

function snapshotNames(backupsDir) {
  try {
    return readdirSync(backupsDir).filter((name) => SNAPSHOT_RE.test(name)).sort();
  } catch {
    return [];
  }
}

/**
 * Copy vault.json to backups/vault-YYYY-MM-DD.json and prune old snapshots.
 * One snapshot per day (the same day is overwritten). Never throws.
 */
export function snapshotVault(vaultPath, { keep = DEFAULT_KEEP, now = () => new Date() } = {}) {
  if (!vaultPath || !existsSync(vaultPath)) return { ok: false, file: "" };
  try {
    const backups = join(dirname(vaultPath), BACKUP_DIR_NAME);
    mkdirSync(backups, { recursive: true, mode: 0o700 });
    const file = join(backups, `vault-${dayStamp(now())}.json`);
    copyFileSync(vaultPath, file);
    const max = Math.max(1, Number(keep) || DEFAULT_KEEP);
    const names = snapshotNames(backups);
    for (const name of names.slice(0, Math.max(0, names.length - max))) {
      try {
        unlinkSync(join(backups, name));
      } catch {
        /* prune is best effort */
      }
    }
    return { ok: true, file };
  } catch {
    return { ok: false, file: "" };
  }
}

/**
 * When vault.json is missing, copy the newest snapshot back. Never replaces
 * an existing vault. Never throws. Returns { restored, file }.
 */
export function restoreVaultFromSnapshot(dataDir) {
  if (!dataDir) return { restored: false, file: "" };
  const dir = resolve(String(dataDir));
  const vaultPath = join(dir, "vault.json");
  if (existsSync(vaultPath)) return { restored: false, file: "" };
  const backups = join(dir, BACKUP_DIR_NAME);
  const names = snapshotNames(backups);
  for (let i = names.length - 1; i >= 0; i--) {
    const from = join(backups, names[i]);
    try {
      copyFileSync(from, vaultPath);
      return { restored: true, file: from };
    } catch {
      /* try the next older snapshot */
    }
  }
  return { restored: false, file: "" };
}
