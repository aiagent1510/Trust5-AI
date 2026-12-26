// Per-provider usage counters — how many model calls each of YOUR providers
// has made today, from this browser. Pure functions; providers.js owns the
// chrome.storage wiring. One tick per callModel() (success or failure).
//
// Day-keyed so counters reset at local midnight — matching how free tiers
// reset daily. Deliberately coarse (no token accounting): enough to see
// "Groq: 214 calls today, maybe switch before the wall".

export function dayKey(now = Date.now()) {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// state: { [providerId]: { day: "YYYY-MM-DD", ok: n, fail: n } }
export function tickUsage(state, providerId, ok, now = Date.now()) {
  const day = dayKey(now);
  const prev = state?.[providerId];
  const cur = prev && prev.day === day ? { ...prev } : { day, ok: 0, fail: 0 };
  cur[ok ? "ok" : "fail"] += 1;
  return { ...(state || {}), [providerId]: cur };
}

export function usageToday(state, providerId, now = Date.now()) {
  const day = dayKey(now);
  const e = state?.[providerId];
  return e && e.day === day ? { ...e } : { day, ok: 0, fail: 0 };
}

// The panel-side summary: total calls today for one provider, or null when it
// hasn't been called today (so the UI can hide the chip entirely).
export function usageTotalToday(state, providerId, now = Date.now()) {
  const { ok, fail } = usageToday(state, providerId, now);
  const total = ok + fail;
  return total > 0 ? { ok, fail, total } : null;
}

// Drop providers whose last activity wasn't today — keeps storage tidy when
// you remove cards or switch providers around.
export function pruneUsage(state, now = Date.now()) {
  const day = dayKey(now);
  const out = {};
  for (const [id, e] of Object.entries(state || {})) {
    if (e && e.day === day) out[id] = e;
  }
  return out;
}
