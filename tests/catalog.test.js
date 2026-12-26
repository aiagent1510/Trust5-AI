// Catalog tests: every entry is well-formed, ids unique, URLs sane, and the
// type-to-search behaves like a search box should.

import { test } from "node:test";
import assert from "node:assert/strict";
import { PROVIDER_CATALOG, searchCatalog, catalogEntry, catalogCount } from "../src/common/provider-catalog.js";

test("catalog has at least 100 providers", () => {
  assert.ok(catalogCount() >= 100, `only ${catalogCount()} entries`);
  assert.equal(catalogCount(), PROVIDER_CATALOG.length);
});

test("ids are unique", () => {
  const ids = PROVIDER_CATALOG.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length);
});

test("every entry has the required fields", () => {
  for (const p of PROVIDER_CATALOG) {
    assert.ok(p.id && p.name, JSON.stringify(p));
    assert.ok(p.type === "openai" || p.type === "anthropic", `bad type on ${p.id}`);
    assert.ok(typeof p.baseUrl === "string", `bad baseUrl on ${p.id}`);
    assert.ok(Array.isArray(p.tags), `bad tags on ${p.id}`);
    assert.ok(typeof p.note === "string" && p.note.length > 0, `missing note on ${p.id}`);
  }
});

test("base URLs are http(s) or empty — never ftp/mailto/junk", () => {
  for (const p of PROVIDER_CATALOG) {
    if (!p.baseUrl) continue;
    assert.ok(/^https?:\/\//.test(p.baseUrl), `${p.id}: ${p.baseUrl}`);
  }
});

test("key URLs are http(s) or empty", () => {
  for (const p of PROVIDER_CATALOG) {
    if (!p.keyUrl) continue;
    assert.ok(/^https?:\/\//.test(p.keyUrl), `${p.id}: ${p.keyUrl}`);
  }
});

test("providers the user named by hand are present", () => {
  for (const id of ["zai", "cloudflare", "teamorouter", "requesty", "openrouter"]) {
    assert.ok(catalogEntry(id), `missing ${id}`);
  }
});

test("search matches name, tag and note text", () => {
  const byName = searchCatalog("z.ai");
  assert.ok(byName.some((p) => p.id === "zai"));

  const cheapEu = searchCatalog("cheap eu");
  assert.ok(cheapEu.length >= 2);
  assert.ok(cheapEu.every((p) => p.tags.includes("eu") && p.tags.includes("cheap")));

  const byPhrase = searchCatalog("claude code");
  assert.ok(byPhrase.some((p) => p.id === "teamorouter"));
});

test("search terms are ANDed — extra words narrow, never widen", () => {
  const one = searchCatalog("router").length;
  const two = searchCatalog("router cheap").length;
  assert.ok(two <= one, `${two} > ${one}`);
});

test("empty query returns everything", () => {
  assert.equal(searchCatalog("").length, PROVIDER_CATALOG.length);
  assert.equal(searchCatalog("   ").length, PROVIDER_CATALOG.length);
});
