// Provider routing and failure policy: classify provider failures, decide
// when to fail over, rank routes by cost tier and keep free/local options
// ahead of paid ones. Pure logic, no browser APIs.

import { profileForCapability, orderProvidersForCapability } from "./capability-router.js";
import { orderAlternates } from "./free-router-policy.js";

export const FAILURE_KINDS = ["quota", "auth", "timeout", "server", "bad_request", "aborted", "unknown"];

const QUOTA_RE = /\b(quota|rate.?limit|insufficient|billing|credit|exceeded|too many requests|payment required|unavailable)\b/i;
const TIMEOUT_RE = /\b(timed? ?out|timeout|etimedout|deadline)\b/i;
const BAD_REQUEST_RE = /\b(model not found|bad request|invalid model|not found)\b/i;

function statusOf(error) {
  if (!error || typeof error !== "object") return 0;
  const s = Number(error.status ?? error.statusCode ?? 0);
  return Number.isFinite(s) ? s : 0;
}

function messageOf(error) {
  if (typeof error === "string") return error;
  if (!error || typeof error !== "object") return "";
  return String(error.message || "");
}

/**
 * Put a provider error in one bucket so callers can decide whether another
 * provider is likely to do better. Never throws.
 */
export function classifyProviderFailure(error) {
  const status = statusOf(error);
  const message = messageOf(error);
  const name = error && typeof error === "object" ? String(error.name || "") : "";

  if ((error && error.signalAborted === true) || (name === "AbortError" && !TIMEOUT_RE.test(message))) return "aborted";
  if (status === 429 || status === 402) return "quota";
  if (status === 401 || status === 403) return "auth";
  if (status === 408 || TIMEOUT_RE.test(message)) return "timeout";
  if (status >= 500 && status <= 599) return "server";
  if ([400, 404, 405, 422].includes(status) || BAD_REQUEST_RE.test(message)) return "bad_request";
  if ((error && error.unavailable === true) || QUOTA_RE.test(message)) return "quota";
  return "unknown";
}

/**
 * True when the failure is a kind the caller asked to fail over on.
 * Streaming output is never retried (it would duplicate text). Aborts only
 * fail over when explicitly listed.
 */
export function shouldFailover(error, { streamed = false, failoverOn = ["quota"] } = {}) {
  if (streamed) return false;
  const kinds = Array.isArray(failoverOn) && failoverOn.length ? failoverOn : ["quota"];
  if (kinds.includes("all")) return true;
  return kinds.includes(classifyProviderFailure(error));
}

// Providers known to have a useful free tier. A key may still be a paid
// account, so this only orders routes; it never blocks a paid route.
export const FREE_TIER_IDS = [
  "google", "groq", "cerebras", "openrouter", "github-models", "cloudflare",
  "mistral", "nvidia", "sambanova", "cohere", "qwen-cn", "modelscope",
  "openjarvis",
];

const PAID_IDS = ["openai", "anthropic", "venice"];
const PAID_HOSTS = ["api.openai.com", "api.anthropic.com", "api.venice.ai"];
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "0.0.0.0", "::1", "[::1]"];

function providerBase(provider) {
  return String((provider && (provider.baseUrl || provider.base)) || "").trim();
}

/** Cost bucket: local < free < free_tier < paid < unknown. */
export function providerCostTier(provider) {
  if (!provider || typeof provider !== "object") return "unknown";
  const base = providerBase(provider);
  const rawType = String(provider.type || "").toLowerCase();
  if (rawType === "builtin" || base.startsWith("builtin://")) return "free";
  if (provider.noKey === true || provider.builtin === true) return "free";
  let host = "";
  try {
    host = new URL(base).hostname.toLowerCase();
  } catch {
    // Not a URL (for example a bare local name) — keep checking by text.
  }
  if (host && (LOCAL_HOSTS.includes(host) || host.endsWith(".local"))) return "local";
  if (host === "text.pollinations.ai") return "free";
  const id = String(provider.catalogId || provider.id || "").toLowerCase();
  if (id === "pollinations" || base.includes("text.pollinations.ai")) return "free";
  if (String(provider.model || "").endsWith(":free")) return "free";
  const paidId = PAID_IDS.includes(id);
  const paidHost = host && PAID_HOSTS.includes(host);
  if (paidId || paidHost) return "paid";
  if (provider.freeTier === true || FREE_TIER_IDS.includes(id)) return "free_tier";
  return "unknown";
}

const TIER_RANK = { local: 0, free: 1, free_tier: 2, paid: 3, unknown: 4 };

function configured(provider) {
  return !!(provider && provider.baseUrl && provider.model);
}

/**
 * Order providers for a turn. A matching capability profile wins first, then
 * the active provider, then the rest by cost tier (free/local first) and
 * health order. Returns [{ provider, model, reason, costTier }]. Pure.
 */
export function planProviderOrder({
  capability = "general",
  providers = [],
  profiles = null,
  activeProviderId = null,
  activeModel = null,
  now = Date.now(),
} = {}) {
  const list = Array.isArray(providers) ? providers.filter(Boolean) : [];
  const byId = new Map();
  for (const p of list) if (p && p.id && !byId.has(p.id)) byId.set(p.id, p);

  const out = [];
  const seen = new Set();
  const add = (provider, model, reason) => {
    const m = typeof model === "string" ? model.trim() : "";
    if (!configured(provider) || !m) return;
    const key = `${provider.id}\u0000${m}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ provider, model: m, reason, costTier: providerCostTier(provider) });
  };

  // 1) Capability profile route (if the profile names a configured provider).
  const profileId = profileForCapability(capability);
  if (profileId && profiles && typeof profiles === "object") {
    const p = profiles[profileId];
    if (p && p.providerId && p.model) {
      const provider = byId.get(p.providerId);
      if (configured(provider)) add(provider, p.model, `profile:${profileId}`);
    }
  }

  // 2) The active provider, unless the profile already picked the same pair.
  if (activeProviderId) {
    const active = byId.get(activeProviderId);
    if (configured(active)) add(active, activeModel || active.model, "active");
  }

  // 3) Everything else: cheap routes first, healthy routes first within a tier.
  const rest = list.filter((p) => configured(p) && !out.some((r) => r.provider.id === p.id && r.model === p.model));
  const healthyOrder = orderAlternates(rest, now);
  const healthIndex = new Map(healthyOrder.map((p, i) => [p, i]));
  const originalIndex = new Map(rest.map((p, i) => [p, i]));
  rest.sort((a, b) => {
    const tier = TIER_RANK[providerCostTier(a)] - TIER_RANK[providerCostTier(b)];
    if (tier) return tier;
    const health = (healthIndex.get(a) ?? 0) - (healthIndex.get(b) ?? 0);
    if (health) return health;
    return (originalIndex.get(a) ?? 0) - (originalIndex.get(b) ?? 0);
  });
  for (const provider of rest) add(provider, provider.model, "configured");
  return out;
}

/** Short line for logs and warnings: "Primary (auth failed) → Backup (ok)". */
export function failoverRouteSummary(attempts) {
  if (!Array.isArray(attempts) || !attempts.length) return "";
  return attempts
    .map((a) => {
      const name = (a && a.providerName) || "Provider";
      if (a && a.ok) return `${name} (ok)`;
      const kind = (a && a.kind) || "unknown";
      return `${name} (${kind} failed)`;
    })
    .join(" → ");
}

// Re-export the capability helper used by callers that only import this file.
export { orderProvidersForCapability };
