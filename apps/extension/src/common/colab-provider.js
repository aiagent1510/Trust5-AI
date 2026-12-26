// Google Colab · Muse provider: a temporary OpenAI-compatible endpoint that
// runs on a Colab GPU (llama.cpp + ngrok). The endpoint address is typed by
// the user and is never hard-coded. Pure logic, no browser APIs.

export const COLAB_CATALOG_ID = "colab-muse";
export const COLAB_PROVIDER_NAME = "Google Colab · Muse";
export const COLAB_DEFAULT_MODEL = "Muse-Glimmer-1.5-30B-Uncensored-Q4_K_M.gguf";
export const DEFAULT_PROVIDER_PRIORITY = 100;

const EXPIRED_MESSAGE =
  "The Colab endpoint is offline or its address expired. Start the Colab runtime again, then paste the new HTTPS address that ends in /v1.";
const UNAVAILABLE_MESSAGE =
  "The Colab server is not available right now. The Colab runtime may have stopped. Start it again, then try again.";
const MODEL_MISSING_MESSAGE =
  "The Colab server is running, but the model was not found. Check the model name.";
const AUTH_MESSAGE =
  "The Colab server rejected the API key. Check the TRUST5_API_KEY value in the notebook and in Trust5.";
const KEY_MISSING_MESSAGE =
  "The Colab server needs an API key. Paste the TRUST5_API_KEY value from the notebook.";

/** True when this provider card is the Google Colab · Muse profile. */
export function isColabProvider(provider) {
  if (!provider || typeof provider !== "object") return false;
  if (provider.catalogId === COLAB_CATALOG_ID || provider.id === COLAB_CATALOG_ID || provider.presetId === COLAB_CATALOG_ID) return true;
  return /google colab\s*[·-]?\s*muse|colab\s*[·-]\s*muse/i.test(String(provider.name || ""));
}

/**
 * Validate the user-entered Colab endpoint. It must be a public HTTPS URL
 * that ends in /v1, with no embedded credentials, query or fragment.
 */
export function validateColabEndpoint(raw) {
  const value = String(raw || "").trim();
  if (!value) {
    return { ok: false, error: "Enter the Google Colab endpoint. It must be an HTTPS address that ends in /v1." };
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, error: "The Colab endpoint is not a valid URL. Use the HTTPS address from Colab that ends in /v1." };
  }
  if (url.username || url.password) {
    return { ok: false, error: "The Colab endpoint must not contain a username or password." };
  }
  if (url.protocol !== "https:") {
    return { ok: false, error: "The Colab endpoint must use HTTPS and end in /v1." };
  }
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]") {
    return { ok: false, error: "Use the public HTTPS address from Colab, not a local address." };
  }
  const path = url.pathname.replace(/\/+$/, "");
  if (!/\/v1$/.test(path)) {
    return { ok: false, error: "The Colab endpoint must end in /v1. Copy the full TRUST5_ENDPOINT value." };
  }
  if (url.search || url.hash) {
    return { ok: false, error: "The Colab endpoint must not contain a query string or # fragment." };
  }
  return { ok: true, baseUrl: `${url.origin}${path}` };
}

/** Read the API key from provider.apiKey or the first key in provider.keys. */
export function colabKeyOf(provider) {
  if (!provider || typeof provider !== "object") return "";
  const direct = String(provider.apiKey || "").trim();
  if (direct) return direct;
  for (const entry of Array.isArray(provider.keys) ? provider.keys : []) {
    const value = String(entry && typeof entry === "object" ? entry.value || "" : entry || "").trim();
    if (value) return value;
  }
  return "";
}

/**
 * Validate a Colab provider profile. Returns every problem as plain English.
 */
export function validateColabProfile(provider) {
  const errors = [];
  const endpoint = validateColabEndpoint(provider && provider.baseUrl);
  if (!endpoint.ok) errors.push(endpoint.error);
  if (!String((provider && provider.model) || "").trim()) errors.push("Enter the model name for the Colab profile.");
  if (!colabKeyOf(provider)) errors.push(KEY_MISSING_MESSAGE);
  return { ok: errors.length === 0, errors, error: errors[0] || null };
}

/**
 * Turn a Colab failure (HTTP status, network message or response body) into a
 * clear message. Returns null when the input does not look like a Colab error.
 */
export function colabErrorMessage({ status = 0, message = "", body = "" } = {}) {
  const code = Number(status) || 0;
  const msg = String(message || "");
  const raw = String(body || "");
  const combined = `${msg} ${raw}`;

  if (
    /<\s*html|err[_-]?ngrok|ngrok.*(?:offline|expired|not found)|tunnel.*(?:expired|offline|not found)|endpoint.*(?:offline|expired)/i.test(combined)
  ) {
    return EXPIRED_MESSAGE;
  }
  if (/model.{0,40}(?:not found|does not exist|is missing)|no such model|unknown model|model_not_found/i.test(combined)) {
    return MODEL_MISSING_MESSAGE;
  }
  if (code === 401 || code === 403) return AUTH_MESSAGE;
  if (code === 404) return MODEL_MISSING_MESSAGE;
  if (code >= 500) return UNAVAILABLE_MESSAGE;
  if (
    code === 0 &&
    /failed to fetch|networkerror|load failed|fetch failed|econnrefused|connection refused|err_connection_refused|enotfound|err_name_not_resolved|network request failed|offline|socket|timed? ?out|timeout|abort/i.test(combined)
  ) {
    return "Cannot reach the Colab server. The Colab runtime may have stopped or its address expired. Start it again and paste the new HTTPS address.";
  }
  if (code === 0 && /^\s*$/.test(msg) && /^\s*$/.test(raw)) return null;
  return null;
}

/** Raised-by-request message for a Colab profile, or null for other providers. */
export function colabErrorFor(provider, error) {
  if (!isColabProvider(provider)) return null;
  const status = Number(error && (error.status ?? error.statusCode)) || 0;
  const message = String((error && error.message) || error || "");
  return colabErrorMessage({ status, message });
}

/** A numeric priority: lower numbers are tried first. Default 100. */
export function providerPriority(provider) {
  const value = Number(provider && provider.priority);
  if (!Number.isFinite(value)) return DEFAULT_PROVIDER_PRIORITY;
  return Math.max(1, Math.min(999, Math.round(value)));
}

/** Disabled cards are skipped by failover. Missing `enabled` means enabled. */
export function providerEnabled(provider) {
  return !(provider && provider.enabled === false);
}

/**
 * Add missing enabled/priority fields to every provider card without
 * changing any value the user already set. Pure.
 */
export function applyProviderDefaults(config) {
  const input = config && typeof config === "object" ? config : {};
  if (!Array.isArray(input.providers)) return { config: input, changed: false };
  let changed = false;
  const providers = input.providers.map((p) => {
    if (!p || typeof p !== "object") return p;
    const enabled = providerEnabled(p);
    const priority = providerPriority(p);
    if (p.enabled === enabled && p.priority === priority) return p;
    changed = true;
    return { ...p, enabled, priority };
  });
  if (!changed) return { config: input, changed: false };
  return { config: { ...input, providers }, changed: true };
}

/**
 * Failover order: enabled, configured providers first by priority (lower
 * number first), then by their order in the config. The active provider is
 * not included. Pure.
 */
export function orderFailoverProviders(providers, activeId = null) {
  return (Array.isArray(providers) ? providers : [])
    .map((provider, index) => ({ provider, index }))
    .filter(({ provider }) => provider && provider.id !== activeId && providerEnabled(provider) && provider.baseUrl && provider.model)
    .sort((a, b) => providerPriority(a.provider) - providerPriority(b.provider) || a.index - b.index)
    .map(({ provider }) => provider);
}

function legacyColabSettings(legacy) {
  if (!legacy || typeof legacy !== "object") return null;
  const nested = legacy.colab || legacy.colabMuse || legacy["colab-muse"] || legacy.colabSettings || legacy.colabProvider;
  const src = nested && typeof nested === "object" ? nested : {};
  const baseUrl = String(
    src.baseUrl ?? src.endpoint ?? src.endpointUrl ?? src.url ??
      legacy.colabBaseUrl ?? legacy.colabEndpoint ?? legacy.colabEndpointUrl ?? legacy.colabUrl ?? "",
  ).trim();
  const model = String(src.model ?? src.modelName ?? legacy.colabModel ?? legacy.colabModelName ?? "").trim();
  const apiKey = String(src.apiKey ?? src.key ?? legacy.colabApiKey ?? legacy.colabKey ?? "").trim();
  const enabledRaw = src.enabled ?? src.isEnabled ?? legacy.colabEnabled;
  const disabledRaw = src.disabled ?? legacy.colabDisabled;
  const priorityRaw = src.priority ?? src.order ?? legacy.colabPriority;
  const hasEnabled = enabledRaw !== undefined || disabledRaw !== undefined;
  const hasPriority = priorityRaw !== undefined && Number.isFinite(Number(priorityRaw));
  if (!baseUrl && !model && !apiKey && !hasEnabled && !hasPriority) return null;
  return {
    baseUrl,
    model,
    apiKey,
    hasEnabled,
    enabled: disabledRaw === true ? false : enabledRaw === false ? false : true,
    hasPriority,
    priority: hasPriority ? providerPriority({ priority: priorityRaw }) : DEFAULT_PROVIDER_PRIORITY,
  };
}

/**
 * Import an existing Colab configuration when one is present in a legacy
 * config (`config.colab`, `colabEndpoint`, ...). Only empty fields are filled
 * and an existing card is never overwritten. The selected provider is never
 * changed. Pure.
 */
export function importColabSettings(config, legacy = null, { now = () => Date.now(), makeId = null } = {}) {
  const input = config && typeof config === "object" ? config : {};
  const base = applyProviderDefaults(input);
  const providers = Array.isArray(base.config.providers)
    ? base.config.providers.map((p) => (p && typeof p === "object" ? { ...p } : p))
    : [];
  const legacySettings = legacyColabSettings(legacy);
  if (!legacySettings) return { config: base.config, changed: base.changed, imported: false };

  const index = providers.findIndex((p) => isColabProvider(p));
  let changed = base.changed || false;

  if (index >= 0) {
    const current = { ...providers[index] };
    const before = { ...current };
    if (!current.catalogId) current.catalogId = COLAB_CATALOG_ID;
    if (!String(current.baseUrl || "").trim() && legacySettings.baseUrl) current.baseUrl = legacySettings.baseUrl;
    if (!String(current.model || "").trim()) current.model = legacySettings.model || COLAB_DEFAULT_MODEL;
    if (!colabKeyOf(current) && legacySettings.apiKey) {
      current.apiKey = legacySettings.apiKey;
      current.keys = Array.isArray(current.keys) ? [...current.keys] : [];
      current.keys.push({ value: legacySettings.apiKey, addedAt: now(), source: "colab-import", status: "working" });
    }
    // Only set flags when the stored card did not have them yet.
    const original = input.providers && Array.isArray(input.providers) ? input.providers[index] : null;
    if (legacySettings.hasEnabled && original && original.enabled === undefined) current.enabled = legacySettings.enabled;
    if (legacySettings.hasPriority && original && original.priority === undefined) current.priority = legacySettings.priority;
    if (JSON.stringify(current) !== JSON.stringify(before)) {
      providers[index] = current;
      changed = true;
    }
    return { config: changed ? { ...base.config, providers } : base.config, changed, imported: true };
  }

  if (!legacySettings.baseUrl) {
    return { config: base.config, changed: base.changed, imported: false };
  }
  const id = makeId ? makeId() : `colab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const apiKey = legacySettings.apiKey;
  providers.push({
    id,
    presetId: null,
    catalogId: COLAB_CATALOG_ID,
    name: COLAB_PROVIDER_NAME,
    type: "openai",
    baseUrl: legacySettings.baseUrl,
    apiKey,
    keys: apiKey ? [{ value: apiKey, addedAt: now(), source: "colab-import", status: "working" }] : [],
    model: legacySettings.model || COLAB_DEFAULT_MODEL,
    keyUrl: "",
    models: [COLAB_DEFAULT_MODEL],
    enabled: legacySettings.hasEnabled ? legacySettings.enabled : true,
    priority: legacySettings.priority,
    importedFrom: "legacy-colab",
  });
  return { config: { ...base.config, providers }, changed: true, imported: true };
}
