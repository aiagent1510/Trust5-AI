// Trust5 encrypted vault.
//
// One file on disk (vault.json). Everything secret lives inside it, encrypted
// with AES-256-GCM under a key derived from the user's passphrase with scrypt.
// No OS keyring, no machine-bound secret: the same passphrase opens the vault
// on any computer, which is what makes profile moves and backups portable.

import {
  scryptSync,
  randomBytes,
  createCipheriv,
  createDecipheriv,
} from "node:crypto";
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { snapshotVault } from "./vault-backup.mjs";

export class VaultError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export const KDF = Object.freeze({ alg: "scrypt", N: 16384, r: 8, p: 1, keyLen: 32 });
const MAXMEM = 128 * 1024 * 1024;
const MIN_PASSPHRASE = 8;

export function deriveKey(passphrase, saltB64, params = KDF) {
  if (typeof passphrase !== "string" || passphrase.length < MIN_PASSPHRASE) {
    throw new VaultError("passphrase_too_short", `Passphrase needs at least ${MIN_PASSPHRASE} characters`);
  }
  return scryptSync(passphrase, Buffer.from(saltB64, "base64"), params.keyLen, {
    N: params.N, r: params.r, p: params.p, maxmem: MAXMEM,
  });
}

export function sealJson(obj, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(obj), "utf8"), cipher.final()]);
  return {
    v: 1,
    alg: "aes-256-gcm",
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: data.toString("base64"),
  };
}

export function openJson(blob, key) {
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(blob.iv, "base64"));
    decipher.setAuthTag(Buffer.from(blob.tag, "base64"));
    const plain = Buffer.concat([decipher.update(Buffer.from(blob.data, "base64")), decipher.final()]);
    return JSON.parse(plain.toString("utf8"));
  } catch {
    throw new VaultError("bad_key", "Wrong passphrase or damaged vault");
  }
}

/** Encrypt any JSON value into a self-contained, portable envelope. */
export function encryptBundle(value, passphrase) {
  const salt = randomBytes(16).toString("base64");
  const key = deriveKey(passphrase, salt);
  return {
    format: "trust5.backup.v1",
    kdf: { ...KDF, salt },
    blob: sealJson(value, key),
    createdAt: Date.now(),
  };
}

export function decryptBundle(envelope, passphrase) {
  if (!envelope || envelope.format !== "trust5.backup.v1" || !envelope.kdf || !envelope.blob) {
    throw new VaultError("bad_format", "Not a Trust5 backup file");
  }
  const key = deriveKey(passphrase, envelope.kdf.salt, envelope.kdf);
  return openJson(envelope.blob, key);
}

function slugId(s) {
  return String(s || "").trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
}

function validUrl(u) {
  try {
    const p = new URL(u);
    return p.protocol === "https:" || p.protocol === "http:";
  } catch {
    return false;
  }
}

function maskKey(k) {
  if (!k) return "";
  const s = String(k);
  if (s.length <= 8) return "••••";
  return `${s.slice(0, 3)}…${s.slice(-4)}`;
}

export class Vault {
  constructor(dataDir) {
    mkdirSync(dataDir, { recursive: true });
    this.path = join(dataDir, "vault.json");
    this.key = null;
    this.data = null;
    this._salt = null;
  }

  get exists() {
    return existsSync(this.path);
  }

  get locked() {
    return !this.key;
  }

  create(passphrase) {
    if (this.exists) throw new VaultError("vault_exists", "A vault already exists in this data folder");
    const salt = randomBytes(16).toString("base64");
    this.key = deriveKey(passphrase, salt);
    this._salt = salt;
    this.data = { providers: {}, settings: {} };
    this._persist();
  }

  unlock(passphrase) {
    if (!this.exists) throw new VaultError("no_vault", "No vault exists yet. Create one first");
    let doc;
    try {
      doc = JSON.parse(readFileSync(this.path, "utf8"));
    } catch {
      throw new VaultError("vault_corrupt", "Vault file is damaged");
    }
    if (!doc || !doc.kdf || !doc.blob || !doc.kdf.salt) {
      throw new VaultError("vault_corrupt", "Vault file is damaged");
    }
    const key = deriveKey(passphrase, doc.kdf.salt, doc.kdf);
    this.data = openJson(doc.blob, key);
    this.key = key;
    this._salt = doc.kdf.salt;
    if (!this.data.providers) this.data.providers = {};
    if (!this.data.settings) this.data.settings = {};
    return this;
  }

  lock() {
    this.key = null;
    this.data = null;
    this._salt = null;
  }

  _persist() {
    if (!this.key || !this.data || !this._salt) throw new VaultError("vault_locked", "Unlock the vault first");
    const doc = { format: "trust5.vault.v1", kdf: { ...KDF, salt: this._salt }, blob: sealJson(this.data, this.key) };
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(doc), { mode: 0o600 });
    renameSync(tmp, this.path);
    // Keep one encrypted snapshot per day, so a damaged or deleted vault.json
    // can be put back after an update or a reinstall.
    snapshotVault(this.path);
  }

  _need() {
    if (!this.key || !this.data) throw new VaultError("vault_locked", "Unlock the vault first");
  }

  // ── providers (the secret part of a provider config) ──────────────────

  listProviders() {
    this._need();
    return Object.values(this.data.providers).map((p) => this.redact(p));
  }

  redact(p) {
    return {
      id: p.id, name: p.name, kind: p.kind, baseUrl: p.baseUrl || "", apiStyle: p.apiStyle || "openai",
      model: p.model || "", models: Array.isArray(p.models) ? [...p.models] : [],
      hasKey: Boolean(p.apiKey), keyHint: maskKey(p.apiKey), notes: p.notes || "", updatedAt: p.updatedAt || 0,
    };
  }

  /** Full provider records, including keys. Only for the local native bridge. */
  exportProviders() {
    this._need();
    return Object.values(this.data.providers).map((p) => JSON.parse(JSON.stringify(p)));
  }

  upsertProvider(input) {
    this._need();
    const src = input || {};
    const id = slugId(src.id || src.name);
    if (!id) throw new VaultError("bad_id", "Provider needs an id or name");
    const prev = this.data.providers[id] || {};
    const baseUrl = String(src.baseUrl ?? prev.baseUrl ?? "").trim();
    if (baseUrl && !validUrl(baseUrl)) throw new VaultError("bad_url", "baseUrl must be an http(s) URL");
    const kind = String(src.kind ?? prev.kind ?? "openai").trim();
    const apiStyle = String(src.apiStyle ?? prev.apiStyle ?? (kind === "anthropic" ? "anthropic" : "openai")).trim() || "openai";
    const rawModels = src.models === undefined ? (Array.isArray(prev.models) ? prev.models : []) : (Array.isArray(src.models) ? src.models : []);
    const models = [];
    for (const item of rawModels) {
      const m = typeof item === "string" ? item.trim() : String((item && (item.id || item.name)) || "").trim();
      if (m && !models.includes(m)) models.push(m);
      if (models.length >= 100) break;
    }
    // Omit apiKey to keep the stored one; send "" to clear it.
    const apiKey = src.apiKey === undefined ? (prev.apiKey || "") : String(src.apiKey);
    const rec = {
      id,
      name: String(src.name ?? prev.name ?? id),
      kind,
      baseUrl,
      apiStyle,
      model: String(src.model ?? prev.model ?? models[0] ?? ""),
      models,
      apiKey,
      notes: String(src.notes ?? prev.notes ?? ""),
      updatedAt: Date.now(),
    };
    this.data.providers[id] = rec;
    this._persist();
    return this.redact(rec);
  }

  removeProvider(id) {
    this._need();
    const key = slugId(id);
    if (!this.data.providers[key]) return false;
    delete this.data.providers[key];
    this._persist();
    return true;
  }

  getProviderSecret(id) {
    this._need();
    return this.data.providers[slugId(id)] || null;
  }

  // ── settings ──────────────────────────────────────────────────────────

  listSettings() {
    this._need();
    return { ...this.data.settings };
  }

  setSetting(key, value) {
    this._need();
    const k = slugId(key);
    if (!k) throw new VaultError("bad_key", "Setting needs a key");
    if (value === null || value === undefined) delete this.data.settings[k];
    else this.data.settings[k] = value;
    this._persist();
    return this.data.settings[k] ?? null;
  }

  snapshot() {
    this._need();
    return JSON.parse(JSON.stringify(this.data));
  }

  /** Replace vault content with a snapshot from a backup (same key, same salt). */
  restore(snapshot) {
    this._need();
    const snap = snapshot || {};
    const prevState = this.data && this.data.extensionState;
    const kept = snap.extensionState && typeof snap.extensionState === "object" && !Array.isArray(snap.extensionState)
      ? snap.extensionState
      : prevState;
    const next = {
      providers: snap.providers && typeof snap.providers === "object" ? snap.providers : {},
      settings: snap.settings && typeof snap.settings === "object" && !Array.isArray(snap.settings) ? snap.settings : {},
    };
    if (kept) next.extensionState = kept;
    this.data = next;
    this._persist();
  }

  // ── extension state backup ────────────────────────────────────────────
  // One encrypted snapshot of the browser extension's storage (chats,
  // settings, keys, memory, activity) so an update, reinstall or new
  // extension folder can put it all back. It lives inside the encrypted
  // vault, so the file on disk never holds plain chats or API keys.
  setExtensionState(state) {
    this._need();
    const src = state && typeof state === "object" && !Array.isArray(state) ? state : null;
    if (!src) throw new VaultError("bad_state", "Extension state must be an object");
    const data = {};
    for (const [key, value] of Object.entries(src)) {
      if (typeof key !== "string" || !key.startsWith("trust5.") || value === undefined) continue;
      data[key] = value;
    }
    const keys = Object.keys(data).length;
    if (!keys) throw new VaultError("bad_state", "Extension state is empty");
    const savedAt = Date.now();
    const bytes = Buffer.byteLength(JSON.stringify(data));
    this.data.extensionState = { savedAt, keys, bytes, data };
    this._persist();
    return { savedAt, keys, bytes };
  }

  getExtensionState() {
    this._need();
    const saved = this.data.extensionState;
    if (!saved || typeof saved !== "object" || !saved.data || typeof saved.data !== "object" || Array.isArray(saved.data)) return null;
    const data = JSON.parse(JSON.stringify(saved.data));
    return { savedAt: Number(saved.savedAt) || 0, keys: Object.keys(data).length, data };
  }
}
