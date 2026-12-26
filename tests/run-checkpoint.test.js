// Durable run checkpoint: pure storage helpers for task resume after Chrome
// closes. No chrome.* APIs and no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CHECKPOINT_MAX_AGE_MS,
  CHECKPOINT_MAX_MESSAGES,
  RESUME_NOTE,
  newCheckpoint,
  normalizeCheckpoint,
  updateCheckpoint,
  limitConversationSize,
  markInterrupted,
  isResumable,
  resumeInfo,
  resumeConversation,
  trimConversationForCheckpoint,
  dropIncompleteTail,
} from "../src/common/run-checkpoint.js";

const NOW = 1_800_000_000_000;

function longConversation(n) {
  const out = [{ role: "user", content: "Do the thing" }];
  for (let i = 0; i < n; i++) {
    out.push({ role: "assistant", content: "", toolCalls: [{ id: `c${i}`, name: "read_page", args: {} }] });
    out.push({ role: "tool", toolCallId: `c${i}`, name: "read_page", content: "{}" });
  }
  return out;
}

test("newCheckpoint is running with the task, tab and session", () => {
  const cp = newCheckpoint({
    sessionId: "s1",
    task: "Book a table",
    tabId: 7,
    groupId: 3,
    model: "m",
    provider: "P",
    now: NOW,
  });
  assert.equal(cp.v, 1);
  assert.equal(cp.status, "running");
  assert.equal(cp.task, "Book a table");
  assert.equal(cp.tabId, 7);
  assert.equal(cp.groupId, 3);
  assert.equal(cp.step, 0);
  assert.deepEqual(cp.conversation, []);
  assert.equal(cp.startedAt, NOW);
});

test("updateCheckpoint stores the step and a trimmed conversation without images", () => {
  let cp = newCheckpoint({ sessionId: "s1", task: "T", now: NOW });
  const messages = [
    { role: "user", content: "T" },
    { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "take_screenshot", args: {} }] },
    { role: "tool", toolCallId: "c1", name: "take_screenshot", content: "{}" },
    { role: "user", content: "", images: ["data:image/png;base64,AAAA"], internal: true },
  ];
  cp = updateCheckpoint(cp, { step: 4, conversation: messages, now: NOW + 5 });
  assert.equal(cp.step, 4);
  assert.equal(cp.updatedAt, NOW + 5);
  assert.equal(cp.conversation.length, 4);
  assert.equal(cp.conversation[3].images, undefined);
  assert.equal(cp.conversation[3].content, "[screenshot]");
  assert.equal(cp.conversation[3].internal, true);
  assert.equal(cp.conversation[1].toolCalls[0].name, "take_screenshot");
});

test("trimConversationForCheckpoint keeps the newest turns and never starts on a tool result", () => {
  const convo = longConversation(60); // 121 messages
  assert.ok(convo.length > CHECKPOINT_MAX_MESSAGES);
  const trimmed = trimConversationForCheckpoint(convo);
  assert.ok(trimmed.length <= CHECKPOINT_MAX_MESSAGES);
  assert.notEqual(trimmed[0].role, "tool");
  assert.equal(trimmed[trimmed.length - 1].role, "tool");
  // The slice may start on an assistant tool call, which keeps its call id.
  assert.ok(trimmed[0].role === "user" || (trimmed[0].role === "assistant" && Array.isArray(trimmed[0].toolCalls) && trimmed[0].toolCalls[0].id));
});

test("a worker restart marks a running checkpoint interrupted, once", () => {
  const running = newCheckpoint({ sessionId: "s1", task: "T", tabId: 1, now: NOW });
  const filled = updateCheckpoint(running, { step: 7, conversation: [{ role: "user", content: "T" }], now: NOW });
  const interrupted = markInterrupted(filled, NOW + 1000);
  assert.equal(interrupted.status, "interrupted");
  assert.equal(interrupted.updatedAt, NOW + 1000);
  assert.equal(interrupted.reason, "browser-closed");
  assert.equal(interrupted.step, 7);
  // A second wake-up leaves an interrupted or finished checkpoint alone.
  assert.deepEqual(markInterrupted(filled, NOW + 1000), interrupted);
  const done = { ...filled, status: "done" };
  assert.equal(markInterrupted(done, NOW + 2000).status, "done");
});

test("isResumable needs an interrupted checkpoint with chat and a fresh timestamp", () => {
  const cp = updateCheckpoint(newCheckpoint({ sessionId: "s1", task: "T", now: NOW }), {
    step: 2,
    conversation: [{ role: "user", content: "T" }],
    now: NOW,
  });
  assert.equal(isResumable(cp, NOW), false, "still running, not interrupted");
  const interrupted = markInterrupted(cp, NOW);
  assert.equal(isResumable(interrupted, NOW), true);
  assert.equal(isResumable(interrupted, NOW + CHECKPOINT_MAX_AGE_MS + 1), false, "too old");
  assert.equal(isResumable({ ...interrupted, conversation: [] }, NOW), false, "no chat to continue");
  assert.equal(isResumable(null, NOW), false);
  assert.equal(isResumable({ v: 99 }, NOW), false, "unknown version");
});

test("limitConversationSize keeps the newest whole turns under the cap", () => {
  const convo = longConversation(40);
  const small = limitConversationSize(convo, 1500);
  assert.ok(JSON.stringify(small).length <= 1500);
  assert.ok(small.length >= 1);
  assert.notEqual(small[0].role, "tool", "never starts on a tool result");
  assert.equal(small[small.length - 1].role, "tool", "keeps the newest result");
  // Under the cap: the same messages come back.
  assert.equal(limitConversationSize(convo, 10_000_000).length, convo.length);
  assert.deepEqual(limitConversationSize([], 1000), []);
});

test("resumeInfo gives the panel a short view without the chat text", () => {
  const cp = markInterrupted(
    updateCheckpoint(newCheckpoint({ sessionId: "s1", task: "Find the price", now: NOW }), {
      step: 3,
      conversation: [{ role: "user", content: "Find the price" }],
      now: NOW,
    }),
    NOW,
  );
  const info = resumeInfo(cp, NOW);
  assert.deepEqual(info, { task: "Find the price", step: 3, startedAt: NOW, updatedAt: NOW, notes: [] });
  assert.equal(resumeInfo({ ...cp, status: "running" }, NOW), null);
});

test("dropIncompleteTail removes pending tool calls and partial batches", () => {
  const complete = [
    { role: "user", content: "T" },
    { role: "assistant", content: "", toolCalls: [{ id: "a" }, { id: "b" }] },
    { role: "tool", toolCallId: "a" },
    { role: "tool", toolCallId: "b" },
  ];
  assert.equal(dropIncompleteTail(complete).length, 4);
  const partial = complete.slice(0, 3);
  assert.deepEqual(dropIncompleteTail(partial), [{ role: "user", content: "T" }]);
  const pending = [...complete, { role: "assistant", content: "", toolCalls: [{ id: "c" }] }];
  assert.equal(dropIncompleteTail(pending).length, 4);
  const orphan = [{ role: "user", content: "T" }, { role: "tool", toolCallId: "x" }];
  assert.deepEqual(dropIncompleteTail(orphan), [{ role: "user", content: "T" }]);
});

test("resumeConversation keeps the task, adds the hidden resume note and drops partial tools", () => {
  const cp = markInterrupted(
    updateCheckpoint(newCheckpoint({ sessionId: "s1", task: "Book a table", now: NOW }), {
      step: 2,
      conversation: [
        { role: "user", content: "Book a table" },
        { role: "assistant", content: "", toolCalls: [{ id: "a", name: "click_element", args: {} }] },
        { role: "tool", toolCallId: "a", name: "click_element", content: "{\"ok\":true}" },
        { role: "assistant", content: "", toolCalls: [{ id: "b", name: "read_page", args: {} }] },
      ],
      now: NOW,
    }),
    NOW,
  );
  const convo = resumeConversation(cp);
  assert.equal(convo.length, 4);
  assert.equal(convo[0].content, "Book a table");
  assert.equal(convo[2].toolCallId, "a");
  assert.equal(convo[3].internal, true);
  assert.equal(convo[3].content, RESUME_NOTE);

  // If trimming dropped the user's task, the checkpoint task goes back first.
  const trimmed = resumeConversation({
    ...cp,
    conversation: [
      { role: "assistant", content: "Working on it" },
      { role: "tool", toolCallId: "z", content: "{}" },
    ],
  });
  assert.equal(trimmed[0].role, "user");
  assert.equal(trimmed[0].content, "Book a table");
  assert.equal(trimmed[trimmed.length - 1].content, RESUME_NOTE);
});

test("normalizeCheckpoint rejects junk and repairs missing fields", () => {
  assert.equal(normalizeCheckpoint(null), null);
  assert.equal(normalizeCheckpoint([]), null);
  const fixed = normalizeCheckpoint({ v: 1, status: "weird", step: -5, notes: "x", task: 42 });
  assert.equal(fixed.status, "running");
  assert.equal(fixed.step, 0);
  assert.deepEqual(fixed.notes, []);
  assert.equal(fixed.task, "");
  assert.deepEqual(fixed.conversation, []);
});
