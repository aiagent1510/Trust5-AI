// Consent storage. The scanner reads only roots the user explicitly grants.
// Consent is persisted per root in %APPDATA%\TrustFive\consent.json and in the
// vault consent table.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { defaultDataDir, vaultPaths } from "../../vault/src/index.mjs";

export function defaultRoots({ env = process.env, platform = process.platform, dataDir } = {}) {
  const home = env.USERPROFILE || env.HOME || homedir();
  const appData = env.APPDATA || (platform === "win32" ? join(home, "AppData", "Roaming") : join(home, ".config"));
  const tfData = dataDir ? resolve(String(dataDir)) : defaultDataDir(env, platform);
  return [
    { root: join(home, "Desktop"), label: "Desktop", kind: "directory" },
    { root: join(home, "Documents"), label: "Documents", kind: "directory" },
    { root: join(home, "Downloads"), label: "Downloads", kind: "directory" },
    { root: join(home, ".env"), label: ".env file", kind: "file" },
    { root: tfData || join(appData, "TrustFive"), label: "TrustFive data", kind: "directory" },
  ];
}

export function readConsentMap(dataDir, env = process.env, platform = process.platform) {
  const paths = vaultPaths({ dataDir, env, platform });
  try {
    const parsed = JSON.parse(readFileSync(paths.consentPath, "utf8"));
    if (parsed && typeof parsed === "object" && parsed.roots && typeof parsed.roots === "object") {
      return { version: 1, roots: { ...parsed.roots } };
    }
  } catch { /* missing or damaged consent file means no consent yet */ }
  return { version: 1, roots: {} };
}

export function writeConsentMap(dataDir, map, env = process.env, platform = process.platform) {
  const paths = vaultPaths({ dataDir, env, platform });
  mkdirSync(paths.dataDir, { recursive: true, mode: 0o700 });
  const tmp = `${paths.consentPath}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ version: 1, roots: map.roots || {} }, null, 2), { mode: 0o600 });
  renameSync(tmp, paths.consentPath);
}

export function setConsent(dataDir, updates, env = process.env, platform = process.platform) {
  const map = readConsentMap(dataDir, env, platform);
  const at = new Date().toISOString();
  for (const item of Array.isArray(updates) ? updates : []) {
    const root = resolve(String(typeof item === "string" ? item : item && item.root || ""));
    if (!root) continue;
    const granted = typeof item === "object" && item ? item.granted !== false : true;
    map.roots[root] = { granted, granted_at: (item && item.granted_at) || at };
  }
  writeConsentMap(dataDir, map, env, platform);
  return map;
}

export function getConsentState({ dataDir, env = process.env, platform = process.platform, vault = null } = {}) {
  const map = readConsentMap(dataDir, env, platform);
  const roots = defaultRoots({ env, platform, dataDir });
  const known = new Set(roots.map((r) => r.root));
  for (const [root, entry] of Object.entries(map.roots)) {
    if (!known.has(root)) roots.push({ root, label: root, kind: existsSync(root) ? "path" : "path" });
  }
  return roots.map((r) => {
    const fileEntry = map.roots[r.root];
    const vaultGranted = vault ? !!vault.isRootConsented(r.root) : false;
    const granted = fileEntry ? fileEntry.granted !== false : vaultGranted;
    return {
      ...r,
      granted,
      granted_at: (fileEntry && fileEntry.granted_at) || null,
      exists: existsSync(r.root),
    };
  });
}

export function isConsentGranted({ dataDir, root, env = process.env, platform = process.platform, vault = null } = {}) {
  const resolved = resolve(String(root || ""));
  const map = readConsentMap(dataDir, env, platform);
  const entry = map.roots[resolved];
  if (entry) return entry.granted !== false;
  if (vault) return !!vault.isRootConsented(resolved);
  return false;
}
