// PC backup: one encrypted copy of the whole extension storage on this PC's
// helper, so an update, reinstall or a new extension folder (new ID) never
// starts from zero. Chats, settings, API keys, memory and history all ride
// along. The helper keeps it inside the encrypted vault (vault.json).
//
// Pure helpers here (no chrome.* APIs) so node --test covers the rules; the
// two HTTP helpers take an injected fetch, so tests can call a real helper.

export const PC_BACKUP_META_KEY = "trust5.pcBackup.v1";
export const PC_BACKUP_ALARM = "trust5.pcBackupAlarm.v1";
export const PC_BACKUP_MAX_BYTES = 16 * 1024 * 1024;
export const PC_BACKUP_RESTORE_CHUNK = 25;

// Keys that belong to the backup machinery itself, not to the user's data.
const SKIP_KEYS = new Set([PC_BACKUP_META_KEY, "trust5.lastAutoBackup.v1"]);

// Core keys: their absence means this extension ID has no user data yet.
const CORE_KEYS = ["trust5.config.v1", "trust5.sessions.v1", "trust5.vault.v1"];
const SESSION_BODY_PREFIX = "trust5.session.v1.";

/** True for a storage key that belongs in the PC backup. */
export function isStateKey(key) {
  if (typeof key !== "string" || !key.startsWith("trust5.")) return false;
  if (SKIP_KEYS.has(key) || key.startsWith(PC_BACKUP_META_KEY + ".")) return false;
  return true;
}

/** Build the backup snapshot from everything in chrome.storage.local. */
export function collectExtensionState(all) {
  const src = all && typeof all === "object" && !Array.isArray(all) ? all : {};
  const data = {};
  for (const key of Object.keys(src).sort()) {
    if (isStateKey(key) && src[key] !== undefined) data[key] = src[key];
  }
  const keys = Object.keys(data).length;
  const bytes = new TextEncoder().encode(JSON.stringify(data)).length;
  return { data, keys, bytes };
}

/** Keep only valid state keys from a loaded backup. */
export function normalizeSavedState(raw) {
  return collectExtensionState(raw).data;
}

/**
 * True when this extension ID has no chats, settings or vault at all — the
 * state after a reinstall, a new folder, or switching between unpacked and
 * store copies. Then the PC backup should be restored by itself.
 */
export function shouldAutoRestore(all) {
  const src = all && typeof all === "object" && !Array.isArray(all) ? all : {};
  for (const key of Object.keys(src)) {
    if (CORE_KEYS.includes(key)) return false;
    if (key.startsWith(SESSION_BODY_PREFIX)) return false;
  }
  return true;
}

/** True when the snapshot is too large to send to the helper. */
export function stateTooLarge(bytes) {
  return !(Number(bytes) > 0) || Number(bytes) > PC_BACKUP_MAX_BYTES;
}

/**
 * Cheap, stable fingerprint of a snapshot. Used only to skip uploads when
 * nothing changed; a collision just skips one upload, not data safety.
 */
export function stateFingerprint(data) {
  const src = data && typeof data === "object" && !Array.isArray(data) ? data : {};
  const json = JSON.stringify(src, Object.keys(src).sort());
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < json.length; i++) {
    const c = json.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = (Math.imul(h2 ^ c, 0x85ebca6b) + i) >>> 0;
  }
  return `${json.length}:${h1.toString(16)}:${h2.toString(16)}`;
}

/** Split a snapshot into small set() batches for chrome.storage.local. */
export function restoreChunks(data, size = PC_BACKUP_RESTORE_CHUNK) {
  const keys = Object.keys(data || {});
  const n = Math.max(1, Number(size) || PC_BACKUP_RESTORE_CHUNK);
  const out = [];
  for (let i = 0; i < keys.length; i += n) {
    const chunk = {};
    for (const key of keys.slice(i, i + n)) chunk[key] = data[key];
    out.push(chunk);
  }
  return out;
}

function helperHeaders(token, withJson = false) {
  const headers = { accept: "application/json", authorization: `Bearer ${token}` };
  if (withJson) headers["content-type"] = "application/json";
  return headers;
}

/** Save the snapshot to the helper vault. Never throws. */
export async function saveStateToHelper({
  baseUrl,
  token,
  data,
  fetchImpl = globalThis.fetch,
  timeoutMs = 30000,
} = {}) {
  if (!baseUrl || !token) return { ok: false, error: "The Trust5 helper is not connected yet." };
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch { /* ignore */ } }, Math.max(1000, Number(timeoutMs) || 30000));
  try {
    const res = await fetchImpl(`${String(baseUrl).replace(/\/+$/, "")}/extension-state`, {
      method: "POST",
      headers: helperHeaders(token, true),
      body: JSON.stringify({ data: data && typeof data === "object" && !Array.isArray(data) ? data : {} }),
      cache: "no-store",
      signal: ctrl.signal,
    });
    const body = await res.json().catch(() => null);
    if (!res.ok || !body || body.ok !== true) {
      const msg = body && body.error && body.error.message ? body.error.message : "The PC helper could not save the backup.";
      return { ok: false, status: res.status, error: msg };
    }
    return { ok: true, savedAt: Number(body.savedAt) || Date.now(), keys: Number(body.keys) || 0, bytes: Number(body.bytes) || 0 };
  } catch {
    return { ok: false, error: "Could not reach the Trust5 helper to save the backup." };
  } finally {
    clearTimeout(timer);
  }
}

/** Load the snapshot from the helper vault. Never throws. */
export async function loadStateFromHelper({
  baseUrl,
  token,
  fetchImpl = globalThis.fetch,
  timeoutMs = 30000,
} = {}) {
  if (!baseUrl || !token) return { ok: false, error: "The Trust5 helper is not connected yet." };
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch { /* ignore */ } }, Math.max(1000, Number(timeoutMs) || 30000));
  try {
    const res = await fetchImpl(`${String(baseUrl).replace(/\/+$/, "")}/extension-state`, {
      method: "GET",
      headers: helperHeaders(token),
      cache: "no-store",
      signal: ctrl.signal,
    });
    const body = await res.json().catch(() => null);
    if (!res.ok || !body || body.error) {
      const msg = body && body.error && body.error.message ? body.error.message : "The PC backup could not be read.";
      return { ok: false, status: res.status, error: msg };
    }
    const exists = body.exists === true && body.data && typeof body.data === "object" && !Array.isArray(body.data);
    return {
      ok: true,
      exists: !!exists,
      savedAt: Number(body.savedAt) || 0,
      keys: Number(body.keys) || 0,
      data: exists ? body.data : {},
    };
  } catch {
    return { ok: false, error: "Could not reach the Trust5 helper to read the backup." };
  } finally {
    clearTimeout(timer);
  }
}
