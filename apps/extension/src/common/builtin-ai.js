// Built-in AI: Trust5 starts with default providers that work with little or
// no setup.
//
// 1. Local Free-LLM Router (started by Trust5's PC helper) at http://127.0.0.1:4000/v1.
// 2. AI/ML API at https://api.aimlapi.com/v1 (OpenAI-compatible). The key comes
//    from AIMLAPI_API_KEY in .env, copied into the local, git-ignored file
//    `src/common/builtin-key.json` by `npm run sync-keys`.
//
// The local router is the free default. It answers in guest mode with no
// provider keys (free, slower). Paid providers such as LLM7 are not built in;
// add them by hand from the Settings provider list if you want them.
//
// Keys are NEVER stored in tracked source. The release packaging skips that
// file and .env.

import { applyProviderDefaults } from "./colab-provider.js";

export const BUILTIN_AI_PROVIDER_ID = "builtin-free-router";
export const BUILTIN_AIML_PROVIDER_ID = "builtin-aimlapi";
export const BUILTIN_AI_KEY_FILE = "src/common/builtin-key.json";

export const BUILTIN_AI = Object.freeze({
  id: BUILTIN_AI_PROVIDER_ID,
  catalogId: "free-llm-router",
  name: "Trust5 Built-in AI (Free-LLM Router)",
  type: "openai",
  baseUrl: "http://127.0.0.1:4000/v1",
  model: "auto",
  keyUrl: "https://github.com/nejib1/Free-LLM",
});

export const BUILTIN_AI_MODELS = Object.freeze(["auto", "auto:coding", "auto:smart", "auto:fast"]);

// Starting models for the built-in AI/ML API provider. More models are pulled
// from GET https://api.aimlapi.com/v1/models on first start and saved.
export const BUILTIN_AIML_STARTING_MODELS = Object.freeze([
  "alibaba/qwen3.7-max",
  "aimlapi/muse-glimmer-1.5-30b-uncensored",
]);

export const BUILTIN_AIML = Object.freeze({
  id: BUILTIN_AIML_PROVIDER_ID,
  catalogId: "aimlapi",
  name: "Trust5 Built-in AI (AI/ML API)",
  type: "openai",
  baseUrl: "https://api.aimlapi.com/v1",
  model: BUILTIN_AIML_STARTING_MODELS[0],
  keyUrl: "https://aimlapi.com",
  models: BUILTIN_AIML_STARTING_MODELS,
});

export function normalizeBaseUrl(url) {
  return String(url || "").trim().replace(/\/+$/, "").toLowerCase();
}

/** True for the local router address, with localhost or 127.0.0.1. */
export function isBuiltinRouterBaseUrl(url) {
  const u = normalizeBaseUrl(url);
  return u === "http://127.0.0.1:4000/v1" || u === "http://localhost:4000/v1";
}

/** True for the AI/ML API OpenAI-compatible endpoint. */
export function isBuiltinAimlBaseUrl(url) {
  return normalizeBaseUrl(url) === normalizeBaseUrl(BUILTIN_AIML.baseUrl);
}

/** Read a router key from { apiKey } or a bare string. Empty when not usable. */
export function readBuiltinKey(raw) {
  if (!raw) return "";
  const value = typeof raw === "string" ? raw : raw.apiKey;
  const key = String(value || "").trim();
  return key.length >= 8 ? key : "";
}

/** Read the AI/ML API key from { aimlapiKey }. Empty when not usable. */
export function readBuiltinAimlKey(raw) {
  if (!raw || typeof raw !== "object") return "";
  const key = String(raw.aimlapiKey || "").trim();
  return key.length >= 8 ? key : "";
}

/** Starting models first, then every other unique id in sorted order. */
export function mergeBuiltinAimlModels(fetched = []) {
  const extra = new Set();
  for (const id of Array.isArray(fetched) ? fetched : []) {
    const value = String(id || "").trim();
    if (value) extra.add(value);
  }
  const starting = BUILTIN_AIML_STARTING_MODELS.filter((id) => extra.delete(id) || true);
  const rest = [...extra].filter((id) => !starting.includes(id)).sort();
  return [...starting, ...rest];
}

function findBuiltinProvider(providers) {
  return (
    providers.find(
      (p) => p && (p.id === BUILTIN_AI_PROVIDER_ID || p.catalogId === "free-llm-router" || isBuiltinRouterBaseUrl(p.baseUrl)),
    ) || null
  );
}

function findAimlProvider(providers) {
  return (
    providers.find(
      (p) => p && (p.id === BUILTIN_AIML_PROVIDER_ID || p.catalogId === "aimlapi" || isBuiltinAimlBaseUrl(p.baseUrl)),
    ) || null
  );
}

function keyValuesOf(provider) {
  const out = [];
  if (provider && provider.apiKey) out.push(String(provider.apiKey));
  for (const entry of Array.isArray(provider?.keys) ? provider.keys : []) {
    const value = entry && typeof entry === "object" ? entry.value : entry;
    if (value) out.push(String(value));
  }
  return out;
}

function fillBuiltinKey(provider, key, now) {
  if (!provider || !key) return false;
  let changed = false;
  const hadKey = keyValuesOf(provider).includes(key);
  if (!String(provider.apiKey || "").trim()) {
    provider.apiKey = key;
    changed = true;
  }
  if (!hadKey) {
    provider.keys = Array.isArray(provider.keys) ? [...provider.keys] : [];
    provider.keys.push({ value: key, addedAt: now(), source: "builtin", status: "working" });
    changed = true;
  }
  return changed;
}

/**
 * Make the built-in providers available:
 *  - add the local Free-LLM Router when the config has no providers, or no
 *    working active one;
 *  - add the AI/ML API provider when an AI/ML API key is present in the local
 *    key file (or when the user already added an AI/ML API card);
 *  - fill keys from the local key file when a card has no key yet;
 *  - keep the starting models on the AI/ML API card (never drop fetched ones);
 *  - remove the auto-added built-in LLM7 card from older builds (LLM7 is not
 *    free; a card the user added by hand is kept);
 *  - make a built-in provider active only when no configured provider is active
 *    (AI/ML API first when it has a key, else the free local router).
 *
 * Pure: returns { config, changed } and never removes or changes a provider
 * key the user already set up.
 */
export function ensureBuiltinAi(config, { builtinKey = "", aimlKey = "", now = () => Date.now() } = {}) {
  const input = config && typeof config === "object" ? config : {};
  const withFlags = applyProviderDefaults(input);
  const providers = Array.isArray(withFlags.config.providers) ? withFlags.config.providers.map((p) => (p && typeof p === "object" ? { ...p } : p)) : [];
  let changed = withFlags.changed;
  // LLM7 is not a free provider. Remove the auto-added built-in LLM7 card from
  // earlier builds. A card the user added by hand is kept.
  for (let i = providers.length - 1; i >= 0; i--) {
    const p = providers[i];
    if (p && p.id === "builtin-llm7" && p.builtin === true) {
      providers.splice(i, 1);
      changed = true;
    }
  }
  const routerKey = readBuiltinKey(builtinKey);
  const apiKey = readBuiltinAimlKey(aimlKey);
  const hadProviders = providers.length > 0;
  const active = providers.find((p) => p && p.id === input.activeProviderId) || null;
  let router = findBuiltinProvider(providers);
  let aiml = findAimlProvider(providers);

  if (!aiml && apiKey) {
    aiml = {
      id: BUILTIN_AIML_PROVIDER_ID,
      presetId: null,
      catalogId: BUILTIN_AIML.catalogId,
      name: BUILTIN_AIML.name,
      type: BUILTIN_AIML.type,
      baseUrl: BUILTIN_AIML.baseUrl,
      apiKey,
      keys: [{ value: apiKey, addedAt: now(), source: "builtin", status: "working" }],
      model: BUILTIN_AIML.model,
      keyUrl: BUILTIN_AIML.keyUrl,
      models: [...BUILTIN_AIML_STARTING_MODELS],
      enabled: true,
      priority: 100,
      builtin: true,
    };
    providers.push(aiml);
    changed = true;
  } else if (aiml) {
    if (fillBuiltinKey(aiml, apiKey, now)) changed = true;
    const merged = mergeBuiltinAimlModels([...(Array.isArray(aiml.models) ? aiml.models : []), ...BUILTIN_AIML_STARTING_MODELS]);
    if (JSON.stringify(merged) !== JSON.stringify(Array.isArray(aiml.models) ? aiml.models : [])) {
      aiml.models = merged;
      changed = true;
    }
    if (!aiml.model) {
      aiml.model = BUILTIN_AIML.model;
      changed = true;
    }
  }

  if (!router && (!hadProviders || !active)) {
    router = {
      id: BUILTIN_AI_PROVIDER_ID,
      presetId: null,
      catalogId: BUILTIN_AI.catalogId,
      name: BUILTIN_AI.name,
      type: BUILTIN_AI.type,
      baseUrl: BUILTIN_AI.baseUrl,
      apiKey: routerKey,
      keys: routerKey ? [{ value: routerKey, addedAt: now(), source: "builtin", status: "working" }] : [],
      model: BUILTIN_AI.model,
      keyUrl: BUILTIN_AI.keyUrl,
      models: [...BUILTIN_AI_MODELS],
      enabled: true,
      priority: 100,
      builtin: true,
    };
    providers.push(router);
    changed = true;
  } else if (router) {
    if (fillBuiltinKey(router, routerKey, now)) changed = true;
  }

  const next = { ...input, providers };
  if (!providers.some((p) => p && p.id === next.activeProviderId)) {
    const pick = aiml && aiml.apiKey ? aiml : router;
    if (pick) {
      next.activeProviderId = pick.id;
      next.activeModel = pick.model || (pick === aiml ? BUILTIN_AIML.model : BUILTIN_AI.model);
      changed = true;
    }
  }
  // When the AI/ML API key is set, move a still-default built-in router active
  // choice to the AI/ML API card. A user-added provider is never switched.
  if (aiml && aiml.apiKey && next.activeProviderId === BUILTIN_AI_PROVIDER_ID) {
    next.activeProviderId = aiml.id;
    next.activeModel = aiml.model || BUILTIN_AIML.model;
    changed = true;
  }
  if (aiml && next.activeProviderId === aiml.id && !next.activeModel) {
    next.activeModel = aiml.model || BUILTIN_AIML.model;
    changed = true;
  }
  if (router && next.activeProviderId === router.id && !next.activeModel) {
    next.activeModel = router.model || BUILTIN_AI.model;
    changed = true;
  }
  return { config: next, changed };
}

/**
 * Save the full AI/ML API model list (from GET /models) on its provider card.
 * Keeps the two starting models at the front. Pure.
 */
export function updateBuiltinAimlModels(config, fetched, { now = () => Date.now() } = {}) {
  const input = config && typeof config === "object" ? config : {};
  const providers = Array.isArray(input.providers) ? input.providers.map((p) => (p && typeof p === "object" ? { ...p } : p)) : [];
  const aiml = findAimlProvider(providers);
  if (!aiml) return { config: input, changed: false };
  const before = Array.isArray(aiml.models) ? aiml.models : [];
  const models = mergeBuiltinAimlModels([...before, ...(Array.isArray(fetched) ? fetched : [])]);
  const hadFetched = !!aiml.modelsFetchedAt;
  if (JSON.stringify(models) !== JSON.stringify(before) || !hadFetched) {
    aiml.models = models;
    aiml.modelsFetchedAt = now();
    return { config: { ...input, providers }, changed: true };
  }
  return { config: input, changed: false };
}

/**
 * When the model call fails because the local router is not running, return a
 * plain-English hint. Returns null for any other provider or error.
 */
export function builtinRouterOffError(provider, error) {
  if (!provider || !isBuiltinRouterBaseUrl(provider.baseUrl)) return null;
  const msg = String((error && error.message) || error || "");
  if (!/failed to fetch|networkerror|load failed|econnrefused|connection refused|fetch failed|err_connection_refused/i.test(msg)) {
    return null;
  }
  return "The built-in Free-LLM Router is not running on this computer. Start Trust5 with Start-Trust5.cmd on this PC, then try again. Or add another provider in Settings.";
}
