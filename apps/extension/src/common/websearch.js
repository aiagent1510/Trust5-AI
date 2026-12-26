// Web search: provider request shapes, result normalization, and the citation
// format the model is asked to follow. Everything here is pure — the options
// page, the background worker, and the tests share one definition.

// Search backends the user can pick in Settings. Both are paid-API-with-free-
// tier services; keys stay in the extension's local storage like provider keys.
export const WEB_SEARCH_PROVIDERS = {
  tavily: {
    label: "Tavily",
    keyUrl: "https://app.tavily.com/home",
    note: "Search built for AI agents. Free tier: 1,000 searches a month.",
  },
  brave: {
    label: "Brave Search",
    keyUrl: "https://api-dashboard.search.brave.com/register",
    note: "Independent index. Free tier: 1 query a second.",
  },
};

export const SEARCH_TIMEOUT_MS = 15_000;

const MAX_RESULTS_CAP = 8;
const DEFAULT_RESULTS = 5;
const TITLE_MAX = 80;
const SNIPPET_MAX = 300;
const QUERY_MAX = 400;

export function clampMaxResults(n) {
  const v = Number.parseInt(n, 10);
  if (!Number.isFinite(v)) return DEFAULT_RESULTS;
  return Math.min(MAX_RESULTS_CAP, Math.max(1, v));
}

export function clampQuery(q) {
  return String(q || "").trim().slice(0, QUERY_MAX);
}

// The request for each provider, as data: { url, method, headers, body }.
// fetch() accepts exactly these fields, so the background wrapper stays thin
// and this stays unit-testable. Unknown provider -> null.
export function buildSearchRequest(provider, apiKey, query, maxResults) {
  const count = clampMaxResults(maxResults);
  const q = clampQuery(query);
  if (provider === "tavily") {
    return {
      url: "https://api.tavily.com/search",
      method: "POST",
      headers: {
        Authorization: "Bearer " + apiKey,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ query: q, max_results: count, include_answer: false }),
    };
  }
  if (provider === "brave") {
    return {
      url: "https://api.search.brave.com/res/v1/web/search?" + new URLSearchParams({ q, count: String(count) }),
      method: "GET",
      headers: {
        "X-Subscription-Token": apiKey,
        Accept: "application/json",
      },
    };
  }
  return null;
}

function clip(s, max) {
  const t = String(s || "").replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
}

// Normalize a provider response into [{ title, url, snippet }], capped and
// truncated, dropping entries without a web URL.
export function parseSearchResults(provider, json) {
  const raw =
    provider === "tavily"
      ? Array.isArray(json?.results)
        ? json.results
        : []
      : provider === "brave"
        ? Array.isArray(json?.web?.results)
          ? json.web.results
          : []
        : [];
  const out = [];
  for (const r of raw) {
    if (out.length >= MAX_RESULTS_CAP) break;
    const url = String(r?.url || "");
    if (!/^https?:\/\//i.test(url)) continue;
    out.push({ title: clip(r?.title, TITLE_MAX), url, snippet: clip(r?.content ?? r?.description, SNIPPET_MAX) });
  }
  return out;
}

// The text the model reads as the tool result: numbered results. The numbering
// is what the model's [n] citations refer to, so it is part of the format.
export function formatResultsForModel(results) {
  return results
    .map((r, i) => `[${i + 1}] ${r.title} — ${r.url}\n${r.snippet}`)
    .join("\n\n");
}

// --- Citations -----------------------------------------------------------
//
// The model is asked (in the tool description) to cite searched facts as [n].
// The agent appends a Sources list to its final reply, and the side panel
// turns that list into links and linkifies the [n] tokens in the text.

export const SOURCES_HEAD = "Sources:";

export function formatSourcesBlock(sources) {
  const lines = sources.map((r, i) => `[${i + 1}] ${r.title} — ${r.url}`);
  return SOURCES_HEAD + "\n" + lines.join("\n");
}

export function appendSourcesBlock(text, sources) {
  if (!Array.isArray(sources) || !sources.length) return String(text || "");
  const t = String(text || "").trimEnd();
  return (t ? t + "\n\n" : "") + formatSourcesBlock(sources);
}

const SOURCE_LINE = /^\[(\d{1,3})\]\s+(.+?)\s+—\s+(https?:\/\/\S+)$/;

// Split a final reply into { body, sources } when it ends with a Sources
// block. A block is the "Sources:" line plus only numbered source lines.
export function parseSourcesBlock(text) {
  const t = String(text || "");
  const idx = t.lastIndexOf("\n" + SOURCES_HEAD);
  if (idx === -1) return { body: t, sources: [] };
  const body = t.slice(0, idx).replace(/\n+$/, "");
  const rest = t.slice(idx + 1 + SOURCES_HEAD.length).split("\n").filter((l) => l.trim() !== "");
  const sources = [];
  for (const line of rest) {
    const m = SOURCE_LINE.exec(line.trim());
    if (!m) return { body: t, sources: [] }; // not a clean block: leave it alone
    sources.push({ n: Number(m[1]), title: m[2], url: m[3] });
  }
  return { body, sources };
}

// Turn the [n] tokens in a reply into markdown links to the sources, and the
// Sources block into a compact linked list. Lines inside fenced code blocks
// are left alone (``` toggles the fence state).
export function linkifyCitations(text) {
  const { body, sources } = parseSourcesBlock(text);
  if (!sources.length) return String(text || "");
  const urlFor = new Map(sources.map((s) => [s.n, s.url]));
  const cite = (line) =>
    line.replace(/\[(\d{1,3})\]/g, (whole, num) => {
      const n = Number(num);
      const url = urlFor.get(n);
      return url ? `[${n}](${url})` : whole;
    });
  let fence = false;
  const out = body
    .split("\n")
    .map((line) => {
      if (/^\s*```/.test(line)) {
        fence = !fence;
        return line;
      }
      return fence ? line : cite(line);
    })
    .join("\n");
  const list = sources.map((s) => `- [${s.n}] [${s.title}](${s.url})`).join("\n");
  return out + "\n\n**Sources:**\n" + list;
}
