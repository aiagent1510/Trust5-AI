// The impure half of web search: one fetch per provider request, with a
// timeout and abort handling. Request shapes and parsing are pure and live in
// common/websearch.js; this stays as thin as fetch itself.

import { buildSearchRequest, parseSearchResults, SEARCH_TIMEOUT_MS } from "../common/websearch.js";

export async function runWebSearch(opts, signal) {
  const { provider, apiKey, query, maxResults } = opts;
  const req = buildSearchRequest(provider, apiKey, query, maxResults);
  if (!req) return { ok: false, error: `Unknown search provider "${provider}".` };

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), SEARCH_TIMEOUT_MS);
  const onAbort = () => ac.abort();
  signal?.addEventListener("abort", onAbort);
  try {
    const res = await fetch(req.url, { ...req, signal: ac.signal });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      const hint = res.status === 401 || res.status === 403 || res.status === 422 ? " — check the API key in Settings" : "";
      return { ok: false, error: `Search failed (HTTP ${res.status})${hint}. ${String(detail).slice(0, 200)}` };
    }
    const json = await res.json();
    const results = parseSearchResults(provider, json);
    if (!results.length) return { ok: false, error: "No results found for that query." };
    return { ok: true, results };
  } catch (e) {
    if (signal?.aborted) return { ok: false, error: "Search aborted." };
    const timedOut = e?.name === "AbortError";
    return { ok: false, error: timedOut ? "Search timed out after 15 seconds." : "Search failed: " + String(e?.message || e) };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}
