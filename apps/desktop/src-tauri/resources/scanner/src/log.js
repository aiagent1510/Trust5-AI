// Agent log: %APPDATA%\TrustFive\logs\agent-YYYYMMDD.log.
// Daily files, keep 7 days, redact every key-like value before writing.
// Never pass full key values to this module.

import { appendFileSync, mkdirSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { redactKeyValues } from "./patterns.js";
import { hashKey } from "../../vault/src/vault.mjs";

const FORBIDDEN_FIELDS = /^(value|apikey|api_key|key|secret|password|passphrase|key_ciphertext|rawkey|credential)$/i;

function toDate(now) {
  if (typeof now === "function") {
    const v = now();
    return v instanceof Date ? v : new Date(v);
  }
  if (now instanceof Date) return now;
  return new Date();
}

export function logFileName(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `agent-${y}${m}${d}.log`;
}

export function logFilePath(dataDir, date = new Date()) {
  return join(dataDir, "logs", logFileName(date));
}

export function pruneOldLogs(dataDir, nowDate = new Date(), { keepDays = 7 } = {}) {
  const removed = [];
  const dir = join(dataDir, "logs");
  let names = [];
  try { names = readdirSync(dir); } catch { return removed; }
  const cutoff = nowDate.getTime() - keepDays * 24 * 60 * 60 * 1000;
  for (const name of names) {
    if (!/^agent-\d{8}\.log$/.test(name)) continue;
    let ts = NaN;
    try { ts = statSync(join(dir, name)).mtimeMs; } catch { continue; }
    if (Number.isFinite(ts) && ts < cutoff) {
      try { unlinkSync(join(dir, name)); removed.push(name); } catch { /* ignore */ }
    }
  }
  return removed;
}

function scrubValue(value) {
  if (value === null || value === undefined) return "";
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return redactKeyValues(text, hashKey).replace(/[\r\n]+/g, " ").slice(0, 500);
}

export function createLogger({ dataDir, now = () => new Date(), write = appendFileSync } = {}) {
  let lastPruneDay = "";
  const log = (level, component, event, fields = {}) => {
    if (!dataDir) return;
    try {
      const date = toDate(now);
      const day = logFileName(date);
      if (day !== lastPruneDay) {
        lastPruneDay = day;
        pruneOldLogs(dataDir, date);
      }
      const dir = join(dataDir, "logs");
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const parts = [`ts=${date.toISOString()}`, `level=${level}`, `component=${component}`, `event=${event}`];
      for (const [key, value] of Object.entries(fields || {})) {
        if (value === undefined) continue;
        if (FORBIDDEN_FIELDS.test(key)) {
          parts.push(`${key}=<redacted>`);
          continue;
        }
        const safe = typeof value === "string" ? scrubValue(value) : /^[a-z0-9_]+$/i.test(key) ? scrubValue(value) : scrubValue(value);
        parts.push(`${key}=${JSON.stringify(safe)}`);
      }
      write(join(dir, day), `${parts.join(" ")}\n`, { mode: 0o600 });
    } catch {
      /* logging must never break a scan */
    }
  };
  return {
    info: (component, event, fields) => log("INFO", component, event, fields),
    warn: (component, event, fields) => log("WARN", component, event, fields),
    error: (component, event, fields) => log("ERROR", component, event, fields),
    line: (level, component, event, fields) => log(level, component, event, fields),
  };
}
