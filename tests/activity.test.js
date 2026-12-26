// Tests for the activity log (common/activity.js): bounds, safe redaction of
// URLs/arguments, approval provenance builders, and filtering.
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  ACTIVITY_MAX,
  normalizeActivityEntry,
  readActivityLog,
  appendActivityLog,
  mergeActivityLogs,
  filterActivity,
  siteLabel,
  kindLabel,
  provenanceLabel,
  activityFromPermissionRequest,
  activityFromPermissionDecision,
  activityFromToolEnd,
  activityFromPlanProposal,
  activityFromPlanDecision,
  activityFromContinue,
} from "../src/common/activity.js";

const base = (over = {}) => ({
  id: "a1",
  ts: 1_000_000,
  kind: "action",
  title: "Ran: read_page",
  detail: "read the page",
  site: "example.com",
  tool: "read_page",
  provenance: "auto",
  ok: true,
  source: "chat",
  ...over,
});

test("activity: siteLabel keeps only a hostname, never a query", () => {
  assert.equal(siteLabel("https://example.com/path?token=secret#x"), "example.com");
  assert.equal(siteLabel("example.com/page"), "example.com");
  assert.equal(siteLabel("http://127.0.0.1:8080/a"), "127.0.0.1");
  assert.equal(siteLabel(""), "");
  assert.equal(siteLabel(null), "");
  assert.ok(!siteLabel("https://x.test/?key=abc").includes("abc"));
});

test("activity: normalizeActivityEntry drops junk and unknown fields", () => {
  assert.equal(normalizeActivityEntry(null), null);
  assert.equal(normalizeActivityEntry({ ts: 5 }), null, "title required");
  assert.equal(normalizeActivityEntry({ title: "x" }), null, "time required");
  assert.equal(normalizeActivityEntry({ ts: 0, title: "x" }), null);

  const e = normalizeActivityEntry({
    ts: 42,
    title: "  Ran:\nread_page  " + "x".repeat(300),
    kind: "unknown",
    provenance: "nope",
    source: "mars",
    detail: "a\nb\t" + "d".repeat(500),
    site: "s".repeat(300),
    tool: "t".repeat(100),
    ok: "yes",
    args: { password: "secret" },
  });
  assert.match(e.id, /^42:action:Ran: read_page/);
  assert.equal(e.kind, "action");
  assert.equal(e.provenance, "none");
  assert.equal(e.source, "system");
  assert.equal(e.ok, null, "only real booleans count");
  assert.ok(e.title.length <= 120);
  assert.ok(e.detail.length <= 300);
  assert.ok(e.site.length <= 120);
  assert.ok(e.tool.length <= 60);
  assert.ok(!/\n|\t/.test(e.title + e.detail));
  assert.equal("args" in e, false, "unknown fields are not kept");
  assert.ok(!JSON.stringify(e).includes("secret"));
});

test("activity: readActivityLog dedupes, sorts newest first and caps at 200", () => {
  assert.deepEqual(readActivityLog(null), []);
  assert.deepEqual(readActivityLog({}), []);
  const list = readActivityLog([
    base({ id: "old", ts: 10 }),
    null,
    base({ id: "new", ts: 30 }),
    base({ id: "old", ts: 99 }),
  ]);
  assert.deepEqual(list.map((e) => e.id), ["new", "old"]);
  assert.equal(list.find((e) => e.id === "old").ts, 10);

  let log = [];
  for (let i = 1; i <= ACTIVITY_MAX + 15; i++) log = appendActivityLog(log, base({ id: "e" + i, ts: i }));
  assert.equal(log.length, ACTIVITY_MAX);
  assert.equal(log[0].id, "e" + (ACTIVITY_MAX + 15));
  assert.ok(!log.some((e) => e.id === "e1"));
});

test("activity: appendActivityLog replaces same id and ignores junk", () => {
  const log = [base({ id: "x", ok: false, title: "old" })];
  const next = appendActivityLog(log, base({ id: "x", ok: true, title: "new" }));
  assert.equal(next.length, 1);
  assert.equal(next[0].title, "new");
  assert.equal(appendActivityLog(log, { nonsense: true }).length, 1);
});

test("activity: mergeActivityLogs dedupes across backup import", () => {
  const merged = mergeActivityLogs(
    [base({ id: "a", ts: 10 }), base({ id: "b", ts: 20 })],
    [base({ id: "b", ts: 20, title: "dup" }), base({ id: "c", ts: 30 })],
  );
  assert.deepEqual(merged.map((e) => e.id), ["c", "b", "a"]);
  assert.equal(merged.find((e) => e.id === "b").title, "Ran: read_page", "first copy wins");
  assert.deepEqual(mergeActivityLogs(undefined, "bad"), []);
});

test("activity: filterActivity matches kind and words", () => {
  const log = [
    base({ id: "a", kind: "action", title: "Ran: click_element", detail: "Clicked Buy", ts: 30 }),
    base({ id: "b", kind: "decision", title: "Declined: type_text on bank.test", provenance: "denied", ok: false, ts: 20 }),
    base({ id: "c", kind: "blocked", title: "Blocked: run_javascript", detail: "blocked: not allowed", ts: 10 }),
  ];
  assert.deepEqual(filterActivity(log).map((e) => e.id), ["a", "b", "c"]);
  assert.deepEqual(filterActivity(log, { kind: "decision" }).map((e) => e.id), ["b"]);
  assert.deepEqual(filterActivity(log, { query: "bank" }).map((e) => e.id), ["b"]);
  assert.deepEqual(filterActivity(log, { query: "automatically" }), []);
  assert.deepEqual(filterActivity(log, { kind: "action", query: "clicked" }).map((e) => e.id), ["a"]);
});

test("activity: labels have friendly names", () => {
  assert.equal(kindLabel("proposal"), "Proposal");
  assert.equal(kindLabel("weird"), "Activity");
  assert.equal(provenanceLabel("user"), "Approved by you");
  assert.equal(provenanceLabel("auto"), "Automatic");
  assert.equal(provenanceLabel("plan"), "Plan approved");
  assert.equal(provenanceLabel("denied"), "Declined");
  assert.equal(provenanceLabel("blocked"), "Blocked");
  assert.equal(provenanceLabel("weird"), "—");
});

test("activity: permission builders record the card and the four outcomes", () => {
  const card = {
    origin: "https://shop.example/checkout?sid=1",
    toolName: "click_element",
    label: "Place order",
    why: "High-consequence action",
    sensitive: true,
    args: { ref: "4", text: "4111 1111 1111 1111" },
  };
  const asked = activityFromPermissionRequest(card);
  assert.equal(asked.kind, "proposal");
  assert.equal(asked.site, "shop.example");
  assert.match(asked.title, /Permission asked: click_element on shop\.example/);
  assert.match(asked.detail, /Place order/);
  assert.ok(!JSON.stringify(asked).includes("4111"), "tool args never enter the log");

  const once = activityFromPermissionDecision(card, "once");
  assert.equal(once.provenance, "user");
  assert.equal(once.ok, true);
  assert.match(once.title, /Approved once/);
  const always = activityFromPermissionDecision(card, "always");
  assert.match(always.title, /Approved for this site/);
  assert.match(always.detail, /Standing rule/);
  const declined = activityFromPermissionDecision(card, "decline");
  assert.equal(declined.provenance, "denied");
  assert.equal(declined.ok, false);
  assert.match(declined.title, /Declined/);
  const timeout = activityFromPermissionDecision(card, "timeout");
  assert.equal(timeout.provenance, "denied");
  assert.match(timeout.title, /No answer/);
  assert.match(timeout.detail, /timed out/);
});

test("activity: tool_end builder maps success, failure, decline, block and skip", () => {
  const ok = activityFromToolEnd({ name: "read_page", ok: true, summary: "read 12 elements", provenance: "user" });
  assert.equal(ok.kind, "action");
  assert.equal(ok.provenance, "user");
  assert.equal(ok.ok, true);
  assert.equal(ok.title, "Ran: read_page");

  const plan = activityFromToolEnd({ name: "navigate", ok: true, summary: "went to page", provenance: "plan" });
  assert.equal(plan.provenance, "plan");

  const failed = activityFromToolEnd({ name: "click_element", ok: false, summary: "no such element" });
  assert.equal(failed.kind, "failure");
  assert.equal(failed.ok, false);
  assert.equal(failed.provenance, "none");

  const declined = activityFromToolEnd({ name: "click_element", ok: false, summary: "Declined by user." });
  assert.equal(declined.kind, "decision");
  assert.equal(declined.provenance, "denied");
  assert.equal(declined.ok, false);

  const blocked = activityFromToolEnd({ name: "run_javascript", ok: false, summary: "blocked: tool is off" });
  assert.equal(blocked.kind, "blocked");
  assert.equal(blocked.provenance, "blocked");

  const skipped = activityFromToolEnd({ name: "click_element", ok: false, summary: "skipped: repeated action" });
  assert.equal(skipped.kind, "skipped");
  assert.equal(skipped.provenance, "auto");

  const scheduled = activityFromToolEnd({ name: "read_page", ok: true, summary: "ok" }, { source: "scheduled" });
  assert.equal(scheduled.source, "scheduled");
});

test("activity: plan and continue builders keep the decision and provenance", () => {
  const plan = { summary: "Compare prices", steps: ["Open shop", "Read prices"], domains: ["shop.example", "other.example"] };
  const proposed = activityFromPlanProposal(plan);
  assert.equal(proposed.kind, "proposal");
  assert.equal(proposed.title, "Plan proposed");
  assert.match(proposed.detail, /2 steps/);
  assert.match(proposed.detail, /shop\.example/);

  const approved = activityFromPlanDecision(plan, true);
  assert.equal(approved.kind, "decision");
  assert.equal(approved.provenance, "plan");
  assert.equal(approved.ok, true);
  const declined = activityFromPlanDecision(plan, false);
  assert.equal(declined.provenance, "denied");
  assert.equal(declined.ok, false);
  assert.match(declined.title, /declined/);

  const go = activityFromContinue(40, true);
  assert.equal(go.provenance, "user");
  assert.match(go.detail, /40 steps/);
  const stop = activityFromContinue(40, false);
  assert.equal(stop.provenance, "denied");
  assert.match(stop.title, /Stopped at the step limit/);
});
