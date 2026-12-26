// The one-file full backup: shape, filename, and the data-URL encoding a
// service worker needs (MV3 workers have no URL.createObjectURL, so a
// base64 data: URL is the download vehicle). Shared by the options page's
// manual Export-everything and the daily automatic backup, so the two can
// never drift apart.

export const FULL_BACKUP_TOOL = "trust5-full-backup";
export const FULL_BACKUP_VERSION = 1;
export const AUTO_BACKUP_ALARM = "trust5.autobackup.v1";
export const AUTO_BACKUP_DIR = "Trust5 Backups";
export const LAST_AUTO_BACKUP_KEY = "trust5.lastAutoBackup.v1";

/**
 * Build the backup payload. `grab(key)` must resolve the raw value stored
 * under that storage key (chrome.storage.local.get on the extension side —
 * passed in so this stays testable). `extras` carries the in-memory state
 * the caller owns: { config, vault, freewalk, scoutLog }.
 */
export async function buildFullBackupPayload(grab, extras) {
  const payload = {
    tool: FULL_BACKUP_TOOL,
    version: FULL_BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    config: extras.config,
    vault: extras.vault,
    usage: (await grab("usageKey")) || {},
    freewalk: extras.freewalk || [],
    taskRuns: (await grab("taskRunsKey")) || {},
    routineLog: (await grab("routineLogKey")) || [],
    activityLog: (await grab("activityLogKey")) || [],
    inbox: (await grab("inboxKey")) || [],
    memories: (await grab("memoryKey")) || [],
    scout: extras.scoutLog || [],
    hosts: (await grab("hostsKey")) || [],
  };
  return payload;
}

/**
 * Strip secret material from a payload before it is written to a plain file
 * (the daily automatic backup in Downloads). Keys stay in the encrypted
 * vault and in the password-protected "Export encrypted" file; the plain
 * daily copy only carries settings, providers without keys, prompts, notes
 * and history. Pure: never changes the input object.
 */
// Config blocks whose secret field is removed from a plain backup (besides
// the per-provider apiKey/keys). Keep this list in step with every block that
// holds a token, key or webhook URL.
const SECRET_FIELDS = [
  ["webSearch", "apiKey"],
  ["email", "apiKey"],
  ["github", "token"],
  ["notify", "webhookUrl"],
  ["sms", "authToken"],
  ["remote", "telegramToken"],
];

export function redactSecretsForBackup(payload) {
  const src = payload && typeof payload === "object" ? payload : {};
  let config = src.config;
  if (config && typeof config === "object") {
    config = { ...config };
    if (Array.isArray(config.providers)) {
      config.providers = config.providers.map((p) => {
        if (!p || typeof p !== "object") return p;
        const { apiKey, keys, ...rest } = p;
        return rest;
      });
    }
    for (const [block, field] of SECRET_FIELDS) {
      const b = config[block];
      if (b && typeof b === "object" && field in b) {
        const { [field]: _drop, ...rest } = b;
        config[block] = rest;
      }
    }
    if (Array.isArray(config.mcpServers)) {
      config.mcpServers = config.mcpServers.map((m) => {
        if (!m || typeof m !== "object" || !("authToken" in m)) return m;
        const { authToken, ...rest } = m;
        return rest;
      });
    }
  }
  return { ...src, config, vault: [], keysRedacted: true };
}

/**
 * Importing a plain (redacted) backup must not wipe secrets already saved in
 * this browser. A secret field missing from the file keeps the local value;
 * an explicit value in the file (encrypted or manual export) wins.
 */
export function keepLocalSecrets(incoming, current) {
  const out = { ...(incoming && typeof incoming === "object" ? incoming : {}) };
  for (const [block, field] of SECRET_FIELDS) {
    const inBlock = out[block];
    const cur = current && current[block];
    if (
      inBlock &&
      typeof inBlock === "object" &&
      inBlock[field] === undefined &&
      cur &&
      typeof cur === "object" &&
      cur[field] !== undefined
    ) {
      out[block] = { ...inBlock, [field]: cur[field] };
    }
  }
  if (Array.isArray(out.mcpServers) && current && Array.isArray(current.mcpServers)) {
    out.mcpServers = out.mcpServers.map((m) => {
      if (!m || typeof m !== "object" || m.authToken !== undefined) return m;
      const old = current.mcpServers.find((c) => c && c.id === m.id) || current.mcpServers.find((c) => c && c.name === m.name);
      return old && old.authToken !== undefined ? { ...m, authToken: old.authToken } : m;
    });
  }
  return out;
}

/** `trust5-full-backup-YYYY-MM-DD.json` — sortable, one per day, uniquified
 *  by the downloads API when several land the same day. */
export function backupFilename(now = new Date()) {
  return `trust5-full-backup-${now.toISOString().slice(0, 10)}.json`;
}

/** Full path inside the Downloads folder for automatic backups. */
export function autoBackupPath(now = new Date()) {
  return `${AUTO_BACKUP_DIR}/${backupFilename(now)}`;
}

// JSON → base64 data: URL, unicode-safe. In a service worker btoa exists,
// TextEncoder exists, createObjectURL does not — hence this route.
export function jsonToDownloadUrl(obj) {
  const json = JSON.stringify(obj, null, 2);
  const bytes = new TextEncoder().encode(json);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return "data:application/json;base64," + btoa(bin);
}
