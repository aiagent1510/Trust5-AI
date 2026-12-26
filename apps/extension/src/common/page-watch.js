// Page watch (pure, unit-tested): turn a watched page's HTML into visible text,
// compare two snapshots, and build the chat note that says what changed.
// The service worker does the fetching and the alarms; every decision that can
// go wrong lives here, where Node tests can reach it.

export const WATCH_INTERVALS = [
  { label: "Every 5 minutes", minutes: 5 },
  { label: "Every 15 minutes", minutes: 15 },
  { label: "Every 30 minutes", minutes: 30 },
  { label: "Every hour", minutes: 60 },
  { label: "Every 6 hours", minutes: 360 },
  { label: "Every day", minutes: 1440 },
];

export const WATCH_MAX_WATCHES = 20;
export const WATCH_MAX_TEXT = 120000;
export const WATCH_NOTE_PREVIEW = 120;

// Accept a bare host like "example.com/page" and assume https. Only http(s)
// pages are watched; the part after "#" never changes what the server sends,
// so it is dropped to keep duplicates from piling up.
export function normalizeWatchUrl(input) {
  const raw = String(input == null ? "" : input).trim();
  if (!raw) return null;
  let candidate = raw;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(candidate)) candidate = "https://" + candidate;
  let u;
  try {
    u = new URL(candidate);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (!u.hostname) return null;
  u.hash = "";
  return u.href;
}

// A short name for a page in notes and the watch list: host plus path.
export function watchLabel(url) {
  try {
    const u = new URL(url);
    const path = u.pathname && u.pathname !== "/" ? u.pathname.replace(/\/+$/, "") : "";
    const label = u.hostname + path;
    return label.length > 60 ? label.slice(0, 59) + "…" : label;
  } catch {
    return String(url || "page");
  }
}

// Whole minutes, from 1 (the shortest Chrome alarm period for older Chrome) up
// to one week.
export function normalizeInterval(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n < 1 || n > 10080) return null;
  return n;
}

export function intervalLabel(minutes) {
  const m = Math.round(Number(minutes));
  const preset = WATCH_INTERVALS.find((p) => p.minutes === m);
  if (preset) return preset.label;
  if (!Number.isFinite(m) || m <= 0) return "On a timer";
  if (m >= 1440 && m % 1440 === 0) return `Every ${m / 1440} days`;
  if (m >= 60 && m % 60 === 0) return `Every ${m / 60} hours`;
  return `Every ${m} minutes`;
}

const NAMED_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  pound: "£",
  euro: "€",
  yen: "¥",
  cent: "¢",
  copy: "©",
  reg: "®",
  trade: "™",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  middot: "·",
  bull: "•",
};

// Decode the common named entities and any numeric one in a single pass, so
// "&amp;lt;" stays text instead of turning into a tag by accident.
export function decodeEntities(text) {
  return String(text == null ? "" : text).replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (match, code) => {
    if (code[0] === "#") {
      const hex = code[1].toLowerCase() === "x";
      const n = parseInt(hex ? code.slice(2) : code.slice(1), hex ? 16 : 10);
      if (!Number.isFinite(n) || n <= 0 || n > 0x10ffff) return match;
      try {
        return String.fromCodePoint(n);
      } catch {
        return match;
      }
    }
    const named = NAMED_ENTITIES[code.toLowerCase()];
    return named !== undefined ? named : match;
  });
}

// Visible words only: drop comments, scripts, styles and the head, turn block
// ends into spaces, strip the remaining tags, decode entities, then flatten
// every run of whitespace to one space. The result is capped so one huge page
// cannot fill up browser storage.
export function extractVisibleText(html) {
  let s = String(html == null ? "" : html);
  s = s.replace(/<!--[\s\S]*?-->/g, " ");
  s = s.replace(/<(script|style|noscript|template|svg|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ");
  s = s.replace(/<\/(?:p|div|li|tr|h[1-6]|section|article|header|footer|ul|ol|table)\s*>|<br\s*\/?>/gi, " ");
  s = s.replace(/<[^>]*>/g, " ");
  s = decodeEntities(s);
  s = s.replace(/\s+/g, " ").trim();
  return s.length > WATCH_MAX_TEXT ? s.slice(0, WATCH_MAX_TEXT) : s;
}

function clipText(text, max) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  // Prefer a word boundary so the preview reads as words, not a chopped word.
  const cut = t.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  const head = (space > max * 0.5 ? cut.slice(0, space) : cut).trimEnd();
  return head + "…";
}

// What changed between two plain-text snapshots, as the first run of changed
// words. Common words at the start and the end are skipped, so an edit in the
// middle of a long page shows just the edit.
export function diffSnippet(before, after, max = WATCH_NOTE_PREVIEW) {
  const a = String(before == null ? "" : before).trim();
  const b = String(after == null ? "" : after).trim();
  if (a === b) return { changed: false, added: "", removed: "" };
  const aw = a ? a.split(" ") : [];
  const bw = b ? b.split(" ") : [];
  const minLen = Math.min(aw.length, bw.length);
  let p = 0;
  while (p < minLen && aw[p] === bw[p]) p++;
  let s = 0;
  while (s < minLen - p && aw[aw.length - 1 - s] === bw[bw.length - 1 - s]) s++;
  const added = bw.slice(p, bw.length - s).join(" ");
  const removed = aw.slice(p, aw.length - s).join(" ");
  return { changed: true, added: clipText(added, max), removed: clipText(removed, max) };
}

export function buildChangeNote(watch, diff) {
  const name = (watch && (watch.label || watchLabel(watch.url))) || "a page";
  if (!diff || !diff.changed) return "";
  const parts = [];
  if (diff.added) parts.push(`added "${diff.added}"`);
  if (diff.removed) parts.push(`removed "${diff.removed}"`);
  return parts.length ? `Page changed: ${name} — ${parts.join(" · ")}` : `Page changed: ${name}`;
}

// One check. `fetchText(url)` returns the page body (HTML or plain text) and
// throws on a network or HTTP error. Returns the next saved state and, when the
// visible words changed, the note for the chat. The first good read only saves
// a baseline: there is nothing to compare it with yet, so it never notes.
export async function runWatchCheck(watch, prev, { fetchText, now = Date.now() } = {}) {
  const old = prev && typeof prev === "object" ? prev : {};
  let body;
  try {
    if (typeof fetchText !== "function") throw new Error("No fetcher.");
    body = await fetchText(watch.url);
  } catch (e) {
    const message = String((e && e.message) || e || "Could not read the page.").slice(0, 200);
    return {
      state: { ...old, lastRunAt: now, lastError: message },
      note: null,
      changed: false,
      first: false,
    };
  }
  const text = extractVisibleText(body);
  const base = { lastText: text, lastRunAt: now, lastError: null };
  if (typeof old.lastText !== "string") {
    return { state: { ...base, lastChangedAt: null }, note: null, changed: false, first: true };
  }
  if (old.lastText === text) {
    return { state: { ...old, ...base }, note: null, changed: false, first: false };
  }
  const diff = diffSnippet(old.lastText, text);
  return {
    state: { ...base, lastChangedAt: now },
    note: buildChangeNote(watch, diff),
    changed: true,
    first: false,
  };
}
