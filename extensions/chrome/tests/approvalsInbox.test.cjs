"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const inbox = require("../src/services/work/approvalsInbox.cjs");

const NOW = 1_700_000_000_000;
const base = { taskId: "task-1", taskName: "Daily check", origin: "https://example.com/page", toolName: "click_element", label: "Submit order", why: "needs confirmation", createdAt: NOW };

test("inbox drops entries without task, origin or tool, and expires old ones", () => {
    const clean = inbox.readInbox([
        base,
        { ...base, taskId: "task-2", origin: "", id: "bad-origin" },
        { ...base, taskId: "task-3", toolName: "", id: "bad-tool" },
        { ...base, taskId: "task-4", id: "expired", createdAt: NOW - inbox.INBOX_TTL_MS - 1 },
        null,
    ], { now: NOW });
    assert.equal(clean.length, 1);
    assert.equal(clean[0].origin, "https://example.com");
    assert.equal(clean[0].id, "task-1:" + NOW);
    assert.equal(inbox.normalizeParkedRequest({ ...base, origin: "javascript:alert(1)" }, { now: NOW }), null);
});

test("one pending request per task and bounded inbox size", () => {
    let list = inbox.addInboxRequest([], { ...base, id: "old", createdAt: NOW - 10 }, { now: NOW });
    list = inbox.addInboxRequest(list, { ...base, id: "new", label: "Pay now", createdAt: NOW }, { now: NOW });
    assert.equal(list.length, 1);
    assert.equal(list[0].id, "new");
    assert.equal(list[0].label, "Pay now");
    let many = [];
    for (let i = 0; i < 20; i += 1) many = inbox.addInboxRequest(many, { ...base, taskId: "task-" + i, id: "id-" + i, createdAt: NOW - i }, { now: NOW });
    assert.equal(many.length, inbox.INBOX_MAX);
    assert.equal(inbox.removeInboxForTask(many, "task-0", { now: NOW }).some((item) => item.taskId === "task-0"), false);
    assert.equal(inbox.removeInboxRequest(many, "id-1", { now: NOW }).length, many.length - 1);
});

test("single-use grant matches exact origin, tool and button label only", () => {
    const parked = inbox.normalizeParkedRequest(base, { now: NOW });
    assert.equal(inbox.matchesParkedGrant(parked, { origin: "https://example.com", toolName: "click_element", label: "Submit order" }), true);
    assert.equal(inbox.matchesParkedGrant(parked, { origin: "https://other.example", toolName: "click_element", label: "Submit order" }), false);
    assert.equal(inbox.matchesParkedGrant(parked, { origin: "https://example.com", toolName: "type_text", label: "Submit order" }), false);
    assert.equal(inbox.matchesParkedGrant(parked, { origin: "https://example.com", toolName: "click_element", label: "Submit order" }), true);
    assert.equal(inbox.matchesParkedGrant(parked, { origin: "https://example.com", toolName: "click_element", label: "Delete account" }), false);
    assert.equal(inbox.matchesParkedGrant(parked, null), false);
    assert.equal(inbox.parkedTitle(parked), "Approve “Submit order” on example.com?");
});

test("makeParkedRequest builds a clean card from task and tool details", () => {
    const item = inbox.makeParkedRequest({
        id: "p1",
        task: { id: "task-9", name: "Weekly report", prompt: "Fill the form" },
        details: { site: "https://bank.example/pay", tool: "click_element", label: "Pay £10", sensitive: true, why: "payment" },
        url: "https://bank.example/pay#secret",
        now: NOW,
    });
    assert.equal(item.origin, "https://bank.example");
    assert.equal(item.url, "https://bank.example/pay");
    assert.equal(item.sensitive, true);
    assert.equal(item.createdAt, NOW);
    const merged = inbox.mergeInbox([item], [{ ...item, id: "p2", taskId: "task-10" }], { now: NOW });
    assert.equal(merged.length, 2);
});
