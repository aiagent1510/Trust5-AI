// Tests for the "needs you" approval inbox (common/approvals.js).
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  INBOX_MAX,
  INBOX_TTL_MS,
  normalizeOrigin,
  originLabel,
  safePageUrl,
  normalizeParkedRequest,
  readInbox,
  addInboxRequest,
  removeInboxRequest,
  removeInboxForTask,
  mergeInbox,
  makeParkedRequest,
  matchesParkedGrant,
  parkedTitle,
} from "../src/common/approvals.js";

const NOW = 2_000_000_000_000;
const item = (over = {}) => ({
  id: "p1",
  taskId: "t1",
  taskName: "Weekly order",
  prompt: "Order the usual",
  url: "https://shop.example/cart",
  origin: "https://shop.example",
  toolName: "click_element",
  label: "Place order",
  why: "High-consequence action",
  sensitive: true,
  createdAt: NOW - 1000,
  ...over,
});

test("approvals: origins and page URLs are normalized and query-free where needed", () => {
  assert.equal(normalizeOrigin("https://shop.example/cart?x=1"), "https://shop.example");
  assert.equal(normalizeOrigin("shop.example"), "https://shop.example");
  assert.equal(normalizeOrigin("javascript:alert(1)"), "");
  assert.equal(normalizeOrigin("ftp://shop.example"), "");
  assert.equal(normalizeOrigin("not a url"), "");
  assert.equal(originLabel("https://shop.example:8443/a"), "shop.example:8443");
  assert.equal(originLabel(""), "");
  assert.equal(safePageUrl("https://shop.example/cart#top"), "https://shop.example/cart");
  assert.equal(safePageUrl("javascript:alert(1)"), "");
  assert.equal(safePageUrl("file:///etc/passwd"), "");
});

test("approvals: normalizeParkedRequest drops junk and expired items", () => {
  assert.equal(normalizeParkedRequest(null), null);
  assert.equal(normalizeParkedRequest({ origin: "https://a.test", toolName: "x", createdAt: NOW }), null, "task id required");
  assert.equal(normalizeParkedRequest({ taskId: "t", toolName: "x", createdAt: NOW }), null, "origin required");
  assert.equal(normalizeParkedRequest({ taskId: "t", origin: "https://a.test", createdAt: NOW }), null, "tool required");
  assert.equal(normalizeParkedRequest({ taskId: "t", origin: "https://a.test", toolName: "x" }), null, "time required");
  assert.equal(
    normalizeParkedRequest(item({ createdAt: NOW - INBOX_TTL_MS - 1 }), { now: NOW }),
    null,
    "older than 24h is expired",
  );

  const p = normalizeParkedRequest(
    item({
      id: "",
      prompt: "p".repeat(2000),
      label: "  Place\norder " + "l".repeat(200),
      why: "w\n" + "y".repeat(200),
      sensitive: "yes",
      createdAt: NOW,
    }),
    { now: NOW },
  );
  assert.equal(p.id, `t1:${NOW}`);
  assert.equal(p.prompt.length, 1000);
  assert.ok(p.label.length <= 160);
  assert.ok(!/\n/.test(p.label + p.why));
  assert.equal(p.sensitive, false, "only a real true counts");
});

test("approvals: readInbox dedupes, sorts newest first and tests expiry", () => {
  assert.deepEqual(readInbox(null), []);
  assert.deepEqual(readInbox({}), []);
  const list = readInbox(
    [
      item({ id: "old", createdAt: NOW - 2000 }),
      null,
      item({ id: "new", createdAt: NOW }),
      item({ id: "old", createdAt: NOW + 9999 }),
      item({ id: "expired", createdAt: 1 }),
    ],
    { now: NOW },
  );
  assert.deepEqual(list.map((x) => x.id), ["new", "old"]);
});

test("approvals: one pending question per task and a capped inbox", () => {
  let inbox = [];
  inbox = addInboxRequest(inbox, item({ id: "a", taskId: "t1", createdAt: NOW - 50 }), { now: NOW });
  inbox = addInboxRequest(inbox, item({ id: "b", taskId: "t1", createdAt: NOW }), { now: NOW });
  assert.equal(inbox.length, 1, "newer question replaces the older one for the same task");
  assert.equal(inbox[0].id, "b");

  for (let i = 1; i <= INBOX_MAX + 4; i++) {
    inbox = addInboxRequest(inbox, item({ id: "x" + i, taskId: "task" + i, createdAt: NOW }), { now: NOW });
  }
  assert.ok(inbox.length <= INBOX_MAX);
  assert.equal(addInboxRequest(inbox, { nonsense: true }, { now: NOW }).length, inbox.length);
});

test("approvals: remove, removeForTask and merge stay safe", () => {
  const inbox = [item({ id: "a", taskId: "t1" }), item({ id: "b", taskId: "t2" })];
  assert.deepEqual(removeInboxRequest(inbox, "a", { now: NOW }).map((x) => x.id), ["b"]);
  assert.deepEqual(removeInboxForTask(inbox, "t2", { now: NOW }).map((x) => x.id), ["a"]);
  assert.deepEqual(removeInboxRequest(inbox, "missing", { now: NOW }).length, 2);

  const merged = mergeInbox(
    [item({ id: "a", createdAt: NOW - 10 }), item({ id: "b", createdAt: NOW - 5 })],
    [item({ id: "b", createdAt: NOW - 5, taskName: "dup" }), item({ id: "c", createdAt: NOW })],
    { now: NOW },
  );
  assert.deepEqual(merged.map((x) => x.id), ["c", "b", "a"]);
  assert.equal(merged.find((x) => x.id === "b").taskName, "Weekly order", "first copy wins");
  assert.deepEqual(mergeInbox(null, "bad", { now: NOW }), []);
});

test("approvals: makeParkedRequest copies only safe card fields", () => {
  const task = { id: "t1", name: "Weekly order", prompt: "Order the usual" };
  const details = {
    origin: "https://shop.example/checkout?sid=1",
    toolName: "click_element",
    label: "Place order",
    why: "High-consequence action",
    sensitive: true,
    args: { ref: "4", text: "4111 1111 1111 1111" },
  };
  const p = makeParkedRequest({ id: "p1", task, details, url: "https://shop.example/checkout#pay", now: NOW });
  assert.equal(p.origin, "https://shop.example");
  assert.equal(p.url, "https://shop.example/checkout");
  assert.equal(p.toolName, "click_element");
  assert.equal(p.label, "Place order");
  assert.ok(!JSON.stringify(p).includes("4111"), "tool args never enter the inbox");
  assert.equal(makeParkedRequest({ id: "p2", task, details: { origin: "ftp://bad", toolName: "x" }, now: NOW }), null);
});

test("approvals: grant matches only the exact origin, tool and label", () => {
  const parked = item();
  assert.equal(matchesParkedGrant(parked, { origin: "https://shop.example/cart", toolName: "click_element", label: "Place order" }), true);
  assert.equal(matchesParkedGrant(parked, { origin: "https://other.example", toolName: "click_element", label: "Place order" }), false);
  assert.equal(matchesParkedGrant(parked, { origin: "https://shop.example", toolName: "type_text", label: "Place order" }), false);
  assert.equal(matchesParkedGrant(parked, { origin: "https://shop.example", toolName: "click_element", label: "Delete account" }), false);
  assert.equal(matchesParkedGrant(parked, { origin: "https://shop.example", toolName: "click_element" }), false, "empty label does not match a labelled action");
  assert.equal(matchesParkedGrant(null, { origin: "https://shop.example", toolName: "click_element", label: "Place order" }), false);
  assert.equal(matchesParkedGrant(parked, null), false);

  // A tool with no button label (for example a navigation ask) matches when
  // both labels are empty.
  const nav = item({ toolName: "navigate", label: "" });
  assert.equal(matchesParkedGrant(nav, { origin: "https://shop.example", toolName: "navigate", label: "" }), true);
});

test("approvals: parkedTitle names the action and the host, never the URL path", () => {
  assert.equal(parkedTitle(item()), "Approve “Place order” on shop.example?");
  assert.equal(parkedTitle(item({ label: "" })), "Approve “click_element” on shop.example?");
  assert.equal(parkedTitle(null), "");
});
