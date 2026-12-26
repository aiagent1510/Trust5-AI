// Activity log: a durable, bounded record of what the agent proposed, what
// the user approved or declined, what ran, and what failed or was blocked.
// Inspired by OpenWorker's "audit trail that answers who did this, and why?"
// (public README, MIT licence); this is an original, browser-only design.
// Pure module so every formatting and filtering rule is unit-tested.

export const ACTIVITY_MAX = 200;
export const ACTIVITY_TITLE_MAX = 120;
export const ACTIVITY_DETAIL_MAX = 300;

export const ACTIVITY_KINDS = ["proposal", "decision", "action", "failure", "blocked", "skipped"];
export const ACTIVITY_PROVENANCE = ["user", "auto", "plan", "denied", "blocked", "none"];
export const ACTIVITY_SOURCES = ["chat", "scheduled", "external", "system"];

const KIND_LABELS = {
  proposal: "Proposal",
  decision: "Decision",
  action: "Action",
  failure: "Failure",
  blocked: "Blocked",
  skipped: "Skipped",
};

const PROVENANCE_LABELS = {
  user: "Approved by you",
  auto: "Automatic",
  plan: "Plan approved",
  denied: "Declined",
  blocked: "Blocked",
  none: "—",
};

function oneLine(value, max) {
  const s = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, max - 1).trimEnd() + "…" : s;
}

export function kindLabel(kind) {
  return KIND_LABELS[kind] || "Activity";
}

export function provenanceLabel(provenance) {
  return PROVENANCE_LABELS[provenance] || "—";
}

// A bare hostname for display: never a full URL with a query, which could
// carry a token or a search term. Accepts an origin, a URL, or a hostname.
export function siteLabel(value) {
  const raw = String(value == null ? "" : value).trim();
  if (!raw) return "";
  try {
    return new URL(raw.includes("://") ? raw : "https://" + raw).hostname.slice(0, 120);
  } catch {
    return raw.replace(/^https?:\/\//i, "").split(/[/?#]/)[0].slice(0, 120);
  }
}

export function normalizeActivityKind(value) {
  return ACTIVITY_KINDS.includes(value) ? value : "action";
}

export function normalizeProvenance(value) {
  return ACTIVITY_PROVENANCE.includes(value) ? value : "none";
}

export function normalizeSource(value) {
  return ACTIVITY_SOURCES.includes(value) ? value : "system";
}

// Tolerant of stored junk: an entry needs a time and a title, everything else
// falls back to a safe default. Never keeps unknown fields.
export function normalizeActivityEntry(raw) {
  if (!raw || typeof raw !== "object") return null;
  const ts = Number(raw.ts);
  const title = oneLine(raw.title, ACTIVITY_TITLE_MAX);
  if (!Number.isFinite(ts) || ts <= 0 || !title) return null;
  const kind = normalizeActivityKind(raw.kind);
  const provenance = normalizeProvenance(raw.provenance);
  return {
    id: typeof raw.id === "string" && raw.id ? raw.id.slice(0, 80) : `${ts}:${kind}:${title.slice(0, 40)}`,
    ts,
    kind,
    title,
    detail: oneLine(raw.detail, ACTIVITY_DETAIL_MAX),
    site: oneLine(raw.site, 120),
    tool: oneLine(raw.tool, 60),
    provenance,
    ok: raw.ok === true ? true : raw.ok === false ? false : null,
    source: normalizeSource(raw.source),
  };
}

export function readActivityLog(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const entry = normalizeActivityEntry(item);
    if (!entry || seen.has(entry.id)) continue;
    seen.add(entry.id);
    out.push(entry);
  }
  out.sort((a, b) => b.ts - a.ts);
  return out.slice(0, ACTIVITY_MAX);
}

export function appendActivityLog(log, entry, { max = ACTIVITY_MAX } = {}) {
  const current = readActivityLog(log);
  const clean = normalizeActivityEntry(entry);
  if (!clean) return current;
  const next = [clean, ...current.filter((e) => e.id !== clean.id)];
  next.sort((a, b) => b.ts - a.ts);
  return next.slice(0, Math.max(1, max));
}

export function mergeActivityLogs(a, b) {
  const seen = new Set();
  const out = [];
  for (const item of [...readActivityLog(a), ...readActivityLog(b)]) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  out.sort((x, y) => y.ts - x.ts);
  return out.slice(0, ACTIVITY_MAX);
}

export function filterActivity(log, { kind = "all", query = "" } = {}) {
  const q = String(query || "").replace(/\s+/g, " ").trim().toLowerCase();
  return readActivityLog(log).filter((e) => {
    if (kind && kind !== "all" && e.kind !== kind) return false;
    if (!q) return true;
    const hay = `${e.title} ${e.detail} ${e.site} ${e.tool} ${kindLabel(e.kind)} ${provenanceLabel(e.provenance)} ${e.source}`.toLowerCase();
    return q.split(" ").every((word) => hay.includes(word));
  });
}

// ---------------------------------------------------------------------------
// Builders. They take the same small card/event shapes the worker already
// uses, and never copy tool arguments (which can hold typed secrets).
// ---------------------------------------------------------------------------

function where(tool, site) {
  return `${tool}${site ? ` on ${site}` : ""}`;
}

function detailLine(...parts) {
  const text = parts.map((p) => oneLine(p, 160)).filter(Boolean).join(" · ");
  return text.slice(0, ACTIVITY_DETAIL_MAX);
}

export function activityFromPermissionRequest(card, { source = "chat" } = {}) {
  const tool = oneLine(card && (card.toolName || card.tool), 60) || "action";
  const site = siteLabel(card && (card.origin || card.site || ""));
  return {
    kind: "proposal",
    title: `Permission asked: ${where(tool, site)}`,
    detail: detailLine(card && card.label, card && card.why, card && card.sensitive ? "High-consequence action" : ""),
    site,
    tool,
    provenance: "none",
    ok: null,
    source,
  };
}

export function activityFromPermissionDecision(card, choice, { source = "chat" } = {}) {
  const tool = oneLine(card && (card.toolName || card.tool), 60) || "action";
  const site = siteLabel(card && (card.origin || card.site || ""));
  const why = detailLine(card && card.label, card && card.why, card && card.sensitive ? "High-consequence action" : "");
  if (choice === "once" || choice === "always") {
    return {
      kind: "decision",
      title: choice === "always" ? `Approved for this site: ${where(tool, site)}` : `Approved once: ${where(tool, site)}`,
      detail: choice === "always" ? detailLine("Standing rule for this site", why) : why,
      site,
      tool,
      provenance: "user",
      ok: true,
      source,
    };
  }
  if (choice === "timeout") {
    return {
      kind: "decision",
      title: `No answer: ${where(tool, site)}`,
      detail: detailLine("The approval card timed out; nothing ran.", why),
      site,
      tool,
      provenance: "denied",
      ok: false,
      source,
    };
  }
  return {
    kind: "decision",
    title: `Declined: ${where(tool, site)}`,
    detail: detailLine(why),
    site,
    tool,
    provenance: "denied",
    ok: false,
    source,
  };
}

// A tool finished. `provenance` comes from the agent loop ("user", "plan",
// "auto"); a refusal or block is read from the summary it already emits.
export function activityFromToolEnd(event, { source = "chat" } = {}) {
  const tool = oneLine(event && event.name, 60) || "tool";
  const summary = oneLine(event && event.summary, ACTIVITY_DETAIL_MAX);
  const ok = !!(event && event.ok);
  if (!ok) {
    if (/^Declined by user/i.test(summary)) {
      return { kind: "decision", title: `Not done: ${tool}`, detail: summary, tool, provenance: "denied", ok: false, source };
    }
    if (/^blocked/i.test(summary)) {
      return { kind: "blocked", title: `Blocked: ${tool}`, detail: summary, tool, provenance: "blocked", ok: false, source };
    }
    if (/^skipped/i.test(summary)) {
      return { kind: "skipped", title: `Skipped: ${tool}`, detail: summary, tool, provenance: "auto", ok: false, source };
    }
    return {
      kind: "failure",
      title: `Failed: ${tool}`,
      detail: summary,
      tool,
      provenance: normalizeProvenance(event && event.provenance),
      ok: false,
      source,
    };
  }
  return {
    kind: "action",
    title: `Ran: ${tool}`,
    detail: summary,
    tool,
    provenance: normalizeProvenance(event && event.provenance),
    ok: true,
    source,
  };
}

export function activityFromPlanProposal(plan, { source = "chat" } = {}) {
  const p = plan || {};
  const steps = Array.isArray(p.steps) ? p.steps.length : 0;
  const domains = Array.isArray(p.domains) ? p.domains.join(", ") : "";
  return {
    kind: "proposal",
    title: "Plan proposed",
    detail: detailLine(p.summary, steps ? `${steps} step${steps === 1 ? "" : "s"}` : "", domains ? `Sites: ${domains}` : ""),
    site: oneLine(domains, 120),
    tool: "plan",
    provenance: "none",
    ok: null,
    source,
  };
}

export function activityFromPlanDecision(plan, approved, { source = "chat" } = {}) {
  const p = plan || {};
  const steps = Array.isArray(p.steps) ? p.steps.length : 0;
  const domains = Array.isArray(p.domains) ? p.domains.join(", ") : "";
  return {
    kind: "decision",
    title: approved ? "Plan approved" : "Plan declined",
    detail: detailLine(p.summary, steps ? `${steps} step${steps === 1 ? "" : "s"}` : "", domains ? `Sites: ${domains}` : ""),
    site: oneLine(domains, 120),
    tool: "plan",
    provenance: approved ? "plan" : "denied",
    ok: !!approved,
    source,
  };
}

export function activityFromContinue(steps, approved, { source = "chat" } = {}) {
  const count = Math.max(0, Math.round(Number(steps) || 0));
  return {
    kind: "decision",
    title: approved ? "Continued after the step limit" : "Stopped at the step limit",
    detail: `After ${count} step${count === 1 ? "" : "s"}.`,
    site: "",
    tool: "step limit",
    provenance: approved ? "user" : "denied",
    ok: !!approved,
    source,
  };
}
