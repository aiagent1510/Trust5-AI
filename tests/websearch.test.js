// Tests for common/websearch.js — request shapes, parsing, formatting, and the
// citation pipeline (sources block append + linkify).

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  WEB_SEARCH_PROVIDERS,
  clampMaxResults,
  clampQuery,
  buildSearchRequest,
  parseSearchResults,
  formatResultsForModel,
  formatSourcesBlock,
  appendSourcesBlock,
  parseSourcesBlock,
  linkifyCitations,
} from "../src/common/websearch.js";

test("providers expose a key url and note", () => {
  for (const [id, meta] of Object.entries(WEB_SEARCH_PROVIDERS)) {
    assert.ok(/^https:\/\//.test(meta.keyUrl), id);
    assert.ok(meta.note.length > 10, id);
    assert.ok(meta.label, id);
  }
});

test("clampMaxResults bounds and defaults", () => {
  assert.equal(clampMaxResults(0), 1);
  assert.equal(clampMaxResults(3), 3);
  assert.equal(clampMaxResults(99), 8);
  assert.equal(clampMaxResults(undefined), 5);
  assert.equal(clampMaxResults("nope"), 5);
  assert.equal(clampMaxResults("4"), 4);
});

test("clampQuery trims and caps", () => {
  assert.equal(clampQuery("  hello  "), "hello");
  assert.equal(clampQuery(null), "");
  assert.equal(clampQuery("x".repeat(500)).length, 400);
});

test("buildSearchRequest builds a Tavily POST", () => {
  const req = buildSearchRequest("tavily", "tvly-abc", "best tvs", 5);
  assert.equal(req.method, "POST");
  assert.equal(req.url, "https://api.tavily.com/search");
  assert.equal(req.headers.Authorization, "Bearer tvly-abc");
  const body = JSON.parse(req.body);
  assert.equal(body.query, "best tvs");
  assert.equal(body.max_results, 5);
  assert.equal(body.include_answer, false);
});

test("buildSearchRequest builds a Brave GET with query params", () => {
  const req = buildSearchRequest("brave", "BSAkey", "hi there", 8);
  assert.equal(req.method, "GET");
  assert.ok(req.url.startsWith("https://api.search.brave.com/res/v1/web/search?"));
  const params = new URL(req.url).searchParams;
  assert.equal(params.get("q"), "hi there");
  assert.equal(params.get("count"), "8");
  assert.equal(req.headers["X-Subscription-Token"], "BSAkey");
});

test("buildSearchRequest returns null for unknown providers", () => {
  assert.equal(buildSearchRequest("google", "k", "q", 5), null);
});

test("parseSearchResults normalizes Tavily responses", () => {
  const json = {
    results: [
      { title: "  Alpha  Site ", url: "https://a.example/x", content: "  First result text.  " },
      { title: "No url", content: "dropped" },
      { title: "Beta", url: "https://b.example", content: "Second." },
    ],
  };
  const out = parseSearchResults("tavily", json);
  assert.deepEqual(out, [
    { title: "Alpha Site", url: "https://a.example/x", snippet: "First result text." },
    { title: "Beta", url: "https://b.example", snippet: "Second." },
  ]);
});

test("parseSearchResults reads brave web results", () => {
  const json = { web: { results: [{ title: "T", url: "https://b.example/y", description: "D" }] } };
  assert.deepEqual(parseSearchResults("brave", json), [
    { title: "T", url: "https://b.example/y", snippet: "D" },
  ]);
  assert.deepEqual(parseSearchResults("brave", {}), []);
});

test("parseSearchResults caps the count", () => {
  const json = { results: Array.from({ length: 12 }, (_, i) => ({ title: "t" + i, url: `https://x.example/${i}`, content: "c" })) };
  assert.equal(parseSearchResults("tavily", json).length, 8);
});

test("formatResultsForModel numbers results", () => {
  const out = formatResultsForModel([
    { title: "A", url: "https://a.example", snippet: "sa" },
    { title: "B", url: "https://b.example", snippet: "sb" },
  ]);
  assert.equal(out, "[1] A — https://a.example\nsa\n\n[2] B — https://b.example\nsb");
});

test("formatSourcesBlock and appendSourcesBlock", () => {
  const sources = [{ title: "A", url: "https://a.example" }];
  assert.equal(formatSourcesBlock(sources), "Sources:\n[1] A — https://a.example");
  assert.equal(appendSourcesBlock("Answer.", sources), "Answer.\n\nSources:\n[1] A — https://a.example");
  // no sources -> text unchanged
  assert.equal(appendSourcesBlock("Answer.", []), "Answer.");
  // empty text -> just the block
  assert.equal(appendSourcesBlock("", sources), "Sources:\n[1] A — https://a.example");
});

test("parseSourcesBlock splits body from a clean block", () => {
  const text = "Some facts [1] here.\n\nSources:\n[1] A — https://a.example\n[2] B — https://b.example";
  const { body, sources } = parseSourcesBlock(text);
  assert.equal(body, "Some facts [1] here.");
  assert.deepEqual(sources, [
    { n: 1, title: "A", url: "https://a.example" },
    { n: 2, title: "B", url: "https://b.example" },
  ]);
});

test("parseSourcesBlock leaves a dirty block alone", () => {
  const text = "Sources:\nnot a numbered list";
  const { body, sources } = parseSourcesBlock(text);
  assert.equal(body, text);
  assert.equal(sources.length, 0);
});

test("linkifyCitations turns [n] into links and builds the list", () => {
  const text = "Trust5 is [1] based in the UK [2].\n\nSources:\n[1] Trust5 — https://trustfive.co.uk\n[2] UK Gov — https://gov.uk";
  const out = linkifyCitations(text);
  assert.ok(out.includes("[1](https://trustfive.co.uk)"));
  assert.ok(out.includes("[2](https://gov.uk)"));
  assert.ok(out.includes("- [1] [Trust5](https://trustfive.co.uk)"));
  assert.ok(out.startsWith("Trust5 is [1](https://trustfive.co.uk) based in the UK [2](https://gov.uk)."));
  assert.ok(out.includes("**Sources:**"));
});

test("linkifyCitations skips fenced code", () => {
  const text = "See:\n\n```js\nconst x = arr[1];\n```\n\nSources:\n[1] Docs — https://docs.example";
  const out = linkifyCitations(text);
  assert.ok(out.includes("arr[1];"));
  assert.ok(!out.includes("arr[1](https://docs.example)"));
  assert.ok(out.includes("- [1] [Docs](https://docs.example)"));
});

test("linkifyCitations leaves text without sources untouched", () => {
  const text = "Array access [1] needs an index.";
  assert.equal(linkifyCitations(text), text);
});

test("linkifyCitations ignores out-of-range citation numbers", () => {
  const text = "Ref [9] too far.\n\nSources:\n[1] A — https://a.example";
  const out = linkifyCitations(text);
  assert.ok(out.includes("[9]"));
  assert.ok(!out.includes("[9](https://"));
});
