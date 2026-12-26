// Free-pool fallback — when the active provider is out of free quota (or,
// when asked, fails with auth/timeout/server errors), try the next configured
// provider instead of dying. Pure logic, no chrome APIs, so it runs anywhere.
//
// A "quota error" is the provider saying "you're out of free credit /
// rate-limited / need billing" — exactly what happens when a free tier runs
// dry mid-day. Wrong-key or bad-model errors are NOT quota errors by default:
// quota-only is the backward-compatible default. Callers such as the agent
// pass opts.failoverOn = ["quota","auth","timeout","server"] to keep working
// when one configured key or server is broken.

import { noteProviderSuccess, noteProviderQuotaFailure, orderAlternates } from "./free-router-policy.js";
import { shouldFailover } from "./provider-router.js";
import { callWithKeyPool } from "./key-pool.js";
import { orderFailoverProviders } from "./colab-provider.js";

const QUOTA_RE = /\b(quota|rate.?limit|insufficient|billing|credit|exceeded|too many requests|payment required)\b/i;

export function isQuotaError(e) {
  if (!e) return false;
  if (e.unavailable === true) return true;
  if (e.status === 429 || e.status === 402) return true;
  return QUOTA_RE.test(String(e.message || e));
}

// Call `call(provider, opts)`; on a failover-worthy error, walk `alternates`
// (each is a provider object that already has its own apiKey/baseUrl/model).
// A fallback only happens if nothing was streamed to the user yet — once
// tokens have hit the screen, retrying elsewhere would duplicate them.
//
// opts.onDelta is wrapped to track "streamed anything". opts.failoverOn picks
// the failure kinds to retry elsewhere (default ["quota"]). Errors that are
// not failover-worthy are rethrown untouched.
export async function callWithFallback(call, provider, opts, alternates, onFallback = null) {
  let streamed = false;
  const wrappedOpts = { ...opts };
  if (typeof opts.onDelta === "function") {
    const orig = opts.onDelta;
    wrappedOpts.onDelta = (t) => { streamed = true; orig(t); };
  }
  const failoverOn = Array.isArray(opts.failoverOn) && opts.failoverOn.length ? opts.failoverOn : ["quota"];
  const worth = (err) => shouldFailover(err, { streamed: false, failoverOn });
  const started = Date.now();
  const keySwitch = (p, from, to, err, kind) => {
    if (typeof opts.onKeySwitch === "function") {
      try { opts.onKeySwitch(p, from, to, err, kind); } catch { /* never breaks a call */ }
    }
  };
  try {
    const out = await callWithKeyPool(call, provider, wrappedOpts, { onKeySwitch: keySwitch });
    noteProviderSuccess(provider, { latencyMs: Date.now() - started });
    return out;
  } catch (e) {
    const allow = !streamed && !signalAborted(opts.signal) && worth(e);
    // Put a failing provider in cooldown for any failover kind so the next
    // call starts with a healthier route.
    if (allow) noteProviderQuotaFailure(provider);
    if (!allow) throw e;
    // Try healthy alternates first; providers that just failed sit at the
    // back of the list and are skipped when better options exist.
    for (const alt of orderAlternates(alternates || []).slice(0, 3)) {
      if (signalAborted(opts.signal)) throw e;
      const altOpts = {
        ...wrappedOpts,
        model: alt.model || opts.model,
        system: opts.system,
      };
      const altStart = Date.now();
      try {
        const out = await callWithKeyPool(call, alt, altOpts, { onKeySwitch: keySwitch });
        noteProviderSuccess(alt, { latencyMs: Date.now() - altStart });
        if (onFallback) onFallback(alt, provider, e);
        return out;
      } catch (e2) {
        if (worth(e2)) noteProviderQuotaFailure(alt);
        if (!worth(e2)) throw e2;
        // next alternate
      }
    }
    throw e;
  }
}

function signalAborted(signal) {
  return !!(signal && signal.aborted);
}

// Pick the other providers worth falling back to: configured, a base URL,
// and a model chosen. No key requirement — keyless providers (Pollinations)
// carry an empty key by design, and a keyless call to a keyed provider just
// fails and gets skipped by the fallback loop.
export function fallbackPool(config, activeId) {
  // Enabled providers only, ordered by priority (lowest number first).
  // Disabled cards and the active provider are skipped.
  return orderFailoverProviders(config?.providers || [], activeId);
}
