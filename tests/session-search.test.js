// Tests for chat history search, folding and date groups (common/session-search.js).
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  SEARCH_LIMIT,
  bodyText,
  searchSessions,
  foldSession,
  groupSessionsByDate,
  DATE_GROUPS,
} from "../src/common/session-search.js";

const NOW = 2_000_000_000_000;

const items = [
  { id: "a", title: "Book a train to Paris", updatedAt: NOW - 1000 },
  { id: "b", title: "Weekly invoice", updatedAt: NOW - 500 },
  { id: "c", title: "Paris hotels", updatedAt: NOW - 2000 },
  { id: "d", title: "Fix build", updatedAt: NOW - 3000 },
];
const bodies = {
  a: { id: "a", messages: [{ role: "user", content: "Find a cheap train ticket to Paris next Friday" }, { role: "assistant", content: "The 08:12 train costs 45 euros." }] },
  b: { id: "b", messages: [{ role: "user", content: "Send the invoice to the Paris office" }, { role: "assistant", content: "Invoice sent." }] },
  c: { id: "c", messages: [{ role: "user", content: "Show hotels near the station" }, { role: "assistant", content: "Three hotels are close." }] },
  d: { id: "d", messages: [] },
};

test("session search: bodyText keeps roles and skips junk", () => {
  assert.equal(bodyText(bodies.a), "User: Find a cheap train ticket to Paris next Friday\nAssistant: The 08:12 train costs 45 euros.");
  assert.equal(bodyText([{ role: "user", content: "  hi\n there " }, { role: "tool", content: "x" }, null, { role: "assistant", content: 42 }]), "User: hi there\nx");
  assert.equal(bodyText(null), "");
  assert.equal(bodyText({ messages: "bad" }), "");
});

test("session search: matches title and body, every word required, case-insensitive", () => {
  const res = searchSessions(items, bodies, "paris");
  assert.deepEqual(res.map((r) => r.id).sort(), ["a", "b", "c"]);
  const a = res.find((r) => r.id === "a");
  assert.equal(a.titleMatch, true);
  assert.ok(a.matchCount >= 2, "title and body matches counted");
  assert.match(a.snippet, /Paris|paris/);
  assert.equal(res.find((r) => r.id === "c").titleMatch, true);

  const two = searchSessions(items, bodies, "PARIS train");
  assert.deepEqual(two.map((r) => r.id), ["a"], "both words needed");

  const bodyOnly = searchSessions(items, bodies, "euros");
  assert.deepEqual(bodyOnly.map((r) => r.id), ["a"]);
  assert.equal(bodyOnly[0].titleMatch, false);
  assert.equal(bodyOnly[0].matchCount, 1);
  assert.match(bodyOnly[0].snippet, /euros/);

  assert.deepEqual(searchSessions(items, bodies, "nothinglikethis"), []);
  assert.deepEqual(searchSessions(items, bodies, "   ").map((r) => r.id), ["b", "a", "c", "d"], "empty query -> newest first");
});

test("session search: relevance order, newest tiebreak, limit and junk tolerance", () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ id: "m" + i, title: "chat " + i, updatedAt: NOW - i }));
  assert.equal(searchSessions(many, {}, "").length, SEARCH_LIMIT);
  assert.equal(searchSessions(many, {}, "", { limit: 5 }).length, 5);
  assert.equal(searchSessions(many, {}, "", { limit: 0 }).length, 1, "limit clamped to 1");
  assert.equal(searchSessions(many, {}, "", { limit: 1000 }).length, 30, "limit clamped to 100");

  const tie = [
    { id: "old", title: "alpha", updatedAt: 10 },
    { id: "new", title: "alpha", updatedAt: 20 },
    { id: "body", title: "other", updatedAt: 30 },
  ];
  const tieBodies = { body: { messages: [{ role: "user", content: "alpha alpha alpha" }] } };
  const res = searchSessions(tie, tieBodies, "alpha");
  assert.deepEqual(res.map((r) => r.id), ["new", "old", "body"], "title matches weigh more than two body matches; then newest");
  assert.equal(res[0].matchCount, 1);
  assert.equal(res[2].matchCount, 3);
  assert.equal(res[2].titleMatch, false);

  assert.deepEqual(searchSessions(null, null, "x"), []);
  assert.deepEqual(
    searchSessions([{ id: "z" }, null, { title: "no id" }, "bad"], {}, "x"),
    [],
  );
  const noBody = searchSessions([{ id: "z", title: "hello", updatedAt: 1 }], "bad", "hello");
  assert.equal(noBody.length, 1);
  assert.equal(noBody[0].snippet, "");
  assert.equal(noBody[0].titleMatch, true);
});

test("session search: snippets are bounded around the match", () => {
  const long = "word ".repeat(100) + "NEEDLE" + " tail".repeat(100);
  const res = searchSessions([{ id: "x", title: "t", updatedAt: 1 }], { x: { messages: [{ role: "user", content: long }] } }, "needle");
  assert.equal(res.length, 1);
  assert.ok(res[0].snippet.includes("NEEDLE"));
  assert.ok(res[0].snippet.length < 160, "snippet is short");
  assert.ok(res[0].snippet.startsWith("…") && res[0].snippet.endsWith("…"));
  assert.ok(!/\s{2,}/.test(res[0].snippet), "whitespace collapsed");
});

test("session folding: bounded summary keeps the latest turns", () => {
  assert.equal(foldSession(null), "");
  assert.equal(foldSession({ messages: [] }), "");
  assert.equal(foldSession([{ role: "tool", content: "x" }, { role: "user", content: "   " }]), "");

  const body = {
    messages: [
      { role: "user", content: "first message" },
      { role: "assistant", content: "first answer" },
      { role: "user", content: "second message" },
      { role: "assistant", content: "second answer" },
    ],
  };
  const full = foldSession(body);
  assert.equal(full, "User: first message\nAssistant: first answer\nUser: second message\nAssistant: second answer");
  const recent = foldSession(body, { maxTurns: 2 });
  assert.equal(recent, "User: second message\nAssistant: second answer");
  const arrayInput = foldSession(body.messages, { maxTurns: 1 });
  assert.equal(arrayInput, "Assistant: second answer");

  const longMsg = "a".repeat(1000);
  const capped = foldSession([{ role: "user", content: longMsg }], { maxMessageChars: 50, maxChars: 50 });
  assert.ok(capped.length <= 50);
  assert.ok(capped.endsWith("…"));
  assert.ok(capped.startsWith("User: a"));

  const many = Array.from({ length: 40 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "turn number " + i + " " + "x".repeat(40) }));
  const folded = foldSession(many, { maxChars: 300, maxTurns: 40 });
  assert.ok(folded.length <= 300, "hard character bound");
  assert.match(folded, /turn number 39/, "newest turn kept");
  assert.ok(!folded.includes("turn number 0 "), "oldest turns dropped");
  assert.ok(folded.startsWith("…\n"), "trimming mark shown");

  const tiny = foldSession(many, { maxChars: 10 });
  assert.ok(tiny.length <= 40, "small maxChars still bounded");
});

test("session date groups: Today, Yesterday, Previous 7 days, Older", () => {
  const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h, 0, 0, 0).getTime();
  const now = at(2026, 12, 20, 15);
  const mk = (id, ts) => ({ id, title: id, updatedAt: ts });
  const list = [
    mk("old1", at(2026, 12, 1)),
    mk("today1", at(2026, 12, 20, 9)),
    mk("yest1", at(2026, 12, 19, 23)),
    mk("week1", at(2026, 12, 15, 8)),
    mk("week2", at(2026, 12, 18, 8)),
    mk("today2", at(2026, 12, 20, 14)),
    mk("future", now + 3600_000),
    mk("badts", null),
  ];
  const groups = groupSessionsByDate(list, now);
  assert.deepEqual(groups.map((g) => g.label), ["Today", "Yesterday", "Previous 7 days", "Older"]);
  assert.deepEqual(groups.map((g) => g.label), [...DATE_GROUPS]);
  assert.deepEqual(groups[0].items.map((i) => i.id), ["future", "today2", "today1"], "newest first; future counts as Today");
  assert.deepEqual(groups[1].items.map((i) => i.id), ["yest1"]);
  assert.deepEqual(groups[2].items.map((i) => i.id), ["week2", "week1"], "6 days ago is inside Previous 7 days");
  assert.deepEqual(groups[3].items.map((i) => i.id), ["old1", "badts"]);

  const onlyToday = groupSessionsByDate([mk("t", now)], now);
  assert.deepEqual(onlyToday.map((g) => g.label), ["Today"], "empty groups left out");
  assert.deepEqual(groupSessionsByDate(null, now), []);
  assert.deepEqual(groupSessionsByDate([null, "bad"], now), []);
});
