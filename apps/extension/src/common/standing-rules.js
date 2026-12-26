// Standing site rules: every "always allow" / "block" rule the user set for a
// site. Settings lists them with the date they were set and a revoke button.
// Pure helpers (no chrome.* APIs), unit-tested in Node.
//
// sitePermissions stays the source of truth for decisions (the permission gate
// in background/permissions.js reads it). ruleMeta is an optional side map
// origin -> timestamp so older rules without a date still list as updatedAt
// null. Suggested storage key: SITE_RULE_META_KEY.

export const SITE_RULE_META_KEY = "siteRuleMeta";
export const RULE_VALUES = ["allow", "block"];

/** "allow" or "block", anything else -> null. */
export function normalizeRule(value) {
  const v = typeof value === "string" ? value.trim().toLowerCase() : "";
  return RULE_VALUES.includes(v) ? v : null;
}

/** Origin for a stored key or a pasted URL, or "" when it is not http(s). */
export function ruleOrigin(value) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return "";
  try {
    const u = new URL(raw.includes("://") ? raw : "https://" + raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    // Match permissions.originOf: lowercase host, no trailing dot, no default port.
    const host = u.hostname.toLowerCase().replace(/\.+$/, "");
    return `${u.protocol}//${host}${u.port ? ":" + u.port : ""}`;
  } catch {
    return "";
  }
}

/** A stored timestamp (number, or an object carrying one), or null. */
function stamp(value) {
  const n = typeof value === "number" ? value : value && typeof value === "object" ? value.updatedAt ?? value.at ?? value.createdAt : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Tolerant read of the ruleMeta map: origin -> timestamp (or {updatedAt}). */
export function readRuleMeta(raw) {
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw)) {
    const origin = ruleOrigin(key);
    const at = stamp(value);
    if (origin && at != null && !(out[origin] >= at)) out[origin] = at;
  }
  return out;
}

/** Human label for a rule. */
export function ruleLabel(rule) {
  const r = normalizeRule(rule);
  return r === "allow" ? "Always allowed" : r === "block" ? "Blocked" : "";
}

/**
 * The Settings list: [{ origin, rule, updatedAt }], newest first (rules with
 * no date last), then by origin. Junk entries and non-rules are dropped.
 * A duplicated origin keeps "block" (the stricter rule).
 */
export function listStandingRules(sitePermissions, ruleMeta) {
  const meta = readRuleMeta(ruleMeta);
  const byOrigin = new Map();
  if (sitePermissions && typeof sitePermissions === "object" && !Array.isArray(sitePermissions)) {
    for (const [key, value] of Object.entries(sitePermissions)) {
      const origin = ruleOrigin(key);
      const rule = normalizeRule(value);
      if (!origin || !rule) continue;
      if (byOrigin.get(origin) !== "block") byOrigin.set(origin, rule);
    }
  }
  const out = [];
  for (const [origin, rule] of byOrigin) out.push({ origin, rule, updatedAt: meta[origin] ?? null });
  out.sort((a, b) => {
    if (a.updatedAt !== b.updatedAt) {
      if (a.updatedAt == null) return 1;
      if (b.updatedAt == null) return -1;
      return b.updatedAt - a.updatedAt;
    }
    return a.origin < b.origin ? -1 : a.origin > b.origin ? 1 : 0;
  });
  return out;
}

/**
 * Set (or replace) a rule. Returns new plain objects; inputs are not changed.
 * Invalid origin or rule -> ok:false and unchanged copies.
 */
export function setRule(sitePermissions, ruleMeta, originInput, ruleValue, now = Date.now()) {
  const perms = sitePermissions && typeof sitePermissions === "object" && !Array.isArray(sitePermissions) ? { ...sitePermissions } : {};
  const meta = { ...readRuleMeta(ruleMeta) };
  const origin = ruleOrigin(originInput);
  const rule = normalizeRule(ruleValue);
  if (!origin || !rule) return { sitePermissions: perms, ruleMeta: meta, ok: false, origin, rule };
  // Drop any stale spelling of the same origin (trailing dot, uppercase host).
  for (const key of Object.keys(perms)) {
    if (key !== origin && ruleOrigin(key) === origin) delete perms[key];
  }
  perms[origin] = rule;
  meta[origin] = Number.isFinite(now) && now > 0 ? now : Date.now();
  return { sitePermissions: perms, ruleMeta: meta, ok: true, origin, rule };
}

/**
 * Revoke a rule for an origin. Also clears its date. Returns new plain objects
 * and `revoked` (true when a rule existed).
 */
export function revokeRule(sitePermissions, ruleMeta, originInput) {
  const perms = sitePermissions && typeof sitePermissions === "object" && !Array.isArray(sitePermissions) ? { ...sitePermissions } : {};
  const meta = { ...readRuleMeta(ruleMeta) };
  const origin = ruleOrigin(originInput);
  let revoked = false;
  if (!origin) return { sitePermissions: perms, ruleMeta: meta, revoked };
  for (const key of Object.keys(perms)) {
    if (ruleOrigin(key) === origin) {
      delete perms[key];
      revoked = true;
    }
  }
  for (const key of Object.keys(meta)) {
    if (key === origin || ruleOrigin(key) === origin) delete meta[key];
  }
  return { sitePermissions: perms, ruleMeta: meta, revoked };
}

/** Counts for the Settings header: total, allowed, blocked, latestAt. */
export function summarizeRules(rules) {
  const list = Array.isArray(rules) ? rules : [];
  let allowed = 0;
  let blocked = 0;
  let latestAt = null;
  for (const r of list) {
    if (!r) continue;
    if (normalizeRule(r.rule) === "allow") allowed++;
    else if (normalizeRule(r.rule) === "block") blocked++;
    if (Number.isFinite(r.updatedAt) && (latestAt == null || r.updatedAt > latestAt)) latestAt = r.updatedAt;
  }
  return { total: allowed + blocked, allowed, blocked, latestAt };
}
