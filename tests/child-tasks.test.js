// Tests for background child tasks with checkpoints (common/child-tasks.js).
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  CHILD_TASKS_MAX,
  CHILD_PROGRESS_MAX,
  CHILD_CHECKPOINTS_MAX,
  CHILD_RESULT_MAX,
  CHILD_STATUSES,
  statusLabel,
  normalizeChildTask,
  createChildTask,
  checkpointChildTask,
  finishChildTask,
  recoverAfterRestart,
  readChildTasks,
  upsertChildTask,
  pruneChildTasks,
  childrenForParent,
  summarizeChildTasks,
} from "../src/common/child-tasks.js";

const NOW = 2_000_000_000_000;
const base = (over = {}) => ({
  id: "c1",
  parentTaskId: "parent-1",
  title: "Check prices",
  prompt: "Look up the three prices",
  createdAt: NOW - 1000,
  updatedAt: NOW - 500,
  status: "running",
  ...over,
});

test("child-tasks: createChildTask starts a running task with a note", () => {
  const t = createChildTask({ parentTaskId: "parent-1", title: "Check  prices", prompt: "Look up" }, { now: NOW });
  assert.equal(t.status, "running");
  assert.equal(t.parentTaskId, "parent-1");
  assert.equal(t.title, "Check prices");
  assert.equal(t.createdAt, NOW);
  assert.equal(t.updatedAt, NOW);
  assert.equal(t.ok, null);
  assert.deepEqual(t.progress, ["Started."]);
  assert.deepEqual(t.checkpoints, []);
  assert.match(t.id, /^child-/);
  assert.notEqual(createChildTask({ title: "Other", prompt: "x" }, { now: NOW }).id, t.id);

  const named = createChildTask({ id: "kid-1", title: "One", prompt: "p" }, { now: NOW });
  assert.equal(named.id, "kid-1");
  const bare = createChildTask(null, { now: NOW });
  assert.equal(bare.title, "Child task");
  assert.ok(bare.id);
});

test("child-tasks: normalizeChildTask is tolerant and never leaves an unknown status running", () => {
  assert.equal(normalizeChildTask(null), null);
  assert.equal(normalizeChildTask({}), null);
  assert.equal(normalizeChildTask({ id: "c1" }), null, "start time required");
  assert.equal(normalizeChildTask({ createdAt: NOW }), null, "id required");

  const unknown = normalizeChildTask(base({ status: "active" }));
  assert.equal(unknown.status, "interrupted");
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error, "");
  assert.equal(normalizeChildTask(base({ status: "done" })).ok, true);
  assert.equal(normalizeChildTask(base({ status: "failed" })).ok, false);
  assert.equal(normalizeChildTask(base({ status: "running", ok: true })).ok, null);

  const junk = normalizeChildTask(
    base({
      title: "t".repeat(300),
      prompt: "p".repeat(5000),
      result: "r".repeat(CHILD_RESULT_MAX + 100),
      progress: [" a ", "", { note: "b" }, { nope: 1 }, 7],
      checkpoints: [{ at: NOW, note: "step 1" }, { note: "no time" }, "bare string", null],
      updatedAt: 1,
      extra: "dropped",
    }),
  );
  assert.ok(junk.title.length <= 120);
  assert.equal(junk.prompt.length, 2000);
  assert.equal(junk.result.length, CHILD_RESULT_MAX);
  assert.deepEqual(junk.progress, ["a", "b"]);
  assert.deepEqual(junk.checkpoints, [
    { at: NOW, note: "step 1" },
    { at: 0, note: "no time" },
  ]);
  assert.equal(junk.updatedAt, junk.createdAt, "updatedAt before createdAt is fixed");
  assert.equal("extra" in junk, false);
  assert.equal(statusLabel("interrupted"), "Interrupted");
  assert.equal(statusLabel("weird"), "Unknown");
  assert.equal(statusLabel("failed"), "Failed");
});

test("child-tasks: checkpointChildTask saves bounded notes in progress and checkpoints", () => {
  const t = createChildTask({ id: "c1", title: "Run", prompt: "p" }, { now: NOW });
  const one = checkpointChildTask(t, "Clicked search", { now: NOW + 10 });
  assert.deepEqual(one.progress, ["Started.", "Clicked search"]);
  assert.deepEqual(one.checkpoints, [{ at: NOW + 10, note: "Clicked search" }]);
  assert.equal(one.updatedAt, NOW + 10);
  assert.deepEqual(t.progress, ["Started."], "the input task is not mutated");

  const same = checkpointChildTask(one, "   ", { now: NOW + 20 });
  assert.equal(same.updatedAt, one.updatedAt, "an empty note changes nothing");
  assert.equal(checkpointChildTask(null, "x"), null);

  let long = t;
  for (let i = 0; i < CHILD_PROGRESS_MAX + 15; i++) long = checkpointChildTask(long, "note " + i, { now: NOW + 100 + i });
  assert.equal(long.progress.length, CHILD_PROGRESS_MAX);
  assert.equal(long.checkpoints.length, CHILD_CHECKPOINTS_MAX);
  assert.equal(long.progress[long.progress.length - 1], `note ${CHILD_PROGRESS_MAX + 14}`);
});

test("child-tasks: finishChildTask needs an explicit ok and cannot finish twice", () => {
  const t = createChildTask({ id: "c1", title: "Run", prompt: "p" }, { now: NOW });
  const done = finishChildTask(t, { ok: true, result: "All prices found" }, { now: NOW + 50 });
  assert.equal(done.status, "done");
  assert.equal(done.ok, true);
  assert.equal(done.result, "All prices found");
  assert.equal(done.error, "");
  assert.equal(done.updatedAt, NOW + 50);
  assert.equal(done.progress[done.progress.length - 1], "Done.");
  assert.ok(done.checkpoints.length === 1);

  const again = finishChildTask(done, { ok: false, error: "late" }, { now: NOW + 60 });
  assert.equal(again.status, "done", "a finished task keeps its first result");
  assert.equal(again.result, "All prices found");

  const failed = finishChildTask(t, { ok: false }, { now: NOW + 50 });
  assert.equal(failed.status, "failed");
  assert.equal(failed.ok, false);
  assert.equal(failed.result, "");
  assert.match(failed.error, /failed without a reason/);
  assert.match(failed.progress[failed.progress.length - 1], /^Failed: /);

  const noOk = finishChildTask(t, { result: "ignored" }, { now: NOW + 50 });
  assert.equal(noOk.status, "failed", "without ok:true the task is a failure");
  const long = finishChildTask(t, { ok: true, result: "r".repeat(CHILD_RESULT_MAX + 500) }, { now: NOW + 50 });
  assert.equal(long.result.length, CHILD_RESULT_MAX);
  assert.equal(finishChildTask(null, { ok: true }), null);
});

test("child-tasks: recoverAfterRestart marks every running task interrupted, never running", () => {
  const tasks = [
    base({ id: "a", status: "running" }),
    base({ id: "b", status: "done" }),
    base({ id: "c", status: "failed", error: "boom" }),
    base({ id: "d", status: "running", updatedAt: NOW - 3000 }),
  ];
  const out = recoverAfterRestart(tasks, { now: NOW + 1000 });
  assert.equal(out.length, 4);
  assert.ok(out.every((t) => t.status !== "running"));
  const a = out.find((t) => t.id === "a");
  assert.equal(a.status, "interrupted");
  assert.equal(a.ok, false);
  assert.match(a.error, /Interrupted/);
  assert.match(a.progress[a.progress.length - 1], /browser closed/);
  assert.deepEqual(a.checkpoints[a.checkpoints.length - 1], {
    at: NOW + 1000,
    note: a.progress[a.progress.length - 1],
  });
  assert.equal(out.find((t) => t.id === "b").status, "done", "finished tasks are untouched");
  assert.equal(out.find((t) => t.id === "c").error, "boom");
  // Running a recovery twice adds no second note.
  const twice = recoverAfterRestart(out, { now: NOW + 2000 });
  assert.equal(twice.find((t) => t.id === "a").progress.length, a.progress.length);

  // Reading stored tasks after a restart recovers by default.
  const read = readChildTasks(tasks, { now: NOW + 1000 });
  assert.ok(read.every((t) => t.status !== "running"));
  assert.equal(read[0].status, "interrupted", "newest first");
  assert.equal(readChildTasks(tasks, { recover: false })[0].status, "running");
  assert.deepEqual(readChildTasks(null), []);
  assert.deepEqual(readChildTasks({ nope: 1 }), []);
});

test("child-tasks: upsert, prune, childrenForParent and summarize keep counts honest", () => {
  const tasks = [];
  for (let i = 0; i < CHILD_TASKS_MAX + 5; i++) {
    const t = createChildTask({ id: "c" + i, parentTaskId: "p1", title: "T" + i, prompt: "p" }, { now: NOW + i });
    tasks.push({ ...finishChildTask(t, { ok: i % 2 === 0, error: "e" + i }, { now: NOW + i + 1 }) });
  }
  const upserted = upsertChildTask(tasks, createChildTask({ id: "running", parentTaskId: "p1", title: "Live", prompt: "p" }, { now: NOW + 500 }));
  assert.equal(upserted.length, CHILD_TASKS_MAX);
  assert.equal(upserted[0].id, "running", "a running task is kept at the front");
  assert.ok(upserted.some((t) => t.id === "running"));
  assert.equal(upserted.filter((t) => t.id === "running").length, 1);

  const replaced = upsertChildTask(upserted, { ...upserted[1], title: "New title" }, { max: 3 });
  assert.equal(replaced.length, 3);
  assert.equal(replaced[0].id, "running", "running tasks survive a prune");
  assert.equal(upsertChildTask([], null).length, 0);

  const pruned = pruneChildTasks(
    [
      base({ id: "r", status: "running", createdAt: NOW - 9000, updatedAt: NOW - 9000 }),
      base({ id: "old", status: "done", createdAt: NOW - 5000, updatedAt: NOW - 5000 }),
      base({ id: "new", status: "done", createdAt: NOW, updatedAt: NOW }),
    ],
    { max: 2 },
  );
  assert.deepEqual(pruned.map((t) => t.id), ["r", "new"]);
  assert.deepEqual(pruneChildTasks("junk"), []);

  const family = childrenForParent(
    [
      base({ id: "a", parentTaskId: "p1" }),
      base({ id: "b", parentTaskId: "p2" }),
    ],
    "p1",
  );
  assert.deepEqual(family.map((t) => t.id), ["a"]);
  assert.deepEqual(childrenForParent(tasks, ""), []);

  const summary = summarizeChildTasks(
    [
      base({ id: "a", parentTaskId: "p1", status: "done", ok: true }),
      base({ id: "b", parentTaskId: "p1", status: "interrupted", ok: false, error: "Interrupted" }),
      base({ id: "c", parentTaskId: "p1", status: "failed", error: "boom" }),
      base({ id: "d", parentTaskId: "p2", status: "running" }),
    ],
    { parentTaskId: "p1" },
  );
  assert.equal(summary.total, 3);
  assert.equal(summary.done, 1);
  assert.equal(summary.failed, 1);
  assert.equal(summary.interrupted, 1);
  assert.equal(summary.running, 0);
  assert.equal(summary.needsAttention, 2);
  assert.equal(summary.items[0].statusLabel, "Done");
  assert.equal(summary.items.length, 3);
  assert.equal(CHILD_STATUSES.includes("interrupted"), true);
});
