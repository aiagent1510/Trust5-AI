// Helper-side durable run store: checkpoints on the PC, resume after helper
// restart, outcome records and the shared budget meter. Temp dirs only.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  RunStore,
  RunStoreError,
  RUN_RETENTION_MAX,
  RUN_RESUME_MAX_AGE_MS,
  budgetExceeded,
  cleanRunConversation,
  normalizeRunBudget,
  summarizeRun,
} from "../service/run-store.mjs";

function tmpDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "trust5-runs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const T0 = 1_800_000_000_000;
const CHAT = [
  { role: "user", content: "Book a table for two" },
  { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "read_page", args: {} }] },
  { role: "tool", toolCallId: "c1", name: "read_page", content: "{\"ok\":true}" },
];

test("create stores a running run on disk with a summary that hides the chat", (t) => {
  const dir = tmpDir(t);
  const store = new RunStore(dir);
  const run = store.create({ task: "Book a table", source: "chat", sessionId: "s1", tabId: 7, groupId: 3, model: "m", provider: "P", budget: { maxSteps: 12 } }, T0);
  assert.match(run.id, /^run_[a-z0-9_]+$/);
  assert.equal(run.status, "running");
  assert.equal(run.step, 0);
  assert.equal(run.budget.maxSteps, 12);
  assert.equal(run.createdAt, T0);
  assert.ok(readdirSync(join(dir, "runs")).includes(`${run.id}.json`));
  const summary = summarizeRun(run);
  assert.equal(summary.conversation, undefined);
  assert.equal(summary.messages, 0);
  assert.equal(store.get(run.id).task, "Book a table");
  assert.equal(store.list().length, 1);
  assert.throws(() => store.create({ task: "   " }, T0), (e) => e instanceof RunStoreError && e.code === "bad_task");
  assert.throws(() => store.get("../vault"), (e) => e instanceof RunStoreError && e.code === "bad_id");
});

test("checkpoint saves the step, a trimmed chat and the shared budget meter", (t) => {
  const store = new RunStore(tmpDir(t));
  const run = store.create({ task: "T", budget: { maxSteps: 5, maxTokens: 1000 } }, T0);
  const chat = [...CHAT, { role: "user", content: "", images: ["data:image/png;base64,AAAA"], internal: true }];
  const updated = store.checkpoint(run.id, { step: 2, conversation: chat, note: "read the menu", usage: { tokens: 300, costUsd: 0.002 } }, T0 + 1500);
  assert.equal(updated.step, 2);
  assert.equal(updated.budget.steps, 3);
  assert.equal(updated.budget.ms, 1500);
  assert.equal(updated.budget.tokens, 300);
  assert.equal(updated.budget.costUsd, 0.002);
  assert.deepEqual(updated.notes, ["read the menu"]);
  assert.equal(updated.conversation.length, 4);
  assert.equal(updated.conversation[3].images, undefined);
  assert.equal(updated.conversation[3].content, "[screenshot]");
  assert.equal(updated.updatedAt, T0 + 1500);
  // A fresh instance reads the same state back from disk.
  assert.equal(new RunStore(join(store.dir, "..")).get(run.id).step, 2);
  // The budget meter sees the spent steps.
  assert.equal(budgetExceeded(updated.budget, T0 + 2000, updated.createdAt), "");
  assert.equal(budgetExceeded(updated.budget, T0 + 2000, T0 - 10_000), "");
});

test("secrets are redacted before the chat touches the disk", (t) => {
  const dir = tmpDir(t);
  const store = new RunStore(dir);
  const run = store.create({ task: "Use my key" }, T0);
  const key = "sk-proj-abcdefghijklmnopqrstuvwxyz0123456789";
  store.checkpoint(run.id, { step: 1, conversation: [{ role: "user", content: `my key is ${key}` }] }, T0 + 1);
  const raw = readFileSync(join(dir, "runs", `${run.id}.json`), "utf8");
  assert.equal(raw.includes(key), false, "raw key must not reach the run file");
  const cleaned = cleanRunConversation([{ role: "user", content: `my key is ${key}` }]);
  assert.notEqual(cleaned[0].content, `my key is ${key}`);
  assert.equal(cleaned[0].content.includes("sk-"), true, "keeps a short prefix for the user");
});

test("finish records the outcome and refuses a second finish or a late step", (t) => {
  const store = new RunStore(tmpDir(t));
  const run = store.create({ task: "T" }, T0);
  store.checkpoint(run.id, { step: 1, conversation: CHAT }, T0 + 100);
  const done = store.finish(run.id, { status: "done", summary: "Table booked.", outcome: { success: true, thumbs: "up", check: "table booked" } }, T0 + 500);
  assert.equal(done.status, "done");
  assert.equal(done.finishedAt, T0 + 500);
  assert.deepEqual(done.outcome, { success: true, check: "table booked", thumbs: "up" });
  assert.equal(done.summary, "Table booked.");
  assert.throws(() => store.finish(run.id, { status: "failed" }, T0 + 600), (e) => e.code === "already_finished");
  assert.throws(() => store.checkpoint(run.id, { step: 2 }, T0 + 600), (e) => e.code === "not_running");

  const aborted = store.create({ task: "T2" }, T0);
  const ended = store.finish(aborted.id, { status: "aborted", reason: "stopped" }, T0 + 10);
  assert.equal(ended.outcome.success, null, "an aborted run has no success verdict");
  assert.equal(ended.reason, "stopped");
});

test("a helper restart marks a running run interrupted and it can be resumed", (t) => {
  const dir = tmpDir(t);
  const first = new RunStore(dir);
  const run = first.create({ task: "Book a table", tabId: 4, sessionId: "s1" }, T0);
  first.checkpoint(run.id, { step: 3, conversation: CHAT }, T0 + 1000);

  // New helper life on the same folder: the old run was still "running".
  const second = new RunStore(dir);
  assert.equal(second.resumable(T0 + 2000), null, "still fresh running, not resumable yet");
  assert.equal(second.interruptRunning(T0 + 2000), 1);
  const rescued = second.get(run.id);
  assert.equal(rescued.status, "interrupted");
  assert.equal(rescued.reason, "helper-restart");
  assert.equal(rescued.step, 3);

  const active = second.resumable(T0 + 3000);
  assert.equal(active.id, run.id);
  assert.equal(active.conversation.length, CHAT.length);
  const resumed = second.resume(run.id, T0 + 4000);
  assert.equal(resumed.status, "running");
  assert.equal(resumed.step, 3);
  assert.equal(second.resume(run.id, T0 + 4500).status, "running", "resume is idempotent while running");
  assert.equal(second.resumable(T0 + 5000), null);
});

test("a stale running run is treated as interrupted, and old runs are not offered", (t) => {
  const store = new RunStore(tmpDir(t));
  const run = store.create({ task: "T" }, T0);
  store.checkpoint(run.id, { step: 1, conversation: CHAT }, T0 + 100);
  assert.equal(store.resumable(T0 + 30_000), null, "fresh run belongs to a live worker");
  const active = store.resumable(T0 + 5 * 60_000);
  assert.equal(active.id, run.id);
  assert.equal(active.status, "interrupted");
  assert.equal(active.reason, "lost-worker");
  assert.equal(store.resumable(T0 + 5 * 60_000 + RUN_RESUME_MAX_AGE_MS + 1), null, "too old to resume");

  const finished = store.finish(run.id, { status: "done" }, T0 + 6 * 60_000);
  assert.equal(finished.status, "done");
  assert.throws(() => store.resume(run.id, T0 + 6 * 60_000), (e) => e.code === "not_resumable");

  // An interrupted run with no checkpoint cannot be resumed.
  const empty = store.create({ task: "No chat yet" }, T0);
  store.interruptRunning(T0 + 1);
  assert.throws(() => store.resume(empty.id, T0 + 2), (e) => e.code === "not_resumable");
});

test("budget meter: steps, time, tokens and cost caps; zero means no cap", () => {
  assert.deepEqual(normalizeRunBudget({ maxSteps: "4", maxMs: -5, maxTokens: 0, maxCostUsd: 0.5 }), {
    maxSteps: 4, maxMs: 0, maxTokens: 0, maxCostUsd: 0.5, steps: 0, ms: 0, tokens: 0, costUsd: 0,
  });
  assert.equal(budgetExceeded({}, T0, 0), "");
  assert.equal(budgetExceeded({ maxSteps: 3, steps: 2 }, T0, 0), "");
  assert.equal(budgetExceeded({ maxSteps: 3, steps: 3 }, T0, 0), "steps");
  assert.equal(budgetExceeded({ maxMs: 60_000, ms: 0 }, T0, T0 - 60_000), "time");
  assert.equal(budgetExceeded({ maxTokens: 100, tokens: 99 }, T0, 0), "");
  assert.equal(budgetExceeded({ maxTokens: 100, tokens: 100 }, T0, 0), "tokens");
  assert.equal(budgetExceeded({ maxCostUsd: 0.25, costUsd: 0.3 }, T0, 0), "cost");
});

test("finished runs are capped, keeping the newest outcome records", (t) => {
  const store = new RunStore(tmpDir(t));
  const total = RUN_RETENTION_MAX + 5;
  for (let i = 0; i < total; i++) {
    const now = T0 + i * 1000;
    const run = store.create({ task: `Task ${i}` }, now);
    store.finish(run.id, { status: "done" }, now + 1);
  }
  const left = store.list();
  assert.ok(left.length <= RUN_RETENTION_MAX, `kept ${left.length}`);
  assert.equal(left.some((r) => r.task === "Task 0"), false, "the oldest run is pruned");
  assert.equal(left.some((r) => r.task === `Task ${total - 1}`), true, "the newest run stays");
});
