// TrustFive Agent SQLite vault.
//
// One local SQLite database holds every provider key. API keys are encrypted
// with AES-256-GCM before they touch the database. The 32-byte key lives in
// key.bin, sealed with Windows DPAPI (CurrentUser) on Windows.
//
// Concurrency: SQLite runs in WAL mode with a 5000 ms busy_timeout. If WAL is
// unavailable (for example a network drive), writes use vault.lock with a 10 s
// timeout instead.

import { DatabaseSync } from "node:sqlite";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { vaultPaths } from "./paths.mjs";
import { loadOrCreateKey } from "./key-protect.mjs";
import {
  VaultCorruptError,
  VaultDiskFullError,
  VaultError,
  VaultInputError,
  VaultKeyUnavailableError,
  VaultLockTimeoutError,
  VaultNewerVersionError,
} from "./errors.mjs";

export const CURRENT_SCHEMA_VERSION = 1;
export const KEY_BYTES = 32;
export const NONCE_BYTES = 12;
export const TAG_BYTES = 16;

export const PROVIDER_INFO = {
  anthropic: { name: "Anthropic (Claude)", baseUrl: "https://api.anthropic.com/v1", env: "ANTHROPIC_API_KEY" },
  openai: { name: "OpenAI", baseUrl: "https://api.openai.com/v1", env: "OPENAI_API_KEY" },
  google: { name: "Google AI Studio (Gemini)", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", env: "GEMINI_API_KEY" },
  openrouter: { name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", env: "OPENROUTER_API_KEY" },
  stripe: { name: "Stripe", baseUrl: "", env: "STRIPE_SECRET_KEY" },
};

export const PROVIDER_ENV = Object.fromEntries(Object.entries(PROVIDER_INFO).map(([id, info]) => [id, info.env]));

export function normalizeProviderName(value) {
  const raw = String(value || "").trim().toLowerCase();
  if (!raw) return "";
  const clean = raw.replace(/[^a-z0-9_-]+/g, "");
  if (clean === "gemini" || clean === "googleai" || clean === "googleaistudio" || clean === "googleaistudiogemini") return "google";
  return clean;
}

export function envVarForProvider(provider) {
  return PROVIDER_ENV[normalizeProviderName(provider)] || "";
}

export function hashKey(value) {
  return createHash("sha256").update(String(value), "utf8").digest("hex");
}

export function shortKeyHash(value) {
  return hashKey(value).slice(0, 8);
}

/** AES-256-GCM encrypt. The returned ciphertext ends with the 16-byte tag. */
export function encryptValue(plain, key) {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(key), nonce);
  const ciphertext = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final(), cipher.getAuthTag()]);
  return { ciphertext, nonce };
}

/** AES-256-GCM decrypt. Accepts ciphertext with the trailing 16-byte tag. */
export function decryptValue(ciphertext, nonce, key) {
  try {
    const buf = Buffer.from(ciphertext);
    if (buf.length <= TAG_BYTES) throw new Error("ciphertext too short");
    const tag = buf.subarray(buf.length - TAG_BYTES);
    const body = buf.subarray(0, buf.length - TAG_BYTES);
    const decipher = createDecipheriv("aes-256-gcm", Buffer.from(key), Buffer.from(nonce));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
  } catch (e) {
    throw new VaultKeyUnavailableError(e);
  }
}

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) { /* busy wait fallback */ }
  }
}

function mapSqliteError(e) {
  if (e instanceof VaultError) return e;
  const msg = String((e && e.message) || e);
  if (/not a database|malformed|SQLITE_CORRUPT|file is encrypted/i.test(msg)) return new VaultCorruptError(e);
  if (/SQLITE_FULL|database or disk is full|ENOSPC|disk full/i.test(msg)) return new VaultDiskFullError(e);
  if (/SQLITE_BUSY|database is locked/i.test(msg)) return new VaultLockTimeoutError("");
  return e;
}

function withFileLock(lockPath, fn, { timeoutMs = 10000, staleMs = 30000 } = {}) {
  mkdirSync(dirname(lockPath), { recursive: true });
  const start = Date.now();
  let fd = null;
  while (fd === null) {
    try {
      fd = openSync(lockPath, "wx", 0o600);
      writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }));
    } catch (e) {
      if (e && e.code !== "EEXIST") throw e;
      try {
        const st = statSync(lockPath);
        if (Date.now() - st.mtimeMs > staleMs) {
          unlinkSync(lockPath);
          continue;
        }
      } catch { /* lock vanished; try again */ }
      if (Date.now() - start > timeoutMs) throw new VaultLockTimeoutError(lockPath);
      sleepSync(25);
    }
  }
  try {
    return fn();
  } finally {
    try { closeSync(fd); } catch { /* ignore */ }
    try { unlinkSync(lockPath); } catch { /* ignore */ }
  }
}

const CREATE_TABLES = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS providers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  key_ciphertext BLOB NOT NULL,
  key_nonce BLOB NOT NULL,
  first_seen_path TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_path TEXT,
  last_seen_at TEXT NOT NULL,
  validated_at TEXT,
  validation_error TEXT,
  identity TEXT,
  low_confidence INTEGER NOT NULL DEFAULT 0,
  scopes TEXT,
  UNIQUE(provider, key_hash)
);
CREATE TABLE IF NOT EXISTS consent (
  root TEXT PRIMARY KEY,
  granted INTEGER NOT NULL,
  granted_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS bridge_connections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  extension_id TEXT NOT NULL,
  connected_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_providers_provider ON providers(provider);
`;

function tableColumns(db, table) {
  try {
    return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((r) => String(r.name)));
  } catch {
    return new Set();
  }
}

function migrateSchema(db, fromVersion) {
  if (fromVersion > CURRENT_SCHEMA_VERSION) throw new VaultNewerVersionError(fromVersion, CURRENT_SCHEMA_VERSION);
  db.exec(CREATE_TABLES);
  const cols = tableColumns(db, "providers");
  if (cols.size && !cols.has("scopes")) {
    db.exec("ALTER TABLE providers ADD COLUMN scopes TEXT");
  }
  db.prepare("INSERT INTO meta(key, value) VALUES('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .run(String(CURRENT_SCHEMA_VERSION));
}

function initSchema(db) {
  const hasMeta = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='meta'").get();
  let version = 0;
  if (hasMeta) {
    const row = db.prepare("SELECT value FROM meta WHERE key='schema_version'").get();
    version = row ? Number(row.value) : 0;
    if (!Number.isFinite(version) || version < 0) version = 0;
  }
  if (version > CURRENT_SCHEMA_VERSION) throw new VaultNewerVersionError(version, CURRENT_SCHEMA_VERSION);
  migrateSchema(db, version);
}

function nowIso(now) {
  if (typeof now === "function") return now();
  if (now) return String(now);
  return new Date().toISOString();
}

function rowToSummary(row) {
  return {
    id: Number(row.id),
    provider: row.provider,
    key_hash: row.key_hash,
    first_seen_path: row.first_seen_path || null,
    first_seen_at: row.first_seen_at,
    last_seen_path: row.last_seen_path || null,
    last_seen_at: row.last_seen_at,
    validated_at: row.validated_at || null,
    validation_error: row.validation_error || null,
    identity: row.identity || null,
    scopes: row.scopes || null,
    low_confidence: !!row.low_confidence,
  };
}

export class Vault {
  constructor({ db, key, dbPath, keyPath, lockPath, lockMode }) {
    this.db = db;
    this.key = Buffer.from(key);
    this.dbPath = dbPath;
    this.keyPath = keyPath;
    this.lockPath = lockPath;
    this.lockMode = lockMode;
    this.closed = false;
  }

  _write(fn) {
    if (this.closed) throw new VaultError("vault_closed", "The vault is closed.");
    const run = () => {
      try {
        this.db.exec("BEGIN IMMEDIATE");
        try {
          const out = fn();
          this.db.exec("COMMIT");
          return out;
        } catch (e) {
          try { this.db.exec("ROLLBACK"); } catch { /* ignore */ }
          throw e;
        }
      } catch (e) {
        throw mapSqliteError(e);
      }
    };
    if (this.lockMode === "file" && this.lockPath) return withFileLock(this.lockPath, run);
    return run();
  }

  _read(fn) {
    if (this.closed) throw new VaultError("vault_closed", "The vault is closed.");
    try {
      return fn();
    } catch (e) {
      throw mapSqliteError(e);
    }
  }

  getMeta(key) {
    const row = this._read(() => this.db.prepare("SELECT value FROM meta WHERE key=?").get(String(key)));
    return row ? String(row.value) : null;
  }

  setMeta(key, value) {
    this._write(() => {
      this.db.prepare("INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
        .run(String(key), String(value));
    });
  }

  /** Save one provider key. Duplicate (provider, hash) pairs update last_seen only. */
  saveProvider(input = {}) {
    const provider = normalizeProviderName(input.provider);
    if (!provider || !/^[a-z0-9_-]{2,40}$/.test(provider)) throw new VaultInputError("Provider name is invalid.");
    const value = String(input.value ?? input.apiKey ?? "").trim();
    if (!value) throw new VaultInputError("A key value is needed.");
    const keyHash = hashKey(value).slice(0, 16);
    const at = nowIso(input.at);
    const low = input.lowConfidence ? 1 : 0;
    const path = input.path || input.sourcePath || null;
    const firstPath = input.firstSeenPath || path;
    const firstAt = input.firstSeenAt || at;
    const validatedAt = input.validatedAt || null;
    const validationError = input.validationError || null;
    const identity = input.identity || null;
    const scopes = input.scopes || null;
    return this._write(() => {
      const existing = this.db.prepare("SELECT id FROM providers WHERE provider=? AND key_hash=?").get(provider, keyHash);
      if (existing) {
        this.db.prepare(
          `UPDATE providers SET
             last_seen_path=?, last_seen_at=?,
             low_confidence=MIN(low_confidence, ?),
             validated_at=COALESCE(?, validated_at),
             validation_error=CASE WHEN ? IS NOT NULL THEN ? ELSE validation_error END,
             identity=COALESCE(?, identity),
             scopes=COALESCE(?, scopes)
           WHERE id=?`,
        ).run(path, at, low, validatedAt, validationError, validationError, identity, scopes, Number(existing.id));
        return { id: Number(existing.id), created: false, provider, key_hash: keyHash };
      }
      const enc = encryptValue(value, this.key);
      const info = this.db.prepare(
        `INSERT INTO providers(
           provider, key_hash, key_ciphertext, key_nonce,
           first_seen_path, first_seen_at, last_seen_path, last_seen_at,
           validated_at, validation_error, identity, scopes, low_confidence
         ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(provider, keyHash, enc.ciphertext, enc.nonce, firstPath, firstAt, path, at, validatedAt, validationError, identity, scopes, low);
      return { id: Number(info.lastInsertRowid), created: true, provider, key_hash: keyHash };
    });
  }

  /** Masked metadata only. No key values and no ciphertext leave this call. */
  listProviders({ includeLowConfidence = true, provider } = {}) {
    return this._read(() => {
      const rows = provider
        ? this.db.prepare("SELECT * FROM providers WHERE provider=? ORDER BY provider, id").all(normalizeProviderName(provider))
        : this.db.prepare("SELECT * FROM providers ORDER BY provider, id").all();
      const list = rows.map(rowToSummary);
      return includeLowConfidence ? list : list.filter((p) => !p.low_confidence);
    });
  }

  /** Decrypted providers for the desktop env fan-out and the bridge. */
  getProviders({ provider, includeLowConfidence = true } = {}) {
    const rows = this._read(() => {
      return provider
        ? this.db.prepare("SELECT * FROM providers WHERE provider=? ORDER BY provider, id").all(normalizeProviderName(provider))
        : this.db.prepare("SELECT * FROM providers ORDER BY provider, id").all();
    });
    const out = [];
    for (const row of rows) {
      if (!includeLowConfidence && row.low_confidence) continue;
      const value = decryptValue(row.key_ciphertext, row.key_nonce, this.key);
      const info = PROVIDER_INFO[row.provider] || { name: row.provider, baseUrl: "", env: "" };
      out.push({
        ...rowToSummary(row),
        name: info.name,
        baseUrl: info.baseUrl,
        model: "",
        models: [],
        apiKey: value,
        value,
      });
    }
    return out;
  }

  deleteProvider(idOrProvider) {
    return this._write(() => {
      let info;
      const text = String(idOrProvider);
      if (/^\d+$/.test(text)) info = this.db.prepare("DELETE FROM providers WHERE id=?").run(Number(text));
      else info = this.db.prepare("DELETE FROM providers WHERE provider=?").run(normalizeProviderName(text));
      return { deleted: Number(info.changes || 0) };
    });
  }

  setValidation(id, { validatedAt = null, identity = null, scopes = null, validationError = null } = {}) {
    return this._write(() => {
      const info = this.db.prepare(
        "UPDATE providers SET validated_at=?, validation_error=?, identity=?, scopes=? WHERE id=?",
      ).run(validatedAt, validationError, identity, scopes, Number(id));
      return { updated: Number(info.changes || 0) };
    });
  }

  recordConsent(root, granted, at = new Date().toISOString()) {
    if (!root) throw new VaultInputError("A consent root is needed.");
    this._write(() => {
      this.db.prepare(
        "INSERT INTO consent(root, granted, granted_at) VALUES(?,?,?) ON CONFLICT(root) DO UPDATE SET granted=excluded.granted, granted_at=excluded.granted_at",
      ).run(String(root), granted ? 1 : 0, String(at));
    });
    return { root: String(root), granted: !!granted, granted_at: String(at) };
  }

  listConsent() {
    return this._read(() => this.db.prepare("SELECT root, granted, granted_at FROM consent ORDER BY root").all().map((r) => ({
      root: r.root,
      granted: !!r.granted,
      granted_at: r.granted_at,
    })));
  }

  isRootConsented(root) {
    const row = this._read(() => this.db.prepare("SELECT granted FROM consent WHERE root=?").get(String(root)));
    return !!(row && row.granted);
  }

  recordBridgeConnection(extensionId, at = new Date().toISOString()) {
    if (!extensionId) throw new VaultInputError("An extension id is needed.");
    const info = this._write(() => this.db.prepare("INSERT INTO bridge_connections(extension_id, connected_at) VALUES(?,?)")
      .run(String(extensionId), String(at)));
    return { id: Number(info.lastInsertRowid), extension_id: String(extensionId), connected_at: String(at) };
  }

  listBridgeConnections({ extensionId } = {}) {
    return this._read(() => {
      const rows = extensionId
        ? this.db.prepare("SELECT id, extension_id, connected_at FROM bridge_connections WHERE extension_id=? ORDER BY id").all(String(extensionId))
        : this.db.prepare("SELECT id, extension_id, connected_at FROM bridge_connections ORDER BY id").all();
      return rows.map((r) => ({ id: Number(r.id), extension_id: r.extension_id, connected_at: r.connected_at }));
    });
  }

  hasBridgeConnection(extensionId) {
    return this.listBridgeConnections({ extensionId }).length > 0;
  }

  /** Return [[ENV_VAR_NAME, key]] pairs, one per provider, for the sidecar env. */
  providerEnvPairs() {
    const providers = this.getProviders();
    const best = new Map();
    for (const p of providers) {
      const env = envVarForProvider(p.provider);
      if (!env) continue;
      const prev = best.get(env);
      if (!prev || (p.validated_at && !prev.validated_at) || String(p.last_seen_at) > String(prev.last_seen_at)) best.set(env, p);
    }
    return [...best.entries()].map(([env, p]) => [env, p.value]);
  }

  /** Same pairs as an object, for process.env injection. */
  loadProvidersEnv() {
    return Object.fromEntries(this.providerEnvPairs());
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try { this.db.close(); } catch { /* ignore */ }
  }
}

/** Standalone helper used by the bridge: getProviders(vault). */
export function getProviders(vault, opts = {}) {
  if (!vault || typeof vault.getProviders !== "function") throw new VaultInputError("A vault is needed.");
  return vault.getProviders(opts);
}

/** Open or create the vault. Throws typed VaultError subclasses. */
export function openVault({
  dataDir,
  env = process.env,
  platform = process.platform,
  exec = execFileSync,
  dbPath,
  keyPath,
  lockPath,
  createKey = true,
  forceLockFile = false,
  generate,
} = {}) {
  const base = vaultPaths({ dataDir, env, platform });
  const paths = {
    ...base,
    ...(dbPath ? { dbPath } : {}),
    ...(keyPath ? { keyPath } : {}),
    ...(lockPath ? { lockPath } : {}),
  };
  const memory = paths.dbPath === ":memory:";
  let key = null;
  if (memory) {
    key = randomBytes(KEY_BYTES);
  } else {
    mkdirSync(dirname(paths.dbPath), { recursive: true, mode: 0o700 });
    if (createKey) {
      const loaded = loadOrCreateKey(paths.keyPath, { platform, exec, ...(generate ? { generate } : {}) });
      key = loaded.key;
    } else if (existsSync(paths.keyPath)) {
      key = loadOrCreateKey(paths.keyPath, { platform, exec }).key;
    } else {
      throw new VaultKeyUnavailableError(new Error("key.bin is missing"));
    }
  }
  let db = null;
  let lockMode = "wal";
  try {
    db = new DatabaseSync(paths.dbPath);
    db.exec("PRAGMA busy_timeout = 5000");
    let journal = "";
    try {
      const row = db.prepare("PRAGMA journal_mode = WAL").get();
      journal = String((row && (row.journal_mode || row.journal)) || "").toLowerCase();
    } catch (e) {
      if (/not a database|malformed|SQLITE_CORRUPT/i.test(String(e && e.message))) throw e;
      journal = "";
    }
    if (journal !== "wal") lockMode = "file";
    if (forceLockFile) lockMode = "file";
    db.exec("PRAGMA foreign_keys = ON");
    initSchema(db);
  } catch (e) {
    try { db?.close(); } catch { /* ignore */ }
    throw mapSqliteError(e);
  }
  return new Vault({
    db,
    key,
    dbPath: paths.dbPath,
    keyPath: paths.keyPath,
    lockPath: memory ? null : paths.lockPath,
    lockMode,
  });
}

/** Non-opening status probe for the desktop checklist. */
export function vaultFileStatus(options = {}) {
  const paths = vaultPaths(options);
  let dbBytes = 0;
  let keyBytes = 0;
  try { dbBytes = statSync(paths.dbPath).size; } catch { /* missing */ }
  try { keyBytes = statSync(paths.keyPath).size; } catch { /* missing */ }
  return {
    exists: dbBytes > 0,
    keyExists: keyBytes > 0,
    dbPath: paths.dbPath,
    keyPath: paths.keyPath,
    dbBytes,
    keyBytes,
  };
}

/** Delete the database (and the key when keepKey is false). */
export function resetVault({ dataDir, env = process.env, platform = process.platform, keepKey = true } = {}) {
  const paths = vaultPaths({ dataDir, env, platform });
  const removed = [];
  for (const file of [paths.dbPath, `${paths.dbPath}-wal`, `${paths.dbPath}-shm`, paths.lockPath]) {
    try { unlinkSync(file); removed.push(file); } catch { /* missing */ }
  }
  if (!keepKey) {
    try { unlinkSync(paths.keyPath); removed.push(paths.keyPath); } catch { /* missing */ }
  }
  return { removed, keptKey: keepKey };
}

export function readConsentFile(options = {}) {
  const paths = vaultPaths(options);
  try {
    const parsed = JSON.parse(readFileSync(paths.consentPath, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}
