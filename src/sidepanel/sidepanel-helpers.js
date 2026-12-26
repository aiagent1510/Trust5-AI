// Pure helpers for the side panel: safe search-snippet highlighting, the
// workflow dry-run preview view, child-task rows and the "use summary"
// composer text. No chrome.* APIs, so all of it is unit-tested in Node.

import { escapeHtml } from "../common/escape.js";

const STATUSES = ["running", "done", "failed", "interrupted"];
const STATUS_LABELS = {
  running: "Running",
  done: "Done",
  failed: "Failed",
  interrupted: "Interrupted",
};

function termsOf(query) {
  const raw = String(query == null ? "" : query).toLowerCase().trim();
  if (!raw) return [];
  // Longest first, so "pass word" is not split by "pass".
  return [...new Set(raw.split(/\s+/).filter(Boolean))].sort((a, b) => b.length - a.length);
}

/**
 * Split text into [{ text, match }] parts around case-insensitive query words.
 * The parts joined back together always equal the input text; nothing is
 * dropped or re-ordered. Overlapping matches merge into one part.
 */
export function highlightParts(text, query) {
  const source = String(text == null ? "" : text);
  const terms = termsOf(query);
  if (!source || !terms.length) return source ? [{ text: source, match: false }] : [];
  const lower = source.toLowerCase();
  const spans = [];
  for (const term of terms) {
    let from = 0;
    while (from <= lower.length - term.length) {
      const at = lower.indexOf(term, from);
      if (at === -1) break;
      spans.push([at, at + term.length]);
      from = at + term.length;
    }
  }
  if (!spans.length) return [{ text: source, match: false }];
  spans.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const span of spans) {
    const last = merged[merged.length - 1];
    if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1]);
    else merged.push([span[0], span[1]]);
  }
  const parts = [];
  let pos = 0;
  for (const [start, end] of merged) {
    if (start > pos) parts.push({ text: source.slice(pos, start), match: false });
    parts.push({ text: source.slice(start, end), match: true });
    pos = end;
  }
  if (pos < source.length) parts.push({ text: source.slice(pos), match: false });
  return parts;
}

/** HTML for a snippet with <mark> around query words. All text is escaped. */
export function highlightedHtml(text, query) {
  return highlightParts(text, query)
    .map((p) => (p.match ? `<mark>${escapeHtml(p.text)}</mark>` : escapeHtml(p.text)))
    .join("");
}

function oneLine(value, max) {
  const s = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, max - 1).trimEnd() + "…" : s;
}

/**
 * View of a workflow dry-run plan. `plan` is the list from the background
 * dryRunWorkflow message (or local dryRunPlan). Fails closed: a step is
 * allowed only when the plan explicitly marks it safe and not blocked, not a
 * secret field and not a submit. A missing or malformed plan returns ok:false so
 * the caller does not replay anything.
 */
export function workflowPreview(workflow, plan) {
  if (!Array.isArray(plan)) return { ok: false, error: "The dry run plan is missing.", allowed: [], skipped: [], total: 0 };
  if (plan.some((e) => !e || typeof e !== "object")) {
    return { ok: false, error: "The dry run plan is not valid.", allowed: [], skipped: [], total: 0 };
  }
  const allowed = [];
  const skipped = [];
  plan.forEach((e, pos) => {
    const index = Number.isInteger(e.index) ? e.index : pos;
    const label = oneLine(`${e.actionLabel || e.action || "Step"} — ${e.targetLabel || "target"}`, 200);
    const safe = e.safe === true && e.blocked !== true && e.secretField !== true && e.willSubmit !== true;
    if (safe) {
      allowed.push({ index, action: String(e.action || ""), label, highlight: e.highlight === true });
    } else {
      const reason = e.reason || (e.secretField ? "Password or secret field — you must fill it." : "This step is not allowed to run.");
      skipped.push({ index, action: String(e.action || ""), label, reason: oneLine(reason, 200) });
    }
  });
  return { ok: true, allowed, skipped, total: plan.length };
}

/** One compact row for a child task. Interrupted is never shown as running. */
export function childTaskRow(task) {
  if (!task || typeof task !== "object") return null;
  const rawStatus = String(task.status || "");
  const status = STATUSES.includes(rawStatus) ? rawStatus : "interrupted";
  const title = oneLine(task.title, 120) || "Child task";
  const progress = Array.isArray(task.progress) ? task.progress.filter((p) => typeof p === "string" && p.trim()) : [];
  const note = oneLine(progress[progress.length - 1] || "", 160);
  const detail = oneLine(task.error || task.result || "", 200);
  return { id: String(task.id || ""), title, status, statusLabel: STATUS_LABELS[status], note, detail };
}

export function childTaskView(tasks) {
  return (Array.isArray(tasks) ? tasks : []).map(childTaskRow).filter(Boolean);
}

/** Short header line for the sub-tasks section; null when there are none. */
export function childTasksSummary(tasks) {
  const rows = childTaskView(tasks);
  if (!rows.length) return null;
  const counts = { running: 0, done: 0, failed: 0, interrupted: 0 };
  for (const r of rows) counts[r.status] += 1;
  const parts = [];
  if (counts.running) parts.push(`${counts.running} running`);
  if (counts.done) parts.push(`${counts.done} done`);
  if (counts.failed) parts.push(`${counts.failed} failed`);
  if (counts.interrupted) parts.push(`${counts.interrupted} interrupted`);
  return { total: rows.length, ...counts, needsAttention: counts.failed + counts.interrupted, label: parts.join(" · ") };
}

/**
 * Composer text for "Use summary": a bounded summary of an older chat put in
 * front of whatever the user already typed. Empty summary returns "".
 */
export function summaryComposerText(title, summary, existing = "", { maxChars = 4000 } = {}) {
  const body = String(summary == null ? "" : summary).trim();
  if (!body) return "";
  const name = oneLine(title, 80) || "earlier chat";
  const cap = Math.max(200, Number.isFinite(maxChars) ? Math.floor(maxChars) : 4000);
  const clipped = body.length > cap ? body.slice(0, cap - 1).trimEnd() + "…" : body;
  const head = `Short summary of my earlier chat "${name}" (use it as context, do not replay it):\n${clipped}\n\n`;
  const rest = String(existing == null ? "" : existing);
  return rest.trim() ? head + rest : head;
}
