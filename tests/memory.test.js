// Tests for the pure long-term-memory logic (common/memory.js).
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  _resetIdsForTest,
  saveMemory,
  searchMemories,
  bumpHits,
  forgetMemory,
  formatMemoriesForPrompt,
  MEMORY_MAX,
  normalizeEntry,
  updateMemory,
  mergeMemories,
  parseMemoryImport,
  exportMemories,
} from "../src/common/memory.js";

function fresh() {
  _resetIdsForTest();
  let entries = [];
  return {
    get: () => entries,
    save: (text, tags) => {
      const out = saveMemory(entries, { text, tags });
      if (out.entries) entries = out.entries;
      return out;
    },
  };
}

test("saveMemory normalizes and stores an entry", () => {
  const m = fresh();
  const out = m.save("  Lives in Leeds  and prefers trains. ", "Location, Travel");
  assert.equal(out.saved.text, "Lives in Leeds and prefers trains.");
  assert.deepEqual(out.saved.tags, ["location", "travel"]);
  assert.ok(out.saved.id.startsWith("m"));
  assert.equal(out.saved.hits, 0);
});

test("saveMemory rejects empty text", () => {
  const m = fresh();
  assert.match(m.save("   ").error, /empty/i);
});

test("saveMemory rejects exact duplicates case-insensitively", () => {
  const m = fresh();
  m.save("Lives in Leeds.");
  const dup = m.save("lives in leeds.");
  assert.match(dup.error, /already remembered/i);
  assert.equal(m.get().length, 1);
});

test("searchMemories matches by word overlap and returns the entry", () => {
  const m = fresh();
  m.save("Lives in Leeds and prefers train travel", "location");
  m.save("Works as a primary school teacher");
  const found = searchMemories(m.get(), "which city does the user live in");
  assert.equal(found.length, 1);
  assert.match(found[0].text, /Leeds/);
});

test("searchMemories with no shared words finds nothing", () => {
  const m = fresh();
  m.save("Lives in Leeds.");
  assert.deepEqual(searchMemories(m.get(), "keyboard layout"), []);
});

test("bumpHits marks found entries so later searches rank them", () => {
  const m = fresh();
  m.save("Prefers trains over planes");
  m.save("Prefers trains actually over flying");
  const first = searchMemories(m.get(), "prefers trains");
  const bumped = bumpHits(m.get(), first);
  // The hit-boosted entry outranks the other on the same overlap.
  const again = searchMemories(bumped, "prefers trains");
  assert.equal(again[0].id, first[0].id);
});

test("forgetMemory removes by id", () => {
  const m = fresh();
  const { saved } = m.save("Lives in Leeds.");
  const out = forgetMemory(m.get(), { id: saved.id });
  assert.equal(out.forgot, 1);
  assert.equal(out.entries.length, 0);
});

test("forgetMemory drops every match on a query", () => {
  const m = fresh();
  m.save("Lives in Leeds");
  m.save("Home city is Leeds, works in Bradford");
  m.save("Prefers train travel");
  const out = forgetMemory(m.get(), { query: "leeds home city" });
  assert.equal(out.forgot, 2);
  assert.equal(out.entries.length, 1);
});

test("forgetMemory refuses a blind wipe", () => {
  const m = fresh();
  m.save("Lives in Leeds.");
  const out = forgetMemory(m.get(), {});
  assert.ok(out.error);
  assert.equal(out.entries.length, 1);
});

test("formatMemoriesForPrompt renders the block and is empty when no memories", () => {
  const m = fresh();
  assert.equal(formatMemoriesForPrompt([]), "");
  const { saved } = m.save("Lives in Leeds", "location");
  const block = formatMemoriesForPrompt(m.get());
  assert.match(block, /What you remember about the user/);
  assert.match(block, new RegExp("- Lives in Leeds \\(location\\)"));
  assert.ok(saved);
});

test("the store caps at MEMORY_MAX, evicting oldest and least-used", () => {
  const m = fresh();
  for (let i = 0; i < MEMORY_MAX + 25; i++) m.save("fact number " + i);
  const entries = m.get();
  assert.equal(entries.length, MEMORY_MAX);
  assert.ok(entries.some((e) => /fact number 25$/.test(e.text))); // newest kept
  assert.ok(!entries.some((e) => /fact number 0$/.test(e.text))); // oldest evicted
  assert.ok(!entries.some((e) => /fact number 24$/.test(e.text))); // 25th-oldest evicted too
});

test("normalizeEntry caps text and tags", () => {
  const e = normalizeEntry({
    text: "x".repeat(600),
    tags: "a,b,c,d,e,f,g,h,i,j",
  });
  assert.equal(e.text.length, 400);
  assert.equal(e.tags.length, 8);
});

// IDF-weighted recall: a rare word must outrank several common words.
test("searchMemories ranks a rare-word match above common-word matches", () => {
  const m = fresh();
  // Both entries share the common word "project"; only one mentions "cyclotron".
  m.save("The user's side project is a cyclotron simulator.", "physics");
  m.save("The project deadline is Friday.", "work");
  const found = searchMemories(m.get(), "cyclotron project");
  assert.equal(found.length, 2);
  // The rare word (cyclotron, df=1) outweighs the shared common one (project, df=2).
  assert.match(found[0].text, /cyclotron/);
});

test("searchMemories keeps single-entry overlap working (no regression)", () => {
  const m = fresh();
  m.save("Lives in Leeds and prefers trains over planes.", "location, travel");
  const found = searchMemories(m.get(), "which city does the user live in");
  assert.equal(found.length, 1);
  assert.match(found[0].text, /Leeds/);
});

test("searchMemories with empty corpus returns nothing", () => {
  assert.deepEqual(searchMemories([], "anything"), []);
});

test("searchMemories downweights a word present in every entry", () => {
  const m = fresh();
  m.save("The user reviews code on Mondays.", "work");
  m.save("The user writes code in Python.", "work");
  // "code" appears in both entries (df=2), "python" only in one: python must win.
  const found = searchMemories(m.get(), "code python");
  assert.equal(found.length, 2);
  assert.match(found[0].text, /Python/);
});

test("updateMemory edits text and tags but keeps id, created and hits", () => {
  const m = fresh();
  const { saved } = m.save("Lives in Leeds", "location");
  const before = { ...m.get()[0], hits: 3 };
  const out = updateMemory([before], saved.id, { text: "  Lives in York  ", tags: "Location, Home" });
  assert.equal(out.saved.id, saved.id);
  assert.equal(out.saved.created, before.created);
  assert.equal(out.saved.hits, 3);
  assert.equal(out.saved.text, "Lives in York");
  assert.deepEqual(out.saved.tags, ["location", "home"]);
});

test("updateMemory rejects empty text, duplicates and unknown ids", () => {
  const m = fresh();
  const a = m.save("Lives in Leeds").saved;
  const b = m.save("Prefers trains").saved;
  assert.match(updateMemory(m.get(), a.id, { text: "  " }).error, /empty/i);
  assert.match(updateMemory(m.get(), a.id, { text: "prefers trains" }).error, /already/i);
  assert.match(updateMemory(m.get(), "missing", { text: "New fact" }).error, /not found/i);
  // Saving the same entry with its own text is allowed.
  assert.equal(updateMemory(m.get(), b.id, { text: "Prefers trains" }).saved.id, b.id);
});

test("mergeMemories adds only new facts and ignores invalid rows", () => {
  const existing = [{ id: "e1", text: "Lives in Leeds", tags: ["home"], created: 1, hits: 0 }];
  const merged = mergeMemories(existing, [
    { id: "e2", text: "lives in leeds" },
    { id: "e3", text: "Prefers trains", tags: "travel" },
    { text: "   " },
    null,
  ]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].id, "e1");
  assert.equal(merged[1].text, "Prefers trains");
  assert.deepEqual(merged[1].tags, ["travel"]);
});

test("mergeMemories keeps the store cap", () => {
  const existing = [];
  const incoming = [];
  for (let i = 0; i < MEMORY_MAX + 10; i++) incoming.push({ text: "fact " + i, created: i });
  const merged = mergeMemories(existing, incoming);
  assert.equal(merged.length, MEMORY_MAX);
});

test("parseMemoryImport accepts an export envelope, a plain array and rejects junk", () => {
  const m = fresh();
  m.save("Lives in Leeds");
  const file = exportMemories(m.get());
  assert.equal(parseMemoryImport(JSON.stringify(file)).length, 1);
  assert.equal(parseMemoryImport(JSON.stringify([{ text: "One fact" }])).length, 1);
  assert.equal(parseMemoryImport("{not json").length, 0);
  assert.equal(parseMemoryImport({ tool: "other", memories: [{ text: "x" }] }).length, 0);
  assert.equal(parseMemoryImport({ memories: [{ text: "" }, { text: "Valid" }] }).length, 1);
});
