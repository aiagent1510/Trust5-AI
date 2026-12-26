// One stable folder for Trust5 user data (shared vault, token, backups).
// It lives outside the install folder, so a Trust5 Setup update or a
// reinstall that replaces program files never loses keys.
//
//   Windows:        %APPDATA%\TrustFive
//   other systems:  ~/.trustfive  (or $XDG_CONFIG_HOME/trustfive)
//   TRUST5_DATA_DIR overrides the folder (tests, portable use).
//
// Older builds kept the vault inside the install folder in .service-data.
// The first time the helper or bridge uses the stable folder, the vault
// files are copied there (never moved), so an older helper that is still
// running keeps working.

import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const APP_DATA_FOLDER = "TrustFive";
export const LEGACY_DIR_NAME = ".service-data";

// Files worth carrying over from the old install-folder data directory.
export const CARRIED_FILES = [
  "vault.json",
  "vault.key",
  "vault.auto",
  "token.txt",
  "extension-id.txt",
  "trust5.db",
  "memory.json",
];

const SNAPSHOT_RE = /^vault-\d{4}-\d{2}-\d{2}\.json$/;

/** Stable data folder for this user. TRUST5_DATA_DIR wins when it is set. */
export function defaultDataDir({ env = process.env, platform = process.platform, home = homedir() } = {}) {
  const explicit = String(env.TRUST5_DATA_DIR || "").trim();
  if (explicit) return resolve(explicit);
  if (platform === "win32") {
    const appData = String(env.APPDATA || "").trim() || join(home, "AppData", "Roaming");
    return resolve(appData, APP_DATA_FOLDER);
  }
  const xdg = String(env.XDG_CONFIG_HOME || "").trim();
  if (xdg) return resolve(xdg, APP_DATA_FOLDER.toLowerCase());
  return resolve(home, `.${APP_DATA_FOLDER.toLowerCase()}`);
}

/**
 * Copy vault files from an older .service-data folder into the stable folder.
 * Existing files in the stable folder always win. Never throws.
 * Returns { migrated, copied } — copied is a list of names, never secrets.
 */
export function migrateLegacyData({ dir, legacyDir } = {}) {
  if (!dir || !legacyDir) return { migrated: false, copied: [] };
  const target = resolve(String(dir));
  const legacy = resolve(String(legacyDir));
  if (target === legacy) return { migrated: false, copied: [] };
  // Never overwrite a vault that already lives in the stable folder.
  if (existsSync(join(target, "vault.json")) || existsSync(join(target, "vault.key"))) {
    return { migrated: false, copied: [] };
  }
  const copied = [];
  try {
    mkdirSync(target, { recursive: true, mode: 0o700 });
    for (const name of CARRIED_FILES) {
      const from = join(legacy, name);
      const to = join(target, name);
      if (!existsSync(from) || existsSync(to)) continue;
      copyFileSync(from, to);
      copied.push(name);
    }
    // Carry the encrypted vault snapshots too (daily copies made by the helper).
    const oldBackups = join(legacy, "backups");
    if (existsSync(oldBackups) && statSync(oldBackups).isDirectory()) {
      const newBackups = join(target, "backups");
      mkdirSync(newBackups, { recursive: true, mode: 0o700 });
      for (const name of readdirSync(oldBackups)) {
        if (!SNAPSHOT_RE.test(name)) continue;
        const to = join(newBackups, name);
        if (existsSync(to)) continue;
        copyFileSync(join(oldBackups, name), to);
        copied.push(`backups/${name}`);
      }
    }
  } catch {
    // Best effort: an unwritable folder must not stop the helper.
  }
  return { migrated: copied.length > 0, copied };
}

/**
 * Resolve the data folder for the helper, bridge and native host. When
 * TRUST5_DATA_DIR is not set and rootDir is given, carry over an older
 * <rootDir>/.service-data vault once.
 */
export function resolveDataDir({ rootDir = "", env = process.env, platform = process.platform, home = homedir() } = {}) {
  const dir = defaultDataDir({ env, platform, home });
  if (!String(env.TRUST5_DATA_DIR || "").trim() && rootDir) {
    try {
      migrateLegacyData({ dir, legacyDir: join(resolve(String(rootDir)), LEGACY_DIR_NAME) });
    } catch {
      /* best effort */
    }
  }
  return dir;
}
