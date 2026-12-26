// Key pool: several API keys can sit on one provider card. When a key hits a
// limit (HTTP 429/402) or stops working (auth, timeout, server), the next call
// uses the next healthy key on the same provider. Only after every key on the
// provider fails does the caller move to another provider.
//
// Runtime cooldowns live in memory (like free-router-policy.js), so a service
// worker restart simply gives every key a fresh try. Full key values are never
// put in map keys, logs or UI; they stay in provider.apiKey / provider.keys.
// Pure apart from the injected `call`, so node tests can run it.

import { classifyProviderFailure, shouldFailover } from "./provider-router.js";
import { chatModels, isChatModel, pickChatModel } from "./chat-model.js";

const BASE_QUOTA_MS = 60_000;
const MAX_QUOTA_MS = 15 * 60_000;
const AUTH_COOLDOWN_MS = 10 * 60_000;
const TRANSIENT_COOLDOWN_MS = 30_000;
const MAX_TRANSIENT_MS = 5 * 60_000;

const state = new Map(); // runtime key health, keyed by a hash (never a raw key)

export function _resetKeyPoolForTest() {
  state.clear();
}

function providerIdentity(provider) {
  return String((provider && (provider.id || provider.catalogId || provider.baseUrl)) || "provider");
}

// Small non-cryptographic hash so the runtime map never stores a raw key.
function keyHash(value) {
  let h = 2166136261;
  const s = String(value || "");
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

function runtimeKey(provider, value) {
  return `${providerIdentity(provider)}|${keyHash(value)}`;
}

/**
 * Every key on a provider, deduped, primary first. Accepts legacy providers
 * that only have `apiKey` and newer ones that also have `keys` entries
 * (objects with { value } or plain strings).
 */
export function normalizeKeyEntries(provider) {
  if (!provider || typeof provider !== "object") return [];
  const out = [];
  const seen = new Set();
  const add = (raw, index) => {
    const value = String((raw && typeof raw === "object" ? raw.value : raw) || "").trim();
    if (!value || seen.has(value)) return;
    seen.add(value);
    out.push({
      id: (raw && typeof raw === "object" && raw.id) || `${providerIdentity(provider)}-key-${index + 1}`,
      value,
      addedAt: (raw && typeof raw === "object" && raw.addedAt) || null,
      source: (raw && typeof raw === "object" && raw.source) || "",
      status: (raw && typeof raw === "object" && raw.status) || "",
    });
  };
  if (provider.apiKey) add(provider.apiKey, 0);
  const extra = Array.isArray(provider.keys) ? provider.keys : [];
  for (let i = 0; i < extra.length; i++) add(extra[i], out.length);
  return out;
}

/** Plain key value list, primary first, deduped. */
export function providerKeyValues(provider) {
  return normalizeKeyEntries(provider).map((k) => k.value);
}

/**
 * Add one key to a provider's pool (mutates provider). Dedupes against the
 * primary key and the rest of the pool. Sets apiKey when the provider has none.
 * Returns { added, total }.
 */
export function addKeyToProvider(provider, value, { id, addedAt, source, status = "working" } = {}) {
  if (!provider || typeof provider !== "object") return { added: false, total: 0 };
  const v = String(value || "").trim();
  const entries = normalizeKeyEntries(provider);
  if (!v || entries.some((e) => e.value === v)) {
    if (!provider.apiKey && entries.length) provider.apiKey = entries[0].value;
    return { added: false, total: entries.length };
  }
  if (!Array.isArray(provider.keys)) provider.keys = [];
  // Fold a legacy apiKey into keys when the pool grows past one key so the
  // primary key is always first in the stored order too.
  if (provider.apiKey && !provider.keys.some((k) => String((k && typeof k === "object" ? k.value : k) || "").trim() === provider.apiKey)) {
    provider.keys.unshift({ id: `${providerIdentity(provider)}-key-1`, value: provider.apiKey, addedAt: null, source: "", status: "working" });
  }
  provider.keys.push({
    id: id || `${providerIdentity(provider)}-key-${entries.length + 1}`,
    value: v,
    addedAt: addedAt || Date.now(),
    source: String(source || ""),
    status: "working",
  });
  if (!provider.apiKey) provider.apiKey = v;
  return { added: true, total: entries.length + 1 };
}

/** Remove one non-primary key from the pool. Returns true when removed. */
export function removeKeyFromProvider(provider, value) {
  if (!provider || !Array.isArray(provider.keys)) return false;
  const v = String(value || "").trim();
  if (!v || v === provider.apiKey) return false;
  const before = provider.keys.length;
  provider.keys = provider.keys.filter((k) => String((k && typeof k === "object" ? k.value : k) || "").trim() !== v);
  return provider.keys.length !== before;
}

function entryFor(provider, value) {
  return state.get(runtimeKey(provider, value)) || { ok: 0, fail: 0, cooldownUntil: 0 };
}

function cooldownFor(kind, fails) {
  if (kind === "auth") return AUTH_COOLDOWN_MS;
  if (kind === "quota") return Math.min(MAX_QUOTA_MS, BASE_QUOTA_MS * 2 ** Math.min(4, Math.max(0, fails - 1)));
  if (kind === "timeout" || kind === "server") return Math.min(MAX_TRANSIENT_MS, TRANSIENT_COOLDOWN_MS * 2 ** Math.min(4, Math.max(0, fails - 1)));
  return 0;
}

function isCooling(provider, value, now) {
  const e = state.get(runtimeKey(provider, value));
  return !!(e && e.cooldownUntil > now);
}

/** Record a key that answered. Clears its cooldown. */
export function noteKeySuccess(provider, value, { now = Date.now } = {}) {
  const v = String(value || "").trim();
  if (!v) return;
  const e = entryFor(provider, v);
  e.ok += 1;
  e.fail = 0;
  e.cooldownUntil = 0;
  state.set(runtimeKey(provider, v), e);
}

/** Record a failed key. Rate limits and auth failures cool it down. */
export function noteKeyFailure(provider, value, error, { now = Date.now } = {}) {
  const v = String(value || "").trim();
  if (!v) return;
  const kind = classifyProviderFailure(error);
  const e = entryFor(provider, v);
  e.fail += 1;
  const wait = cooldownFor(kind, e.fail);
  if (wait) e.cooldownUntil = now() + wait;
  state.set(runtimeKey(provider, v), e);
}

/** True when this key is currently resting after a limit or failure. */
export function isKeyCooling(provider, value, now = Date.now()) {
  return isCooling(provider, String(value || "").trim(), now);
}

/**
 * Keys in the order to try: healthy keys first (primary first, then the pool
 * in the order they were found), cooling keys at the back as a last resort.
 */
export function keyPoolOrder(provider, now = Date.now()) {
  const entries = normalizeKeyEntries(provider);
  const healthy = [];
  const cooling = [];
  for (const key of entries) (isCooling(provider, key.value, now) ? cooling : healthy).push(key);
  return [...healthy, ...cooling];
}

/**
 * Call `call(providerWithKey, opts)` and rotate to the next key on the same
 * provider when the failure is worth failing over (and nothing streamed yet).
 * Non-keyed providers are called exactly as before. Throws the last error when
 * every key fails.
 */
export async function callWithKeyPool(call, provider, opts = {}, { onKeySwitch = null, now = Date.now } = {}) {
  const keys = keyPoolOrder(provider, now());
  if (!keys.length) return call(provider, opts);
  const failoverOn = Array.isArray(opts.failoverOn) && opts.failoverOn.length ? opts.failoverOn : ["quota"];
  let lastError = null;

  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const keyedProvider = key.value === provider.apiKey ? provider : { ...provider, apiKey: key.value };
    let streamed = false;
    const callOpts = typeof opts.onDelta === "function"
      ? { ...opts, onDelta: (t) => { streamed = true; opts.onDelta(t); } }
      : opts;
    try {
      const out = await call(keyedProvider, callOpts);
      noteKeySuccess(provider, key.value, { now });
      return out;
    } catch (e) {
      const worth = shouldFailover(e, { streamed, failoverOn });
      if (!worth) throw e;
      const kind = classifyProviderFailure(e);
      noteKeyFailure(provider, key.value, e, { now });
      lastError = e;
      const next = keys[i + 1];
      if (!next) throw e;
      if (typeof onKeySwitch === "function") {
        try { onKeySwitch(provider, key, next, e, kind); } catch { /* never breaks a call */ }
      }
    }
  }
  throw lastError;
}

/**
 * Add working discovered keys to provider cards: one card per provider and
 * every working key stacked in its pool. Pure: `catalogFor(providerId)` returns
 * the catalog entry ({ id, name, type, baseUrl, defaultModel, keyUrl }).
 * Returns { providers, addedKeys, addedProviders, updatedProviders }.
 */
export function addWorkingKeysToProviders(
  existingProviders,
  working,
  { catalogFor = () => null, newId = () => `provider-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, now = () => Date.now() } = {},
) {
  const providers = Array.isArray(existingProviders) ? existingProviders.filter((p) => p && typeof p === "object") : [];
  const added = [];
  const updated = [];
  const createdIds = new Set();
  let addedKeys = 0;

  for (const w of Array.isArray(working) ? working : []) {
    if (!w || !w.value) continue;
    const providerId = w.providerTested || (Array.isArray(w.providers) && w.providers[0]) || null;
    const entry = providerId ? catalogFor(providerId) : null;
    if (!entry || !entry.baseUrl || entry.type === "builtin") continue;
    const discovered = Array.isArray(w.models) ? w.models.filter(Boolean) : [];
    const models = chatModels(discovered);
    let defaultModel = pickChatModel(models, entry.defaultModel || "");

    let provider = providers.find((p) => p.catalogId === providerId);
    if (!provider) {
      const base = String(entry.baseUrl || "").trim().replace(/\/+$/, "").toLowerCase();
      provider = providers.find((p) => String(p.baseUrl || "").trim().replace(/\/+$/, "").toLowerCase() === base);
    }
    let created = false;
    if (!provider) {
      provider = {
        id: newId(),
        presetId: null,
        catalogId: providerId,
        name: entry.name || providerId,
        type: entry.type === "anthropic" ? "anthropic" : "openai",
        baseUrl: entry.baseUrl || "",
        apiKey: "",
        keys: [],
        model: defaultModel,
        keyUrl: entry.keyUrl || "",
        models: [...models],
      };
      providers.push(provider);
      created = true;
      createdIds.add(provider.id);
    }
    if (!defaultModel) defaultModel = pickChatModel(provider.models, entry.defaultModel || "");
    const res = addKeyToProvider(provider, w.value, {
      addedAt: now(),
      source: Array.isArray(w.sources) ? w.sources[0] || "" : "",
      status: "working",
    });
    if (!created) {
      // Fill a blank model, or replace a non-chat model saved by an old scan
      // (for example a text-to-speech model), with a chat model.
      if ((!provider.model || !isChatModel(provider.model)) && defaultModel) provider.model = defaultModel;
      if (models.length && !(Array.isArray(provider.models) && provider.models.length)) provider.models = [...models];
    }
    if (created) {
      added.push(provider);
      addedKeys += res.added ? 1 : 0;
    } else if (res.added) {
      addedKeys += 1;
      // A card created earlier in this same batch is not a second update.
      if (!createdIds.has(provider.id)) updated.push(provider);
    }
  }
  return {
    providers,
    addedKeys,
    addedProviders: added.length,
    updatedProviders: updated.length,
  };
}
