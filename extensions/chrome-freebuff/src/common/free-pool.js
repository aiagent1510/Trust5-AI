// Free-pool fallback — when the active provider is out of free quota, try
// the next configured provider instead of dying. Pure logic, no chrome APIs,
// so it runs anywhere.
//
// A "quota error" is the provider saying "you're out of free credit /
// rate-limited / need billing" — exactly what happens when a free tier runs
// dry mid-day. Wrong-key or bad-model errors are NOT quota errors: falling
// back would just retry the same mistake somewhere else.

const QUOTA_RE = /\b(quota|rate.?limit|insufficient|billing|credit|exceeded|too many requests|payment required)\b/i;

export function isQuotaError(e) {
  if (!e) return false;
  if (e.status === 429 || e.status === 402) return true;
  return QUOTA_RE.test(String(e.message || e));
}

// Call `call(provider, opts)`; on a quota error, walk `alternates` (each is
// a provider object that already has its own apiKey/baseUrl/model). A
// fallback only happens if nothing was streamed to the user yet — once
// tokens have hit the screen, retrying elsewhere would duplicate them.
//
// opts.onDelta is wrapped to track "streamed anything". Errors from the
// primary that aren't quota errors are rethrown untouched.
export async function callWithFallback(call, provider, opts, alternates, onFallback = null) {
  let streamed = false;
  const wrappedOpts = { ...opts };
  if (typeof opts.onDelta === "function") {
    const orig = opts.onDelta;
    wrappedOpts.onDelta = (t) => { streamed = true; orig(t); };
  }
  try {
    return await call(provider, wrappedOpts);
  } catch (e) {
    if (signalAborted(opts.signal) || streamed || !isQuotaError(e)) throw e;
    for (const alt of (alternates || []).slice(0, 3)) {
      if (signalAborted(opts.signal)) throw e;
      const altOpts = {
        ...wrappedOpts,
        model: alt.model || opts.model,
        system: opts.system,
      };
      try {
        const out = await call(alt, altOpts);
        if (onFallback) onFallback(alt, provider, e);
        return out;
      } catch (e2) {
        if (!isQuotaError(e2)) throw e2;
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
  return (config?.providers || []).filter(
    (p) => p.id !== activeId && p.baseUrl && p.model,
  );
}
