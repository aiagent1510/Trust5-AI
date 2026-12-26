// Chat history helpers: search saved chats, fold an older chat into a short
// summary for context reuse, and group chats by date. Pure module over the
// shapes from background/sessions.js (index item {id,title,updatedAt,...},
// body {id, messages:[{role, content}]}); no chrome.* APIs, unit-tested.

export const SEARCH_LIMIT = 20;
export const SNIPPET_RADIUS = 56;
export const FOLD_MAX_CHARS = 1200;

function cleanText(value) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

function cut(value, max) {
  if (value.length <= max) return value;
  return max <= 1 ? "…" : value.slice(0, max - 1).trimEnd() + "…";
}

function messagesOf(body) {
  if (Array.isArray(body)) return body;
  if (body && typeof body === "object" && Array.isArray(body.messages)) return body.messages;
  return [];
}

/** Readable text of a saved chat body (roles kept as "User:" / "Assistant:"). */
export function bodyText(body) {
  const parts = [];
  for (const m of messagesOf(body)) {
    if (!m || typeof m !== "object") continue;
    const text = cleanText(m.content);
    if (!text) continue;
    const role = m.role === "assistant" ? "Assistant: " : m.role === "user" ? "User: " : "";
    parts.push(role + text);
  }
  return parts.join("\n");
}

function termsOf(query) {
  return [...new Set(String(query || "").toLowerCase().split(/\s+/).filter(Boolean))];
}

function countOccurrences(haystack, needle) {
  if (!needle) return 0;
  let n = 0;
  let pos = 0;
  while ((pos = haystack.indexOf(needle, pos)) !== -1) {
    n++;
    pos += needle.length;
  }
  return n;
}

function snippetFor(text, terms) {
  const flat = cleanText(text);
  if (!flat || !terms.length) return "";
  const lower = flat.toLowerCase();
  let idx = -1;
  let len = 0;
  for (const t of terms) {
    const i = lower.indexOf(t);
    if (i !== -1 && (idx === -1 || i < idx)) {
      idx = i;
      len = t.length;
    }
  }
  if (idx === -1) return cut(flat, SNIPPET_RADIUS * 2);
  const start = Math.max(0, idx - SNIPPET_RADIUS);
  const end = Math.min(flat.length, idx + len + SNIPPET_RADIUS);
  return (start > 0 ? "…" : "") + flat.slice(start, end).trim() + (end < flat.length ? "…" : "");
}

/**
 * Search saved chats by title and body, case-insensitively. Every word in the
 * query must appear somewhere in the chat. Returns matching index items with
 * { snippet, matchCount, titleMatch }, best match first then newest.
 * Empty query lists chats newest first with no snippet.
 */
export function searchSessions(items, bodiesById, query, { limit = SEARCH_LIMIT } = {}) {
  const cap = Number.isFinite(limit) ? Math.max(1, Math.min(100, Math.floor(limit))) : SEARCH_LIMIT;
  const list = Array.isArray(items) ? items.filter((i) => i && typeof i === "object" && typeof i.id === "string" && i.id) : [];
  const bodies = bodiesById && typeof bodiesById === "object" ? bodiesById : {};
  const terms = termsOf(query);
  const updated = (i) => (Number.isFinite(i.updatedAt) ? i.updatedAt : 0);

  if (!terms.length) {
    return list
      .slice()
      .sort((a, b) => updated(b) - updated(a))
      .slice(0, cap)
      .map((i) => ({ ...i, snippet: "", matchCount: 0, titleMatch: false }));
  }

  const hits = [];
  for (const item of list) {
    const title = typeof item.title === "string" ? item.title : "";
    const text = bodyText(bodies[item.id]);
    const titleLower = title.toLowerCase();
    const bodyLower = text.toLowerCase();
    const combined = titleLower + "\n" + bodyLower;
    if (!terms.every((t) => combined.includes(t))) continue;
    let titleHits = 0;
    let bodyHits = 0;
    for (const t of terms) {
      titleHits += countOccurrences(titleLower, t);
      bodyHits += countOccurrences(bodyLower, t);
    }
    const matchCount = titleHits + bodyHits;
    const relevance = titleHits * 5 + bodyHits;
    hits.push({
      item: { ...item, snippet: snippetFor(text, terms), matchCount, titleMatch: titleHits > 0 },
      relevance,
    });
  }
  hits.sort((a, b) => b.relevance - a.relevance || updated(b.item) - updated(a.item));
  return hits.slice(0, cap).map((h) => h.item);
}

/**
 * Fold a saved chat (body or turn array) into a bounded plain-text summary for
 * context reuse. Keeps the most recent turns; each message is capped, and the
 * whole result is at most maxChars including the trimming mark.
 */
export function foldSession(body, { maxChars = FOLD_MAX_CHARS, maxTurns = 12, maxMessageChars = 300 } = {}) {
  const cap = Number.isFinite(maxChars) ? Math.max(40, Math.floor(maxChars)) : FOLD_MAX_CHARS;
  const turnCap = Number.isFinite(maxTurns) ? Math.max(1, Math.floor(maxTurns)) : 12;
  const msgCap = Number.isFinite(maxMessageChars) ? Math.max(20, Math.floor(maxMessageChars)) : 300;
  const lines = [];
  for (const m of messagesOf(body)) {
    if (!m || typeof m !== "object") continue;
    if (m.role !== "user" && m.role !== "assistant") continue;
    const text = cleanText(m.content);
    if (!text) continue;
    lines.push(`${m.role === "assistant" ? "Assistant" : "User"}: ${cut(text, msgCap)}`);
  }
  if (!lines.length) return "";
  const selected = lines.slice(-turnCap);
  let out = selected.join("\n");
  if (out.length <= cap) return out;
  // Drop the oldest lines, keeping the most recent exchange.
  let start = 0;
  while (start < selected.length - 1 && selected.slice(start).join("\n").length > cap - 2) start++;
  out = selected.slice(start).join("\n");
  if (out.length > cap) out = cut(out, cap);
  else if (start > 0) out = "…\n" + out;
  return out.length > cap ? cut(out, cap) : out;
}

export const DATE_GROUPS = Object.freeze(["Today", "Yesterday", "Previous 7 days", "Older"]);

function startOfDay(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * Group saved chats by the date they were last used: Today, Yesterday,
 * Previous 7 days, Older. Empty groups are left out; chats in a group stay
 * newest first. now is injectable for tests.
 */
export function groupSessionsByDate(items, now = Date.now()) {
  const list = Array.isArray(items) ? items.filter((i) => i && typeof i === "object") : [];
  const today = startOfDay(now);
  const yesterday = startOfDay(today - 12 * 3600 * 1000);
  const week = startOfDay(today - 6 * 24 * 3600 * 1000);
  const buckets = new Map(DATE_GROUPS.map((label) => [label, []]));
  for (const item of list) {
    const ts = Number.isFinite(item.updatedAt) ? item.updatedAt : 0;
    const label = ts >= today ? "Today" : ts >= yesterday ? "Yesterday" : ts >= week ? "Previous 7 days" : "Older";
    buckets.get(label).push(item);
  }
  const out = [];
  for (const label of DATE_GROUPS) {
    const group = buckets.get(label);
    if (!group.length) continue;
    group.sort((a, b) => (Number.isFinite(b.updatedAt) ? b.updatedAt : 0) - (Number.isFinite(a.updatedAt) ? a.updatedAt : 0));
    out.push({ label, items: group });
  }
  return out;
}
