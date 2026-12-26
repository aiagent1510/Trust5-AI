// Stage 4 — opt-in key validation against the owning provider only.
//
// Rate limit: at most one request per provider every 2 seconds and at most
// 10 validations per provider per scan. HTTP 429 backs off 2 s, 4 s, 8 s and
// stops after 3 retries. A failed key is never sent to a third party and is
// never retried automatically except for 429.

import { normalizeProviderName } from "../../vault/src/vault.mjs";

export const VALIDATION_ENDPOINTS = {
  openai: { url: "https://api.openai.com/v1/models", auth: "bearer" },
  anthropic: { url: "https://api.anthropic.com/v1/models", auth: "anthropic" },
  openrouter: { url: "https://openrouter.ai/api/v1/key", auth: "bearer" },
  google: { url: "https://generativelanguage.googleapis.com/v1beta/models", auth: "google-query" },
  stripe: { url: "https://api.stripe.com/v1/account", auth: "bearer" },
};

export const RETRY_DELAYS_MS = [2000, 4000, 8000];
export const MAX_RETRIES = 3;
export const MAX_PER_PROVIDER_PER_SCAN = 10;
export const MIN_INTERVAL_MS = 2000;

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function buildValidationRequest(provider, key) {
  const id = normalizeProviderName(provider);
  const ep = VALIDATION_ENDPOINTS[id];
  if (!ep) return null;
  const headers = { Accept: "application/json" };
  let url = ep.url;
  if (ep.auth === "bearer") headers.Authorization = `Bearer ${key}`;
  else if (ep.auth === "anthropic") {
    headers["x-api-key"] = key;
    headers["anthropic-version"] = "2023-06-01";
  } else if (ep.auth === "google-query") {
    url = `${ep.url}?key=${encodeURIComponent(key)}`;
  }
  return { url, headers, provider: id };
}

export function redactMessage(message, key) {
  let text = String(message || "");
  if (key) text = text.split(String(key)).join("<redacted>");
  text = text.replace(/sk-[A-Za-z0-9_-]{8,}/g, "<redacted>").replace(/AIza[0-9A-Za-z_-]{10,}/g, "<redacted>");
  return text.replace(/\s+/g, " ").trim().slice(0, 160);
}

function extractIdentity(provider, body) {
  if (!body || typeof body !== "object") return `${provider}:verified`;
  if (typeof body.id === "string" && body.id) return body.id.slice(0, 120);
  if (body.account && typeof body.account.id === "string") return body.account.id.slice(0, 120);
  if (body.data && typeof body.data === "object" && !Array.isArray(body.data)) {
    if (typeof body.data.label === "string" && body.data.label) return body.data.label.slice(0, 120);
    if (typeof body.data.id === "string" && body.data.id) return body.data.id.slice(0, 120);
  }
  if (typeof body.organization === "string" && body.organization) return body.organization.slice(0, 120);
  return `${provider}:verified`;
}

function extractScopes(body) {
  if (!body || typeof body !== "object") return null;
  if (Array.isArray(body.scopes)) return body.scopes.map(String).join(",").slice(0, 300);
  if (typeof body.scopes === "string") return body.scopes.slice(0, 300);
  if (body.data && Array.isArray(body.data.scopes)) return body.data.scopes.map(String).join(",").slice(0, 300);
  return null;
}

async function fetchOnce(fetchImpl, url, headers, timeoutMs, key) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch { /* ignore */ } }, timeoutMs);
  try {
    const res = await fetchImpl(url, { method: "GET", headers, signal: ctrl.signal, cache: "no-store" });
    let body = null;
    try {
      if (typeof res.json === "function") body = await res.json();
      else if (typeof res.text === "function") body = JSON.parse(await res.text());
    } catch { body = null; }
    return { status: Number(res.status) || 0, statusText: String(res.statusText || ""), body };
  } catch (e) {
    return { status: 0, statusText: "", body: null, error: e && e.name === "AbortError" ? "timeout" : redactMessage(e && e.message, key) };
  } finally {
    clearTimeout(timer);
  }
}

export async function validateOne({
  provider,
  value,
  fetchImpl = globalThis.fetch,
  sleep = defaultSleep,
  now = Date.now,
  maxRetries = MAX_RETRIES,
  retryDelays = RETRY_DELAYS_MS,
  timeoutMs = 10000,
} = {}) {
  const req = buildValidationRequest(provider, value);
  if (!req) return { ok: false, status: 0, validationError: "unsupported_provider", attempts: 0, delays: [] };
  if (typeof fetchImpl !== "function") return { ok: false, status: 0, validationError: "no_fetch", attempts: 0, delays: [] };
  const delays = [];
  let attempts = 0;
  let res = null;
  for (;;) {
    attempts += 1;
    res = await fetchOnce(fetchImpl, req.url, req.headers, timeoutMs, value);
    if (res.status !== 429 || attempts > maxRetries) break;
    const delay = retryDelays[Math.min(attempts - 1, retryDelays.length - 1)];
    delays.push(delay);
    await sleep(delay);
  }
  const iso = new Date(typeof now === "function" ? now() : Date.now()).toISOString();
  if (res.status >= 200 && res.status < 300) {
    return {
      ok: true,
      status: res.status,
      validatedAt: iso,
      identity: extractIdentity(req.provider, res.body),
      scopes: extractScopes(res.body),
      validationError: null,
      attempts,
      delays,
    };
  }
  let validationError;
  if (res.status === 401 || res.status === 403) validationError = `${res.status} invalid_key`;
  else if (res.status === 429) validationError = "429 rate_limited";
  else if (res.status === 0) validationError = res.error === "timeout" ? "timeout" : `network_error${res.error ? `: ${res.error}` : ""}`;
  else {
    const detail = res.body && typeof res.body === "object"
      ? (res.body.error && (res.body.error.message || res.body.error)) || res.body.message || res.statusText
      : res.statusText;
    validationError = `${res.status} ${redactMessage(typeof detail === "string" ? detail : "request_failed", value)}`.trim();
  }
  return { ok: false, status: res.status, validationError: validationError.slice(0, 180), attempts, delays };
}

export function createRateLimiter({ minIntervalMs = MIN_INTERVAL_MS, now = Date.now, sleep = defaultSleep } = {}) {
  const last = new Map();
  return {
    async wait(provider) {
      const prev = last.get(provider);
      const current = now();
      if (prev !== undefined) {
        const waitMs = minIntervalMs - (current - prev);
        if (waitMs > 0) await sleep(waitMs);
      }
      last.set(provider, now());
    },
    touch(provider) {
      last.set(provider, now());
    },
  };
}

/**
 * Validate a list of items [{ provider, value, ... }].
 * Returns one result per item. Extra items over maxPerProvider are skipped
 * with { skipped: true, reason: "per_provider_scan_limit" }.
 */
export async function validateCandidates(items, {
  fetchImpl = globalThis.fetch,
  sleep = defaultSleep,
  now = Date.now,
  maxPerProvider = MAX_PER_PROVIDER_PER_SCAN,
  minIntervalMs = MIN_INTERVAL_MS,
  timeoutMs = 10000,
  retryDelays = RETRY_DELAYS_MS,
} = {}) {
  const limiter = createRateLimiter({ minIntervalMs, now, sleep });
  const groups = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const provider = normalizeProviderName(item && item.provider);
    if (!provider || !item.value) continue;
    if (!groups.has(provider)) groups.set(provider, []);
    groups.get(provider).push({ ...item, provider });
  }
  const results = [];
  for (const [provider, list] of groups) {
    let count = 0;
    for (const item of list) {
      if (count >= maxPerProvider) {
        results.push({ item, provider, skipped: true, ok: false, reason: "per_provider_scan_limit" });
        continue;
      }
      count += 1;
      await limiter.wait(provider);
      const result = await validateOne({ provider, value: item.value, fetchImpl, sleep, now, timeoutMs, retryDelays });
      limiter.touch(provider);
      results.push({ item, provider, ...result });
    }
  }
  return results;
}
