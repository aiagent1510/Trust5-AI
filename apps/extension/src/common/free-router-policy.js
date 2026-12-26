// Free-pool route health: remembers which free providers recently ran out of
// quota and ranks the rest so the next call starts with the healthiest option.
//
// The ranking idea follows the public "bandit" scoring described in
// FreeLLMAPI (github.com/tashfeenahmed/freellmapi, MIT, services/scoring.ts):
// reliability weighted most, speed second, with a cooldown guardrail after
// rate-limit errors. This file is an independent Trust5 implementation for a
// small browser extension; no FreeLLMAPI source was copied.

const BASE_COOLDOWN_MS = 60_000;
const MAX_COOLDOWN_MS = 15 * 60_000;
const LATENCY_SCALE_MS = 8000;

const health = new Map();

function keyFor(provider) {
  return String((provider && (provider.id || provider.catalogId || provider.baseUrl)) || "");
}

export function _resetPoolPolicyForTest() {
  health.clear();
}

function entry(key) {
  if (!health.has(key)) health.set(key, { ok: 0, fail: 0, avgMs: 0, cooldownUntil: 0 });
  return health.get(key);
}

/** Record a provider that answered. Clears any cooldown. */
export function noteProviderSuccess(provider, { latencyMs = 0, now = Date.now() } = {}) {
  const key = keyFor(provider);
  if (!key) return;
  const e = entry(key);
  e.ok += 1;
  e.fail = 0;
  e.cooldownUntil = 0;
  const ms = Math.max(0, Number(latencyMs) || 0);
  e.avgMs = e.avgMs ? Math.round(e.avgMs * 0.7 + ms * 0.3) : ms;
  health.set(key, e);
}

/** Record a quota/rate-limit failure. The provider cools down for longer each time. */
export function noteProviderQuotaFailure(provider, { now = Date.now() } = {}) {
  const key = keyFor(provider);
  if (!key) return;
  const e = entry(key);
  e.fail += 1;
  const wait = Math.min(MAX_COOLDOWN_MS, BASE_COOLDOWN_MS * 2 ** Math.min(4, e.fail - 1));
  e.cooldownUntil = now + wait;
  health.set(key, e);
}

export function isCoolingDown(provider, now = Date.now()) {
  const key = keyFor(provider);
  if (!key) return false;
  const e = health.get(key);
  return !!(e && e.cooldownUntil > now);
}

/**
 * Score in [0, 1]: 75% reliability (smoothed success ratio) and 25% speed.
 * A provider with no history scores 0.5, so it is tried before a provider
 * with a poor record but after a proven fast one.
 */
export function scoreProvider(provider, now = Date.now()) {
  const e = health.get(keyFor(provider));
  if (!e) return 0.5;
  const reliability = (e.ok + 1) / (e.ok + e.fail + 2);
  const speed = e.avgMs > 0 ? Math.max(0, 1 - e.avgMs / LATENCY_SCALE_MS) : 0.5;
  const base = reliability * 0.75 + speed * 0.25;
  // Guardrail: a provider in cooldown is demoted hard, never promoted.
  return e.cooldownUntil > now ? base * 0.25 : base;
}

/**
 * Order alternates for the next fallback attempt: providers that are not
 * cooling down first, highest score first; cooling-down providers stay at the
 * back (so a caller can still use them as a last resort). Stable for ties.
 */
export function orderAlternates(alternates, now = Date.now()) {
  return (alternates || [])
    .map((provider, index) => ({
      provider,
      index,
      cooling: isCoolingDown(provider, now),
      score: scoreProvider(provider, now),
    }))
    .sort((a, b) => Number(a.cooling) - Number(b.cooling) || b.score - a.score || a.index - b.index)
    .map((x) => x.provider);
}
