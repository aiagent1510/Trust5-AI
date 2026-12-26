// Usage counters + vault health split tests.
import { test } from "node:test";
import assert from "node:assert/strict";

import { dayKey, tickUsage, usageToday, usageTotalToday, pruneUsage } from "../src/common/usage.js";
import { splitByHealth } from "../src/common/keyscan.js";

test("dayKey is local-date based and zero padded", () => {
  const d = dayKey(new Date(2026, 0, 5, 10, 0).getTime()); // Jan 5 local
  assert.equal(d, "2026-01-05");
});

test("tickUsage counts ok/fail per provider and per day", () => {
  let s = {};
  s = tickUsage(s, "a", true, 1000);
  s = tickUsage(s, "a", true, 2000);
  s = tickUsage(s, "a", false, 3000);
  s = tickUsage(s, "b", true, 4000);
  assert.deepEqual(s.a, { day: dayKey(4000), ok: 2, fail: 1 });
  assert.deepEqual(s.b, { day: dayKey(4000), ok: 1, fail: 0 });
});

test("tickUsage resets counters when the day rolls over", () => {
  const today = new Date(2026, 5, 10, 12, 0).getTime();
  const tomorrow = new Date(2026, 5, 11, 0, 30).getTime();
  let s = tickUsage({}, "a", true, today);
  s = tickUsage(s, "a", true, tomorrow);
  assert.deepEqual(s.a, { day: dayKey(tomorrow), ok: 1, fail: 0 });
});

test("usageToday returns zeros for unknown providers or stale days", () => {
  const now = Date.now();
  assert.deepEqual(usageToday({}, "nope", now), { day: dayKey(now), ok: 0, fail: 0 });
  const stale = tickUsage({}, "a", true, now - 26 * 3600 * 1000);
  assert.deepEqual(usageToday(stale, "a", now), { day: dayKey(now), ok: 0, fail: 0 });
  const fresh = tickUsage({}, "a", true, now);
  assert.equal(usageToday(fresh, "a", now).ok, 1);
});

test("pruneUsage drops anything not from today", () => {
  const now = Date.now();
  let s = tickUsage({}, "fresh", true, now);
  s = tickUsage(s, "old", true, now - 26 * 3600 * 1000);
  assert.deepEqual(Object.keys(pruneUsage(s, now)), ["fresh"]);
});

test("splitByHealth buckets vault items by last test result", () => {
  const items = [
    { value: "k1", lastTest: { result: { ok: true, models: [1, 2] } } },
    { value: "k2", lastTest: { result: { ok: false, status: 401 } } },
    { value: "k3" }, // never tested
    { value: "k4", lastTest: { result: { ok: null, error: "no fixed base URL" } } },
  ];
  const { working, rejected, untested } = splitByHealth(items);
  assert.deepEqual(working.map((i) => i.value), ["k1"]);
  assert.deepEqual(rejected.map((i) => i.value), ["k2"]);
  assert.deepEqual(untested.map((i) => i.value), ["k3", "k4"]);
  // null result (couldn't test) must never count as broken — removing it
  // would throw away a possibly-good key.
  assert.ok(!rejected.includes(items[3]));
  assert.deepEqual(splitByHealth(null), { working: [], rejected: [], untested: [] });
});

test("usageTotalToday totals ok+fail, null until called today", () => {
  const now = Date.now();
  assert.equal(usageTotalToday({}, "p", now), null);
  const stale = tickUsage({}, "p", true, now - 26 * 3600 * 1000);
  assert.equal(usageTotalToday(stale, "p", now), null); // yesterday doesn't count
  let s = tickUsage({}, "p", true, now);
  s = tickUsage(s, "p", true, now);
  s = tickUsage(s, "p", false, now);
  assert.deepEqual(usageTotalToday(s, "p", now), { ok: 2, fail: 1, total: 3 });
  // the panel chip's single-call wording branch
  assert.equal(usageTotalToday(tickUsage({}, "p", true, now), "p", now).total, 1);
});
