// Canonical TrustFive Agent paths. On Windows the data folder is
// %APPDATA%\TrustFive. Tests and Linux development can override it with
// TRUST5_DATA_DIR or an explicit dataDir option.

import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const APP_FOLDER_NAME = "TrustFive";

/** Return the per-user TrustFive data folder. */
export function defaultDataDir(env = process.env, platform = process.platform) {
  if (env.TRUST5_DATA_DIR && String(env.TRUST5_DATA_DIR).trim()) {
    return resolve(String(env.TRUST5_DATA_DIR).trim());
  }
  if (platform === "win32") {
    const appData = env.APPDATA || join(env.USERPROFILE || homedir(), "AppData", "Roaming");
    return join(appData, APP_FOLDER_NAME);
  }
  if (env.XDG_CONFIG_HOME && String(env.XDG_CONFIG_HOME).trim()) {
    return join(resolve(String(env.XDG_CONFIG_HOME).trim()), APP_FOLDER_NAME);
  }
  return join(homedir(), `.${APP_FOLDER_NAME.toLowerCase()}`);
}

/** Return every path used by the vault, consent store and logs. */
export function vaultPaths({ dataDir, env = process.env, platform = process.platform } = {}) {
  const dir = dataDir ? resolve(String(dataDir)) : defaultDataDir(env, platform);
  return {
    dataDir: dir,
    dbPath: join(dir, "vault.db"),
    keyPath: join(dir, "key.bin"),
    lockPath: join(dir, "vault.lock"),
    consentPath: join(dir, "consent.json"),
    logDir: join(dir, "logs"),
  };
}
