// Tests for the MemOS-adapted memory fusion helpers and the fused recall path.
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  RRF_K,
  RECENCY_ALPHA,
  RECENCY_HALF_LIFE_DAYS,
  applyRecencyDecay,
  rrfFuse,
} from "../src/common/memory-fusion.js";
import { _resetIdsForTest, saveMemory, searchMemories } from "../src/common/memory.js";

test("rrfFuse gives a shared candidate a higher score than a single-list hit", () => {
  const fused = rrfFuse([
    [{ id: "a" }, { id: "b" }],
    [{ id: "b" }, { id: "c" }],
  ]);
  assert.equal(RRF_K, 60);
  assert.ok(fused.get("b") > fused.get("a"));
  assert.ok(fused.get("b") > fused.get("c"));
  assert.ok(Math.abs(fused.get("a") - 1 / 61) < 1e-12);
  assert.ok(Math.abs(fused.get("b") - (1 / 62 + 1 / 61)) < 1e-12);
});

test("rrfFuse ignores missing ids and bad lists without throwing", () => {
  const fused = rrfFuse([null, [{ id: "ok" }, {}, { id: "" }]]);
  assert.deepEqual([...fused.keys()], ["ok"]);
  assert.equal(rrfFuse([]).size, 0);
});

test("applyRecencyDecay keeps a floor and ranks newer memories higher", () => {
  const now = Date.UTC(2026, 11, 23);
  const day = 24 * 60 * 60 * 1000;
  const out = applyRecencyDecay(
    [
      { id: "new", score: 1, createdAt: now },
      { id: "old", score: 1, createdAt: now - RECENCY_HALF_LIFE_DAYS * day },
      { id: "ancient", score: 1, createdAt: now - 3650 * day },
    ],
    RECENCY_HALF_LIFE_DAYS,
    now,
  );
  const byId = Object.fromEntries(out.map((r) => [r.id, r.score]));
  assert.equal(RECENCY_HALF_LIFE_DAYS, 14);
  assert.equal(byId.new, 1);
  assert.ok(Math.abs(byId.old - (RECENCY_ALPHA + (1 - RECENCY_ALPHA) * 0.5)) < 1e-12);
  assert.ok(byId.ancient >= RECENCY_ALPHA - 1e-12);
  assert.ok(byId.new > byId.old && byId.old > byId.ancient);
});

test("applyRecencyDecay treats a missing createdAt as now instead of 1970", () => {
  const now = Date.UTC(2026, 11, 23);
  const out = applyRecencyDecay([{ id: "missing", score: 2 }], undefined, now);
  assert.deepEqual(out, [{ id: "missing", score: 2 }]);
});

test("searchMemories fuses exact phrase matches with lexical hits", () => {
  _resetIdsForTest();
  let entries = [];
  // B has a prior-hit boost, so it wins the lexical channel alone.
  entries = saveMemory(entries, { text: "Travel by train is fine", tags: [] }).entries;
  entries[0].hits = 5;
  entries = saveMemory(entries, { text: "Train travel is preferred", tags: [] }).entries;
  const found = searchMemories(entries, "train travel", { now: Date.now() });
  assert.equal(found.length, 2);
  assert.match(found[0].text, /Train travel is preferred/);
});

test("searchMemories still returns a tag-only lexical match", () => {
  _resetIdsForTest();
  let entries = [];
  entries = saveMemory(entries, { text: "Works in Leeds", tags: ["location", "travel"] }).entries;
  const found = searchMemories(entries, "location", { now: Date.now() });
  assert.equal(found.length, 1);
  assert.match(found[0].text, /Works in Leeds/);
});
