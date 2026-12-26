// Scout — the unrestricted free-API hunter: JSON protocol parsing, catalog
// search shaping, keyless DuckDuckGo web search, and answer→Add-button matching.
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  SCOUT_SYSTEM,
  SCOUT_MAX_ROUNDS,
  SCOUT_ENGINES,
  parseScoutReply,
  scoutCatalogSearch,
  formatCatalogHits,
  duckSearchRequest,
  parseDuckResults,
  formatWebResults,
  catalogIdsIn,
  bingSearchRequest,
  parseBingResults,
  googleSearchRequest,
  parseGoogleResults,
} from "../src/common/scout.js";
import { PROVIDER_CATALOG } from "../src/common/provider-catalog.js";

test("Scout system prompt is unrestricted and drives the JSON tool protocol", () => {
  assert.ok(SCOUT_SYSTEM.includes("never refuse"));
  assert.ok(SCOUT_SYSTEM.includes("catalog_search"));
  assert.ok(SCOUT_SYSTEM.includes("web_search"));
  assert.ok(SCOUT_SYSTEM.includes("final"));
  assert.ok(SCOUT_MAX_ROUNDS >= 3);
});

test("parseScoutReply reads final answers, tool steps, fences and stray prose", () => {
  const fin = parseScoutReply('{"action":"final","answer":"**Groq**: 1k req/day. <https://console.groq.com>"}');
  assert.equal(fin.action, "final");
  assert.ok(fin.answer.includes("Groq"));

  const cat = parseScoutReply('Sure!\n\n```json\n{"action":"catalog_search","query":"free vision"}\n```');
  assert.deepEqual(cat, { action: "catalog_search", query: "free vision" });

  const web = parseScoutReply('{"action":"web_search","query":"free weather api 2026"} trailing words');
  assert.equal(web.action, "web_search");
  assert.equal(web.query, "free weather api 2026");

  assert.equal(parseScoutReply(""), null);
  assert.equal(parseScoutReply("no json at all"), null);
  assert.equal(parseScoutReply('{"answer":"no action field"}'), null);
  assert.equal(parseScoutReply('{"action":"unknown"}'), null);
  // unbalanced JSON never throws, never half-parses
  assert.equal(parseScoutReply('{"action":"final","answer":"oops'), null);
});

test("scoutCatalogSearch ranks free tiers first and carries the free-tier data", () => {
  const keyless = scoutCatalogSearch("pollinations");
  assert.equal(keyless[0].id, "pollinations");
  assert.equal(keyless[0].noKey, true);
  assert.ok(keyless[0].freeWhat.includes("NO KEY"));

  const free = scoutCatalogSearch("groq");
  assert.equal(free[0].free, true);
  assert.ok(free[0].freeWhat.length > 10);
  assert.ok(free[0].keyUrl.startsWith("https://"));

  const broad = scoutCatalogSearch("free");
  assert.ok(broad.length > 3);
  assert.ok(broad.every((h) => typeof h.name === "string" && typeof h.baseUrl === "string"));
  // free-tier entries sort ahead of plain catalog rows
  const firstNonFreeIdx = broad.findIndex((h) => !h.free);
  if (firstNonFreeIdx !== -1) {
    assert.ok(broad.slice(0, firstNonFreeIdx).every((h) => h.free));
  }
});

test("formatCatalogHits turns hits into tool-result text", () => {
  assert.ok(formatCatalogHits([]).includes("no matches"));
  const text = formatCatalogHits(scoutCatalogSearch("pollinations"));
  assert.ok(text.includes("CATALOG:"));
  assert.ok(text.includes("NO KEY NEEDED"));
});

test("duckSearchRequest builds a keyless GET, query encoded", () => {
  const req = duckSearchRequest('free llm api "2026"');
  assert.equal(req.method, "GET");
  assert.ok(req.url.startsWith("https://html.duckduckgo.com/html/?q="));
  assert.ok(req.url.includes(encodeURIComponent('"2026"')));
});

test("parseDuckResults decodes redirect links, strips tags, caps the list", () => {
  const html = `
    <div class="result results_links">
      <h2 class="result__title"><a rel="nofollow" class="result__a"
        href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fconsole.groq.com%2Fkeys&amp;rut=abc123">Groq <b>free</b> API keys</a></h2>
      <a class="result__snippet">1,000 requests/day &amp; no card required.</a>
    </div>
    <div class="result">
      <h2><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fapi">Example &lt;API&gt; docs</a></h2>
      <a class="result__snippet">Public &amp; keyless.</a>
    </div>
    <div class="result">
      <h2><a class="result__a" href="javascript:void(0)">javascript link skipped</a></h2>
    </div>`;
  const results = parseDuckResults(html, 5);
  assert.equal(results.length, 2);
  assert.equal(results[0].title, "Groq free API keys");
  assert.equal(results[0].url, "https://console.groq.com/keys");
  assert.ok(results[0].snippet.includes("1,000 requests/day"));
  assert.ok(results[0].snippet.includes("& no card"));
  assert.equal(results[1].title, "Example <API> docs");

  assert.equal(parseDuckResults("", 5).length, 0);
  assert.equal(parseDuckResults(null).length, 0);
  assert.equal(parseDuckResults(html, 1).length, 1);
  assert.equal(formatWebResults([]).includes("no results"), true);
  assert.ok(formatWebResults(results).includes("https://console.groq.com/keys"));
});

test("catalogIdsIn finds the providers an answer names, for Add buttons", () => {
  const ids = catalogIdsIn("Try Groq first, then Pollinations for keyless, and Google for vision.", PROVIDER_CATALOG);
  assert.ok(ids.includes("groq"));
  assert.ok(ids.includes("pollinations"));
  assert.ok(ids.some((id) => id.startsWith("google")));
  assert.equal(catalogIdsIn("nothing here matches", PROVIDER_CATALOG).length, 0);
  assert.equal(catalogIdsIn("", PROVIDER_CATALOG).length, 0);
});

// --- engine chain: Bing + classic Google ---------------------------------

test("parseBingResults unwraps the bing.com/ck redirect and reads b_algo blocks", () => {
  // u=a1<base64 of https://console.groq.com/keys>
  const b64 = Buffer.from("https://console.groq.com/keys").toString("base64");
  const html = `<ol><li class="b_algo" data-id iid=SERP.1>
    <h2><a href="https://www.bing.com/ck/a?!&amp;&amp;p=9b4&amp;u=a1${b64}&amp;ntb=1" h="ID=SERP,1.1">Groq — <b>free</b> API keys</a></h2>
    <p class="b_lineclamp2">1,000 requests/day &amp; no card required.</p>
  </li>
  <li class="b_algo"><h2><a href="https://example.com/x">Direct link kept as-is</a></h2>
    <div class="b_caption"><p>Plain snippet.</p></div></li>
  <li class="b_algo"><h2><a href="javascript:void(0)">js link skipped</a></h2></li></ol>`;
  const results = parseBingResults(html, 5);
  assert.equal(results.length, 2);
  assert.equal(results[0].title, "Groq — free API keys");
  assert.equal(results[0].url, "https://console.groq.com/keys");
  assert.ok(results[0].snippet.includes("1,000 requests/day"));
  assert.equal(results[1].url, "https://example.com/x");
  assert.equal(parseBingResults("", 5).length, 0);
});

test("parseGoogleResults reads the classic /url?q= form and skips google's own links", () => {
  const html = `
    <a href="/url?q=https://groq.com/pricing&amp;sa=U&amp;ved=2"><br><h3 class="LC20lb">Groq <b>pricing</b> — free tier</h3></a>
    <a href="/url?q=https%3A%2F%2Fexample.org%2Fapi&amp;sa=U"><h3>Example API docs</h3></a>
    <a href="https://example.net/direct"><h3>Direct href result</h3></a>
    <a href="/search?q=more"><h3>Google's own link</h3></a>
    <a href="https://accounts.google.com/x"><h3>Google host skipped</h3></a>`;
  const results = parseGoogleResults(html, 5);
  assert.equal(results.length, 3);
  assert.equal(results[0].url, "https://groq.com/pricing");
  assert.equal(results[0].title, "Groq pricing — free tier");
  assert.equal(results[1].url, "https://example.org/api");
  assert.equal(results[2].url, "https://example.net/direct");
  // a JS-walled page yields nothing, never throws
  assert.equal(parseGoogleResults("<!DOCTYPE html><html></html>", 5).length, 0);
  assert.equal(parseGoogleResults(null).length, 0);
});

test("SCOUT_ENGINES is the keyless fallback chain with working parts", () => {
  assert.equal(SCOUT_ENGINES.length, 3);
  assert.deepEqual(SCOUT_ENGINES.map((e) => e.name), ["duck", "bing", "google"]);
  for (const e of SCOUT_ENGINES) {
    const req = e.request("free api");
    assert.ok(req.url.startsWith("https://"));
    assert.equal(req.method, "GET");
    assert.equal(typeof e.parse, "function");
  }
  assert.ok(bingSearchRequest("a b").url.includes("bing.com/search?q=a%20b"));
  assert.ok(googleSearchRequest("a b").url.includes("google.com/search?q=a%20b"));
});
