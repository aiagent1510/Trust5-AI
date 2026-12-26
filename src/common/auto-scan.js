// Automatic API key scan: build the request for the local Trust5 service,
// merge the working keys into the vault, and add them to the right provider
// cards. Pure helpers plus one orchestrator with injected storage/fetch, so
// the service worker and node tests share the same code.
//
// Note: Chrome extensions cannot open raw TCP/SSH connections or read whole
// disks by themselves. The local Trust5 service (npm run service) does that
// part; this module is what makes the extension drive it on startup with no
// manual scanner step.

import { addWorkingKeysToProviders } from "./key-pool.js";
import { pickChatModel } from "./chat-model.js";
import { catalogEntry, PROVIDER_CATALOG } from "./provider-catalog.js";
import { isRouterProvider } from "./local-ai.js";

export const MAX_NETWORK_CIDRS = 8;
export const AUTO_SCAN_TIMEOUT_MS = 300_000;
const CIDR_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/;

/**
 * Read network ranges from a text box ("192.168.1.0/24, 10.0.0.0/24" or one
 * per line). Returns { cidrs, invalid }. Each valid range must have at most
 * 4096 addresses (for example /20 or smaller), so one range stays quick.
 */
export function parseNetworkCidrs(input) {
  const raw = Array.isArray(input) ? input : String(input || "").split(/[\s,;]+/);
  const cidrs = [];
  const invalid = [];
  for (const item of raw) {
    const text = String(item || "").trim();
    if (!text) continue;
    const m = CIDR_RE.exec(text);
    const octets = m ? m.slice(1, 5).map(Number) : [];
    const prefix = m ? Number(m[5]) : -1;
    const valid = !!m && octets.every((o) => o >= 0 && o <= 255) && prefix >= 0 && prefix <= 32 && 2 ** (32 - prefix) <= 4096;
    if (!valid) {
      if (!invalid.includes(text)) invalid.push(text);
      continue;
    }
    if (!cidrs.includes(text)) cidrs.push(text);
  }
  if (cidrs.length > MAX_NETWORK_CIDRS) {
    for (const over of cidrs.slice(MAX_NETWORK_CIDRS)) if (!invalid.includes(over)) invalid.push(over);
    cidrs.length = MAX_NETWORK_CIDRS;
  }
  return { cidrs, invalid };
}

export function serviceUrlOf(serviceSettings) {
  return String((serviceSettings && serviceSettings.baseUrl) || "").trim().replace(/\/+$/, "");
}

export function serviceTokenOf(serviceSettings) {
  return String((serviceSettings && serviceSettings.token) || "").trim();
}

/**
 * Build the request for "scan this PC and network, test keys, fill providers".
 * Returns { ok:false, error } when the local service URL or token is missing.
 */
export function buildAutoScanRequest(config, serviceSettings, overrides = {}) {
  const baseUrl = serviceUrlOf(serviceSettings);
  const token = serviceTokenOf(serviceSettings);
  if (!/^https?:\/\//i.test(baseUrl) || !token) {
    return {
      ok: false,
      error: "The Trust5 helper is not running. Click Scan again to start it. If that still fails, run Install-Trust5.cmd once.",
    };
  }
  const settings = (config && config.settings) || {};
  const parsed = parseNetworkCidrs(overrides.cidrs !== undefined ? overrides.cidrs : settings.autoScanCidrs);
  return {
    ok: true,
    baseUrl,
    token,
    cidrs: parsed.cidrs,
    invalidCidrs: parsed.invalid,
    body: {
      scanPc: true,
      autoNetwork: overrides.network !== undefined ? !!overrides.network : settings.autoScanNetwork !== false,
      networkCidrs: parsed.cidrs,
      roots: [],
      targets: [],
      test: true,
      delayMs: 100,
      saveToVault: true,
    },
  };
}

/** Add working keys to the Key Vault list, deduped by key value. */
export function mergeAutoScanWorking(vault, working, { now = () => Date.now(), newId = () => defaultId() } = {}) {
  const list = Array.isArray(vault) ? [...vault] : [];
  const have = new Set(list.map((v) => v && v.value).filter(Boolean));
  let added = 0;
  for (const w of Array.isArray(working) ? working : []) {
    if (!w || !w.value || have.has(w.value)) continue;
    const providerId = w.providerTested || (Array.isArray(w.providers) && w.providers[0]) || null;
    const models = Array.isArray(w.models) ? w.models : [];
    list.push({
      id: newId(),
      value: w.value,
      providerId,
      sources: Array.isArray(w.sources) ? w.sources : [],
      addedAt: now(),
      lastTest: { catId: providerId, result: { ok: true, status: w.httpStatus || 200, models } },
    });
    have.add(w.value);
    added += 1;
  }
  return { vault: list, added };
}

function defaultId() {
  try {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") return globalThis.crypto.randomUUID();
  } catch {
    /* fall through */
  }
  return `key-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Apply one scan result to config + vault: working keys go to the vault and
 * onto provider cards (posed in the card's key pool, one card per provider).
 * Returns the updated values and counts. Never copies a full key into counts
 * or summary text.
 */
export function applyAutoScanResults({ config, vault, result, now = () => Date.now(), newId = () => defaultId() } = {}) {
  const working = Array.isArray(result && result.working) ? result.working.filter((w) => w && w.value) : [];
  const v = mergeAutoScanWorking(vault, working, { now, newId });
  const added = addWorkingKeysToProviders((config && config.providers) || [], working, {
    catalogFor: catalogEntry,
    newId,
    now,
  });
  const nextConfig = { ...(config || {}), providers: added.providers };
  const firstName = working.map((w) => w.providerTested || (Array.isArray(w.providers) && w.providers[0])).find(Boolean);
  const addedCard = added.providers.find((p) => p && firstName && (p.catalogId === firstName || p.id === firstName))
    || added.providers.find((p) => p && Array.isArray(p.keys) && p.keys.some((k) => k && k.status === "working"));
  if ((!nextConfig.activeProviderId || added.addedKeys > 0 || added.addedProviders > 0) && addedCard) {
    nextConfig.activeProviderId = addedCard.id;
    nextConfig.activeModel = addedCard.model || null;
  } else if (!nextConfig.activeProviderId && added.providers.length) {
    nextConfig.activeProviderId = added.providers[0].id;
    nextConfig.activeModel = added.providers[0].model || null;
  }
  return {
    config: nextConfig,
    vault: v.vault,
    workingCount: working.length,
    addedVault: v.added,
    addedKeys: added.addedKeys,
    addedProviders: added.addedProviders,
    updatedProviders: added.updatedProviders,
  };
}

function normalizedBase(url) {
  return String(url || "").trim().replace(/\/+$/, "").toLowerCase();
}

/**
 * Merge providers from the shared Trust5 vault (native bridge) into the
 * extension config and Key Vault. Providers are matched to the catalog by id,
 * then by endpoint URL; custom endpoints still become provider cards.
 */
export function mergeSharedVaultProviders({ config, vault, providers, now = () => Date.now(), newId = () => defaultId() } = {}) {
  const list = Array.isArray(providers) ? providers.filter((p) => p && typeof p === "object") : [];
  const byId = new Map(list.map((p) => [String(p.id || ""), p]));
  const catalogIdFor = (p) => {
    const id = String(p.id || "").trim();
    if (catalogEntry(id)) return id;
    const base = normalizedBase(p.baseUrl);
    if (base) {
      const match = PROVIDER_CATALOG.find((c) => c && c.baseUrl && normalizedBase(c.baseUrl) === base);
      if (match) return match.id;
    }
    return id;
  };
  const working = [];
  for (const p of list) {
    const value = String(p.apiKey || "").trim();
    if (!value) continue;
    const baseUrl = String(p.baseUrl || "").trim();
    if (!baseUrl) continue;
    const catId = catalogIdFor(p);
    if (!catId) continue;
    const models = Array.isArray(p.models) && p.models.length ? p.models.filter(Boolean).map(String) : (p.model ? [String(p.model)] : []);
    working.push({
      value,
      providerTested: catId,
      providers: [catId],
      models,
      sources: ["shared-vault"],
    });
  }
  const catalogFor = (id) => {
    const entry = catalogEntry(id);
    if (entry) return entry;
    const p = byId.get(id);
    if (!p || !p.baseUrl) return null;
    return {
      id,
      name: String(p.name || id),
      type: p.apiStyle === "anthropic" || p.kind === "anthropic" ? "anthropic" : "openai",
      baseUrl: String(p.baseUrl),
      defaultModel: pickChatModel(p.models, p.model || ""),
      keyUrl: "",
    };
  };
  const v = mergeAutoScanWorking(vault, working, { now, newId });
  const added = addWorkingKeysToProviders((config && config.providers) || [], working, { catalogFor, newId, now });
  const nextConfig = { ...(config || {}), providers: added.providers };
  const withKeys = added.providers.filter((p) => p && p.catalogId && byId.has(String(p.catalogId)));
  if ((!nextConfig.activeProviderId || added.addedKeys > 0 || added.addedProviders > 0) && withKeys.length) {
    nextConfig.activeProviderId = withKeys[0].id;
    nextConfig.activeModel = withKeys[0].model || null;
  }
  return {
    config: nextConfig,
    vault: v.vault,
    workingCount: working.length,
    addedVault: v.added,
    addedKeys: added.addedKeys,
    addedProviders: added.addedProviders,
    updatedProviders: added.updatedProviders,
  };
}

/**
 * Pull providers from the shared vault through the native bridge and merge
 * them into extension storage. All IO is injected so the service worker and
 * Node tests share this flow. Missing bridge is a quiet no-op.
 */
export async function syncSharedVaultJob({
  loadConfig,
  saveConfig,
  getVault,
  saveVault,
  pullProviders,
  now = () => Date.now(),
  newId = () => defaultId(),
} = {}) {
  if (typeof pullProviders !== "function") return { ok: false, skipped: true, error: "No bridge is available." };
  let reply = null;
  try { reply = await pullProviders(); } catch { reply = null; }
  if (!reply || reply.ok !== true) {
    const locked = !!(reply && reply.locked);
    return { ok: false, skipped: true, locked, error: (reply && reply.error) || "The shared vault bridge is not available." };
  }
  const providers = Array.isArray(reply.providers) ? reply.providers : (Array.isArray(reply.data) ? reply.data : []);
  const config = await loadConfig();
  const vault = typeof getVault === "function" ? await getVault() : [];
  const applied = mergeSharedVaultProviders({ config, vault, providers, now, newId });
  const changed = applied.addedVault > 0 || applied.addedKeys > 0 || applied.addedProviders > 0;
  if (changed) {
    if (typeof saveConfig === "function") await saveConfig(applied.config);
    if (typeof saveVault === "function") await saveVault(applied.vault);
  }
  return {
    ok: true,
    providers,
    providerCount: providers.length,
    workingCount: applied.workingCount,
    addedVault: applied.addedVault,
    addedKeys: applied.addedKeys,
    addedProviders: applied.addedProviders,
    updatedProviders: applied.updatedProviders,
  };
}

/**
 * Extension provider cards that hold a key the shared vault does not have yet.
 * Keys typed into Settings provider cards then reach the shared vault, so one
 * encrypted vault holds every key. The local router card is skipped: its key
 * is the router's own local API key, not a provider credential. Pure.
 */
export function missingSharedVaultProviders(providers, sharedProviders) {
  const have = new Set();
  for (const p of Array.isArray(sharedProviders) ? sharedProviders : []) {
    if (p && p.id && String(p.apiKey || "").trim()) have.add(String(p.id).toLowerCase());
  }
  const catalogIdFor = (p) => {
    const id = String(p.catalogId || p.id || "").trim();
    if (id && catalogEntry(id)) return id;
    const base = normalizedBase(p.baseUrl);
    if (base) {
      const match = PROVIDER_CATALOG.find((c) => c && c.baseUrl && normalizedBase(c.baseUrl) === base);
      if (match) return match.id;
    }
    return id;
  };
  const out = [];
  const seen = new Set();
  for (const p of Array.isArray(providers) ? providers : []) {
    if (!p || typeof p !== "object") continue;
    if (p.builtin === true || isRouterProvider(p)) continue;
    const apiKey = String(p.apiKey || "").trim();
    const baseUrl = String(p.baseUrl || "").trim();
    if (!apiKey || !baseUrl || !/^https?:\/\//i.test(baseUrl)) continue;
    const id = catalogIdFor(p).toLowerCase();
    if (!id || have.has(id) || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      name: String(p.name || id),
      kind: p.type === "anthropic" ? "anthropic" : "openai",
      baseUrl,
      apiStyle: p.type === "anthropic" ? "anthropic" : "openai",
      model: String(p.model || ""),
      models: Array.isArray(p.models) ? p.models.filter(Boolean).map(String) : [],
      apiKey,
    });
  }
  return out;
}

/**
 * Push extension provider keys that the shared vault is missing into the
 * vault through the bridge. IO is injected so tests and the worker share it.
 * Returns { ok, pushed, providers } with ids only — never key values.
 */
export async function pushSharedVaultJob({ loadConfig, pullProviders, saveProvider } = {}) {
  if (typeof pullProviders !== "function" || typeof saveProvider !== "function") {
    return { ok: false, skipped: true, pushed: 0, providers: [] };
  }
  let reply = null;
  try {
    reply = await pullProviders();
  } catch {
    reply = null;
  }
  if (!reply || reply.ok !== true) {
    return { ok: false, skipped: true, locked: !!(reply && reply.locked), pushed: 0, providers: [] };
  }
  const shared = Array.isArray(reply.providers) ? reply.providers : (Array.isArray(reply.data) ? reply.data : []);
  const config = await loadConfig();
  const todo = missingSharedVaultProviders((config && config.providers) || [], shared).slice(0, 25);
  let pushed = 0;
  const ids = [];
  for (const provider of todo) {
    let res = null;
    try {
      res = await saveProvider(provider);
    } catch {
      res = null;
    }
    if (res && res.ok) {
      pushed += 1;
      ids.push(provider.id);
    }
  }
  return { ok: true, pushed, providers: ids };
}

/** One plain line for the panel / Settings (never contains key values). */
export function summarizeAutoScan(result = {}) {
  const s = result.summary || {};
  const parts = [];
  const files = Number(result.filesRead) || 0;
  const scanned = Number(result.scanned) || 0;
  parts.push(`Scanned ${files} file${files === 1 ? "" : "s"} and checked ${scanned} key candidate${scanned === 1 ? "" : "s"}.`);
  const working = Number(s.working ?? result.working ?? 0) || 0;
  parts.push(`Working: ${working}.`);
  const addedVault = Number(result.addedVault) || 0;
  const addedKeys = Number(result.addedKeys) || 0;
  const cards = (Number(result.addedProviders) || 0) + (Number(result.updatedProviders) || 0);
  if (addedVault) parts.push(`Added ${addedVault} key${addedVault === 1 ? "" : "s"} to the Key Vault.`);
  if (addedKeys) parts.push(`Added ${addedKeys} key${addedKeys === 1 ? "" : "s"} to ${cards} provider card${cards === 1 ? "" : "s"}.`);
  const vaultSaved = Number(result.vaultSaved) || 0;
  if (vaultSaved) parts.push(`Shared vault updated with ${vaultSaved} key${vaultSaved === 1 ? "" : "s"}.`);
  const routerAdded = Number(result.routerAdded) || 0;
  if (routerAdded) parts.push(`Added ${routerAdded} key${routerAdded === 1 ? "" : "s"} to the local router.`);
  if (!working) parts.push("No working keys found.");
  const hosts = Array.isArray(result.networkHosts) ? result.networkHosts : [];
  if (hosts.length) parts.push(`Network servers scanned: ${hosts.join(", ")}.`);
  return parts.join(" ");
}

/**
 * Run the automatic scan end to end: load config and service settings, call
 * the local service, merge working keys into the vault and provider cards,
 * save, and return a status record for storage/UI. All IO is injected.
 */
export async function runAutoScanJob({
  loadConfig,
  saveConfig,
  getVault,
  saveVault,
  getServiceSettings,
  force = false,
  reason = "startup",
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  timeoutMs = AUTO_SCAN_TIMEOUT_MS,
} = {}) {
  const stamp = () => now();
  const config = await loadConfig();
  if (!force && config && config.settings && config.settings.autoScanOnStart === false) {
    return { at: stamp(), reason, ok: false, skipped: true, error: "Automatic key scan is off." };
  }
  const serviceSettings = typeof getServiceSettings === "function" ? await getServiceSettings() : {};
  const req = buildAutoScanRequest(config, serviceSettings);
  if (!req.ok) return { at: stamp(), reason, ok: false, skipped: true, error: req.error };
  if (typeof fetchImpl !== "function") return { at: stamp(), reason, ok: false, error: "No network fetch is available here." };

  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch { /* ignore */ } }, Math.max(1000, Number(timeoutMs) || AUTO_SCAN_TIMEOUT_MS));
  let res;
  let body = null;
  try {
    res = await fetchImpl(`${req.baseUrl}/scanner/run`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${req.token}` },
      body: JSON.stringify(req.body),
      signal: ctrl.signal,
    });
    try { body = await res.json(); } catch { body = null; }
  } catch (e) {
    const timedOut = e && e.name === "AbortError";
    return {
      at: stamp(),
      reason,
      ok: false,
      skipped: false,
      error: timedOut ? "The key scan took too long and was stopped." : "Could not reach the local Trust5 helper. Click Scan again to start it. If that still fails, run Install-Trust5.cmd once.",
    };
  } finally {
    clearTimeout(timer);
  }
  if (!res || !res.ok) {
    const detail = body && body.error ? body.error.message || body.error : "";
    const error = res && res.status === 401
      ? "Wrong service token. Clear the Service token box in Settings → Key scanner, then run the scan again to reconnect."
      : `Key scan failed${detail ? `: ${String(detail).slice(0, 160)}` : res ? ` (HTTP ${res.status})` : ""}`;
    return { at: stamp(), reason, ok: false, skipped: false, error };
  }

  // Re-read just before saving so a long scan does not overwrite edits made
  // in Settings while it ran.
  const latestConfig = await loadConfig();
  const vault = typeof getVault === "function" ? await getVault() : [];
  const applied = applyAutoScanResults({ config: latestConfig, vault, result: body || {}, now });
  const changed = applied.addedVault > 0 || applied.addedKeys > 0 || applied.addedProviders > 0;
  if (changed) {
    if (typeof saveConfig === "function") await saveConfig(applied.config);
    if (typeof saveVault === "function") await saveVault(applied.vault);
  }
  const state = {
    at: stamp(),
    reason,
    ok: true,
    scanned: Number(body && body.scanned) || 0,
    filesRead: Number(body && body.filesRead) || 0,
    networkHosts: Array.isArray(body && body.networkHosts) ? body.networkHosts : [],
    warnings: Array.isArray(body && body.warnings) ? body.warnings.slice(0, 6) : [],
    remoteErrors: Array.isArray(body && body.remoteErrors) ? body.remoteErrors.slice(0, 6) : [],
    summary: (body && body.summary) || null,
    working: applied.workingCount,
    addedVault: applied.addedVault,
    addedKeys: applied.addedKeys,
    addedProviders: applied.addedProviders,
    updatedProviders: applied.updatedProviders,
    vaultSaved: Number(body && body.vaultSaved) || 0,
    routerAdded: Number(body && body.routerAdded) || 0,
    routerProviders: Array.isArray(body && body.routerProviders) ? body.routerProviders : [],
  };
  state.text = summarizeAutoScan({ ...(body || {}), ...state });
  return state;
}
