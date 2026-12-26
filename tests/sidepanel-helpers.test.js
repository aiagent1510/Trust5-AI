// Tests for the side panel's pure helpers (sidepanel-helpers.js).
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  highlightParts,
  highlightedHtml,
  workflowPreview,
  childTaskRow,
  childTaskView,
  childTasksSummary,
  summaryComposerText,
} from "../src/sidepanel/sidepanel-helpers.js";

test("highlightParts: splits around query words, case-insensitive, joins back", () => {
  const parts = highlightParts("Book a Flight to Paris", "flight paris");
  assert.deepEqual(parts, [
    { text: "Book a ", match: false },
    { text: "Flight", match: true },
    { text: " to ", match: false },
    { text: "Paris", match: true },
  ]);
  assert.equal(parts.map((p) => p.text).join(""), "Book a Flight to Paris");
  assert.deepEqual(highlightParts("hello", ""), [{ text: "hello", match: false }]);
  assert.deepEqual(highlightParts("", "x"), []);
  assert.deepEqual(highlightParts("no match", "zzz"), [{ text: "no match", match: false }]);
});

test("highlightParts: overlapping and repeated matches merge and stay lossless", () => {
  const text = "pass password PASS";
  const parts = highlightParts(text, "pass password");
  assert.equal(parts.map((p) => p.text).join(""), text);
  assert.deepEqual(parts.filter((p) => p.match).map((p) => p.text), ["pass", "password", "PASS"]);
  const repeated = highlightParts("aXbXc", "x");
  assert.deepEqual(repeated.filter((p) => p.match).map((p) => p.text), ["X", "X"]);
});

test("highlightedHtml: escapes HTML and wraps matches safely", () => {
  const html = highlightedHtml("<img src=x onerror=alert(1)> flight", "flight");
  assert.ok(!html.includes("<img"), "raw tag must not survive");
  assert.ok(html.includes("&lt;img"));
  assert.ok(html.includes("<mark>flight</mark>"));
  assert.equal(highlightedHtml("a & b", "zzz"), "a &amp; b");
});

test("workflowPreview: only explicitly safe non-secret non-submit steps are allowed", () => {
  const wf = { name: "Book" };
  const plan = [
    { index: 0, action: "click", actionLabel: "Click", targetLabel: "Book button", safe: true, blocked: false, secretField: false, willSubmit: false },
    { index: 1, action: "type", actionLabel: "Type", targetLabel: "Password", safe: false, blocked: true, secretField: true, reason: "This step targets a password or secret field.", willSubmit: false },
    { index: 2, action: "click", actionLabel: "Click", targetLabel: "Pay", safe: true, blocked: false, secretField: false, willSubmit: true },
    { index: 3, action: "navigate", actionLabel: "Open", targetLabel: "https://a.test", safe: true, blocked: false, secretField: false, willSubmit: false },
  ];
  const view = workflowPreview(wf, plan);
  assert.equal(view.ok, true);
  assert.equal(view.total, 4);
  assert.deepEqual(view.allowed.map((s) => s.index), [0, 3]);
  assert.deepEqual(view.skipped.map((s) => s.index), [1, 2]);
  assert.match(view.skipped[0].reason, /password|secret/i);
  assert.ok(!JSON.stringify(view.allowed).includes("Password"));
});

test("workflowPreview: fails closed on a missing or malformed plan", () => {
  assert.equal(workflowPreview({}, null).ok, false);
  assert.equal(workflowPreview({}, "nope").ok, false);
  assert.equal(workflowPreview({}, [null]).ok, false);
  const empty = workflowPreview({}, []);
  assert.equal(empty.ok, true);
  assert.equal(empty.allowed.length, 0);
  const noFlags = workflowPreview({}, [{ index: 0, action: "click", targetLabel: "Go" }]);
  assert.equal(noFlags.allowed.length, 0, "a step without safe:true is skipped");
  assert.equal(noFlags.skipped.length, 1);
});

test("childTaskRow: interrupted and unknown statuses never read as running", () => {
  const row = childTaskRow({
    id: "c1",
    title: "Check prices",
    status: "interrupted",
    progress: ["Started.", "Read the page."],
    error: "Interrupted: the browser closed before this task finished.",
  });
  assert.equal(row.status, "interrupted");
  assert.equal(row.statusLabel, "Interrupted");
  assert.equal(row.note, "Read the page.");
  assert.match(row.detail, /browser closed/);
  assert.equal(row.statusLabel, "Interrupted");

  const weird = childTaskRow({ id: "c2", title: "x", status: "sleeping" });
  assert.equal(weird.statusLabel, "Interrupted");
  const noStatus = childTaskRow({ id: "c3", title: "x" });
  assert.equal(noStatus.statusLabel, "Interrupted");
  assert.equal(childTaskRow(null), null);
});

test("childTaskView and childTasksSummary: counts and safe excerpts", () => {
  const tasks = [
    { id: "a", title: "One", status: "done", result: "All good " + "x".repeat(500) },
    { id: "b", title: "Two", status: "failed", error: "Blocked by site" },
    { id: "c", title: "Three", status: "interrupted", error: "Interrupted: browser closed" },
    { id: "d", title: "Four", status: "running", progress: ["Step 1"] },
    null,
  ];
  const rows = childTaskView(tasks);
  assert.equal(rows.length, 4);
  assert.ok(rows[0].detail.length <= 200);
  assert.equal(rows[1].detail, "Blocked by site");
  const sum = childTasksSummary(tasks);
  assert.equal(sum.total, 4);
  assert.equal(sum.running, 1);
  assert.equal(sum.done, 1);
  assert.equal(sum.failed, 1);
  assert.equal(sum.interrupted, 1);
  assert.equal(sum.needsAttention, 2);
  assert.equal(sum.label, "1 running · 1 done · 1 failed · 1 interrupted");
  assert.equal(childTasksSummary([]), null);
  assert.equal(childTasksSummary("bad"), null);
});

test("summaryComposerText: bounded, prefixed, and keeps existing input", () => {
  assert.equal(summaryComposerText("Chat", ""), "");
  assert.equal(summaryComposerText("Chat", "   "), "");
  const one = summaryComposerText('My "chat"', "User: hi\nAssistant: hello");
  assert.match(one, /Short summary of my earlier chat "My "chat"" \(use it as context/);
  assert.match(one, /User: hi/);
  const withExisting = summaryComposerText("Chat", "summary text", "Now book it");
  assert.ok(withExisting.endsWith("Now book it"));
  assert.ok(withExisting.indexOf("summary text") < withExisting.indexOf("Now book it"));
  const big = summaryComposerText("Chat", "y".repeat(9000));
  assert.ok(big.length < 4300);
  assert.ok(big.includes("…"));
});
