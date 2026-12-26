// Local API (Free-LLM Router) helpers.
//
// Trust5 talks to the router on this PC at http://127.0.0.1:4000/v1. The router
// holds your provider keys and picks a working model for "auto". The extension
// keeps the router card in step with the live router: base URL, key and the
// model list. Add or remove keys in the router dashboard and the next chat or
// Settings visit picks them up with no copy and paste.

import {
  BUILTIN_AI,
  BUILTIN_AI_MODELS,
  BUILTIN_AI_PROVIDER_ID,
  isBuiltinRouterBaseUrl,
} from "./builtin-ai.js";

export const LOCAL_ROUTER_BASE_URL = "http://127.0.0.1:4000/v1";
export const LOCAL_ROUTER_ROOT_URL = "http://127.0.0.1:4000";
export const ROUTER_STARTING_MODELS = Object.freeze([...BUILTIN_AI_MODELS]);

const LOCAL_HOST_RE = /^(127\.0\.0\.1|localhost|\[::1\])$/i;

/** Return a clean loopback http(s) URL, or "" for anything else. */
export function cleanLocalUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  try {
    const parsed = new URL(raw);
    if (!/^https?:$/.test(parsed.protocol)) return "";
    if (!LOCAL_HOST_RE.test(parsed.hostname)) return "";
    return parsed.href.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

/** Router root, e.g. http://127.0.0.1:4000 (no /v1). */
export function routerRootUrl(baseUrl = LOCAL_ROUTER_BASE_URL) {
  const clean = cleanLocalUrl(baseUrl) || LOCAL_ROUTER_BASE_URL;
  return clean.replace(/\/v1$/i, "");
}

/**
 * Open the router dashboard in one browser tab. If a router tab is already
 * open (127.0.0.1 or localhost on the router port), focus that tab instead of
 * opening a new one. Returns the tab, or null when no tab could be opened.
 */
export async function openRouterTab(rootUrl = LOCAL_ROUTER_ROOT_URL, { chromeApi = globalThis.chrome } = {}) {
  const root = String(rootUrl || LOCAL_ROUTER_ROOT_URL).replace(/\/+$/, "") || LOCAL_ROUTER_ROOT_URL;
  const tabs = chromeApi && chromeApi.tabs;
  if (!tabs || typeof tabs.create !== "function") return null;
  const patterns = [];
  try {
    const u = new URL(root);
    const port = u.port || (u.protocol === "https:" ? "443" : "80");
    for (const host of new Set([u.hostname, "127.0.0.1", "localhost"])) {
      patterns.push(`${u.protocol}//${host}:${port}/*`);
    }
  } catch {
    patterns.push(`${root}/*`);
  }
  for (const url of patterns) {
    if (typeof tabs.query !== "function") break;
    try {
      const open = await tabs.query({ url });
      const tab = (open || []).find((t) => t && t.id != null);
      if (tab) {
        if (typeof tabs.update === "function") await tabs.update(tab.id, { active: true }).catch(() => {});
        // Reload so the tab shows the current Trust5-green dashboard, even if
        // it was opened when an old blue router held the port.
        if (typeof tabs.reload === "function") await tabs.reload(tab.id).catch(() => {});
        if (tab.windowId != null && typeof chromeApi.windows?.update === "function") {
          await chromeApi.windows.update(tab.windowId, { focused: true }).catch(() => {});
        }
        return tab;
      }
    } catch {
      /* try the next pattern */
    }
  }
  const created = await tabs.create({ url: root }).catch(() => null);
  return created || null;
}

/** Router OpenAI base, e.g. http://127.0.0.1:4000/v1. */
export function routerV1Url(baseUrl = LOCAL_ROUTER_BASE_URL) {
  const clean = cleanLocalUrl(baseUrl) || LOCAL_ROUTER_BASE_URL;
  return /\/v1$/i.test(clean) ? clean : `${clean}/v1`;
}

/** True for the built-in Free-LLM Router provider card. */
export function isRouterProvider(provider) {
  return !!(
    provider &&
    (provider.id === BUILTIN_AI_PROVIDER_ID ||
      provider.catalogId === "free-llm-router" ||
      isBuiltinRouterBaseUrl(provider.baseUrl))
  );
}

/** Starting router models first, then every other unique id in sorted order. */
export function routerModels(ids = []) {
  const extra = new Set();
  for (const id of Array.isArray(ids) ? ids : []) {
    const value = String(id || "").trim();
    if (value) extra.add(value);
  }
  const out = [];
  for (const id of ROUTER_STARTING_MODELS) {
    out.push(id);
    extra.delete(id);
  }
  for (const id of [...extra].sort()) out.push(id);
  return out;
}

/** Extract model ids from an OpenAI-compatible GET /models reply. */
export function modelsFromRouterResponse(payload) {
  const data = payload && Array.isArray(payload.data) ? payload.data : [];
  return data
    .map((item) => (typeof item === "string" ? item : item && item.id))
    .map((value) => String(value || "").trim())
    .filter(Boolean);
}

/**
 * Tell our Trust5-green router dashboard from an older blue Free-LLM Router.
 * Returns true for Trust5, false for the old dashboard, null when unknown.
 * Never throws.
 */
export async function routerIsTrust5(
  baseUrl = LOCAL_ROUTER_BASE_URL,
  { fetchImpl = globalThis.fetch, timeoutMs = 2500 } = {},
) {
  if (typeof fetchImpl !== "function") return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => {
    try {
      ctrl.abort();
    } catch {
      /* ignore */
    }
  }, Math.max(200, Number(timeoutMs) || 2500));
  try {
    const res = await fetchImpl(`${routerRootUrl(baseUrl)}/`, {
      method: "GET",
      cache: "no-store",
      signal: ctrl.signal,
    });
    if (!res || !res.ok || typeof res.text !== "function") return null;
    const html = await res.text();
    if (/Trust5 LM Router/i.test(html)) return true;
    if (/Free-LLM Router/i.test(html)) return false;
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Ask the local router which models can answer now. Requires no helper process
 * beyond the router itself. Never throws.
 */
export async function fetchRouterModels(
  baseUrl,
  apiKey,
  { fetchImpl = globalThis.fetch, timeoutMs = 4000 } = {},
) {
  if (typeof fetchImpl !== "function") return { ok: false, unreachable: true, models: [], error: "no-fetch" };
  const url = `${routerV1Url(baseUrl)}/models?ready=1`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => {
    try {
      ctrl.abort();
    } catch {
      /* ignore */
    }
  }, Math.max(200, Number(timeoutMs) || 4000));
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
      cache: "no-store",
      signal: ctrl.signal,
    });
    if (res && (res.status === 401 || res.status === 403)) {
      return { ok: false, authFailed: true, unreachable: false, models: [], error: "auth" };
    }
    if (!res || !res.ok) {
      return { ok: false, unreachable: false, models: [], error: `http-${res ? res.status : "?"}` };
    }
    let payload = null;
    try {
      payload = await res.json();
    } catch {
      payload = null;
    }
    return { ok: true, models: modelsFromRouterResponse(payload) };
  } catch {
    return { ok: false, unreachable: true, models: [], error: "unreachable" };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Put the live local router details on the built-in router provider card.
 * Adds the card when it is missing. Makes the router active only when there is
 * no active provider yet, so a provider the user picked is never switched.
 * Pure: returns { config, changed, providerId, active }.
 */
export function applyLocalRouterSync(config, { baseUrl = LOCAL_ROUTER_BASE_URL, apiKey = "", models = [], now = () => Date.now() } = {}) {
  const input = config && typeof config === "object" ? config : {};
  const providers = Array.isArray(input.providers)
    ? input.providers.map((p) => (p && typeof p === "object" ? { ...p } : p))
    : [];
  let changed = false;
  const cleanBase = routerV1Url(baseUrl);
  const key = String(apiKey || "").trim();

  let provider = providers.find(isRouterProvider) || null;
  if (!provider) {
    provider = {
      id: BUILTIN_AI_PROVIDER_ID,
      presetId: null,
      catalogId: BUILTIN_AI.catalogId,
      name: BUILTIN_AI.name,
      type: BUILTIN_AI.type,
      baseUrl: cleanBase,
      apiKey: key,
      keys: [],
      model: BUILTIN_AI.model,
      keyUrl: BUILTIN_AI.keyUrl,
      models: [...ROUTER_STARTING_MODELS],
      enabled: true,
      priority: 100,
      builtin: true,
    };
    providers.push(provider);
    changed = true;
  } else {
    if (provider.baseUrl !== cleanBase) {
      provider.baseUrl = cleanBase;
      changed = true;
    }
    if (provider.type !== BUILTIN_AI.type) {
      provider.type = BUILTIN_AI.type;
      changed = true;
    }
  }

  if (key) {
    const list = Array.isArray(provider.keys) ? provider.keys : [];
    const hasKey = list.some((entry) => (entry && typeof entry === "object" ? entry.value : entry) === key);
    if (provider.apiKey !== key || !hasKey) {
      provider.apiKey = key;
      provider.keys = [{ value: key, addedAt: now(), source: "local-api", status: "working" }];
      changed = true;
    }
  }

  if (Array.isArray(models) && models.length) {
    const nextModels = routerModels(models);
    if (JSON.stringify(nextModels) !== JSON.stringify(Array.isArray(provider.models) ? provider.models : [])) {
      provider.models = nextModels;
      changed = true;
    }
  } else if (!Array.isArray(provider.models) || !provider.models.length) {
    provider.models = [...ROUTER_STARTING_MODELS];
    changed = true;
  }
  if (!provider.model || !(provider.models || []).includes(provider.model)) {
    provider.model = BUILTIN_AI.model;
    changed = true;
  }

  const next = { ...input, providers };
  const hasActive = providers.some((p) => p && p.id === input.activeProviderId);
  if (!hasActive) {
    next.activeProviderId = provider.id;
    next.activeModel = provider.model || BUILTIN_AI.model;
    changed = true;
  } else if (next.activeProviderId === provider.id && !next.activeModel) {
    next.activeModel = provider.model || BUILTIN_AI.model;
    changed = true;
  }
  return { config: next, changed, providerId: provider.id, active: next.activeProviderId === provider.id };
}
