// Tests for routines (common/routines.js): run-log bounds, retry policy,
// missed-run counting and labels. The worker and options page only store and
// draw what these functions decide.
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  ROUTINE_LOG_MAX,
  ROUTINE_PER_TASK_MAX,
  ROUTINE_RETRY_DELAY_MIN,
  normalizeTrigger,
  normalizeStatus,
  normalizeRoutineRun,
  readRoutineLog,
  appendRoutineRun,
  pruneRoutineLog,
  mergeRoutineLogs,
  runsForTask,
  lastRunForTask,
  detectMissedRuns,
  classifyFailureKind,
  shouldRetryRun,
  runStatusLabel,
  runTriggerLabel,
  formatDuration,
  routineNotice,
} from "../src/common/routines.js";

const run = (over = {}) => ({
  id: "r1",
  taskId: "t1",
  taskName: "Morning digest",
  trigger: "schedule",
  status: "ok",
  startedAt: 1_000_000,
  finishedAt: 1_004_500,
  durationMs: 4500,
  attempt: 1,
  missed: 0,
  errorKind: "none",
  retryScheduled: false,
  summary: "All quiet.",
  ...over,
});

test("routines: normalizeRoutineRun drops junk and fills safe defaults", () => {
  assert.equal(normalizeRoutineRun(null), null);
  assert.equal(normalizeRoutineRun("nope"), null);
  assert.equal(normalizeRoutineRun({ taskId: "", startedAt: 5 }), null);
  assert.equal(normalizeRoutineRun({ taskId: "t1", startedAt: 0 }), null);
  assert.equal(normalizeRoutineRun({ taskId: "t1", startedAt: "soon" }), null);

  const r = normalizeRoutineRun({
    taskId: "t1",
    startedAt: 1000,
    finishedAt: 500, // before start: clamped
    trigger: "weird",
    status: "weird",
    attempt: 7,
    missed: 5000,
    summary: "line one\n\tline two   " + "x".repeat(900),
  });
  assert.equal(r.id, "t1:1000");
  assert.equal(r.finishedAt, 1000);
  assert.equal(r.durationMs, 0);
  assert.equal(r.trigger, "schedule");
  assert.equal(r.status, "failed");
  assert.equal(r.attempt, 2);
  assert.equal(r.missed, 999);
  assert.equal(r.taskName, "Scheduled task");
  assert.ok(r.summary.length <= 500);
  assert.ok(!/\n|\t/.test(r.summary), "summary is one line");
  assert.equal(r.retryScheduled, false);
  assert.equal(r.errorKind, "none");
});

test("routines: normalizeTrigger and normalizeStatus only allow known values", () => {
  for (const t of ["schedule", "manual", "retry", "approval"]) assert.equal(normalizeTrigger(t), t);
  assert.equal(normalizeTrigger("cron"), "schedule");
  assert.equal(normalizeTrigger(undefined), "schedule");
  for (const s of ["ok", "failed", "skipped", "waiting"]) assert.equal(normalizeStatus(s), s);
  assert.equal(normalizeStatus("done"), "failed");
  assert.equal(normalizeStatus(null), "failed");
});

test("routines: readRoutineLog is tolerant, dedupes and sorts newest first", () => {
  assert.deepEqual(readRoutineLog(null), []);
  assert.deepEqual(readRoutineLog({}), []);
  const list = readRoutineLog([
    run({ id: "a", startedAt: 10 }),
    null,
    run({ id: "b", startedAt: 30 }),
    run({ id: "a", startedAt: 99 }),
    { taskId: "t2" },
  ]);
  assert.deepEqual(list.map((r) => r.id), ["b", "a"]);
  assert.equal(list.find((r) => r.id === "a").startedAt, 10, "first copy wins");
});

test("routines: appendRoutineRun keeps newest, caps per task and in total", () => {
  let log = [];
  for (let i = 1; i <= ROUTINE_PER_TASK_MAX + 5; i++) {
    log = appendRoutineRun(log, run({ id: "run-" + i, startedAt: 1000 + i }));
  }
  assert.equal(log.length, ROUTINE_PER_TASK_MAX);
  assert.equal(log[0].id, `run-${ROUTINE_PER_TASK_MAX + 5}`);
  assert.ok(!log.some((r) => r.id === "run-1"), "oldest per-task run dropped");

  let many = [];
  for (let i = 1; i <= ROUTINE_LOG_MAX + 20; i++) {
    const taskId = "t" + (i % 10);
    many = appendRoutineRun(many, run({ id: "m-" + i, taskId, startedAt: 1000 + i }));
  }
  assert.ok(many.length <= ROUTINE_LOG_MAX);
  assert.equal(many[0].id, `m-${ROUTINE_LOG_MAX + 20}`);

  // Same id replaces the old copy; junk entries are ignored.
  const replaced = appendRoutineRun([run({ id: "x", status: "failed" })], run({ id: "x", status: "ok", retryScheduled: false }));
  assert.equal(replaced.length, 1);
  assert.equal(replaced[0].status, "ok");
  assert.equal(appendRoutineRun([run()], null).length, 1);
});

test("routines: appendRoutineRun with knownTaskIds drops deleted tasks", () => {
  const log = [run({ id: "a", taskId: "t1", startedAt: 1000 }), run({ id: "b", taskId: "t2", startedAt: 2000 })];
  const next = appendRoutineRun(log, run({ id: "c", taskId: "t3", startedAt: 3000 }), { knownTaskIds: ["t1", "t3"] });
  assert.deepEqual(next.map((r) => r.id), ["c", "a"]);
});

test("routines: pruneRoutineLog and mergeRoutineLogs stay bounded and deduped", () => {
  const log = [run({ id: "a", taskId: "t1" }), run({ id: "b", taskId: "t2", startedAt: 2000 })];
  assert.deepEqual(pruneRoutineLog(log, ["t2"]).map((r) => r.id), ["b"]);
  assert.deepEqual(pruneRoutineLog(log, null), []);

  const merged = mergeRoutineLogs(
    [run({ id: "a", startedAt: 10 }), run({ id: "b", startedAt: 20 })],
    [run({ id: "b", status: "failed", startedAt: 20 }), run({ id: "c", startedAt: 30 })],
  );
  assert.deepEqual(merged.map((r) => r.id), ["c", "b", "a"]);
  assert.equal(merged.find((r) => r.id === "b").status, "ok", "first copy wins in merge");
  assert.deepEqual(mergeRoutineLogs(null, undefined), []);
});

test("routines: runsForTask and lastRunForTask filter by task", () => {
  const log = [
    run({ id: "a", taskId: "t1", startedAt: 10 }),
    run({ id: "b", taskId: "t2", startedAt: 20 }),
    run({ id: "c", taskId: "t1", startedAt: 30 }),
  ];
  assert.deepEqual(runsForTask(log, "t1").map((r) => r.id), ["c", "a"]);
  assert.deepEqual(runsForTask(log, "t1", 1).map((r) => r.id), ["c"]);
  assert.deepEqual(runsForTask(log, "t1", 0), []);
  assert.deepEqual(runsForTask(log, "", 5), []);
  assert.equal(lastRunForTask(log, "t2").id, "b");
  assert.equal(lastRunForTask(log, "missing"), null);
});

test("routines: detectMissedRuns counts skipped slots only after a gap of two or more", () => {
  const hour = 3600 * 1000;
  const prev = { startedAt: 1000, finishedAt: 1000 + hour };
  assert.equal(detectMissedRuns(null, 60, 0), 0);
  assert.equal(detectMissedRuns(prev, 0, 100000), 0);
  assert.equal(detectMissedRuns(prev, "soon", 100000), 0);
  assert.equal(detectMissedRuns(prev, 60, prev.finishedAt - 5), 0, "clock went backwards");
  assert.equal(detectMissedRuns(prev, 60, prev.finishedAt + hour), 0, "one interval is normal");
  assert.equal(detectMissedRuns(prev, 60, prev.finishedAt + hour + 30_000), 0, "small delay is not a miss");
  assert.equal(detectMissedRuns(prev, 60, prev.finishedAt + 3 * hour + 1000), 2);
  assert.equal(detectMissedRuns(prev, 60, prev.finishedAt + 1000 * hour), 999, "capped");
});

test("routines: shouldRetryRun retries a scheduled failure once, never a retry or manual run", () => {
  const task = { id: "t1", enabled: true };
  const failed = run({ status: "failed", trigger: "schedule", attempt: 1, errorKind: "error" });
  assert.equal(shouldRetryRun(task, failed), true);
  assert.equal(shouldRetryRun({ ...task, enabled: false }, failed), false, "paused task is not retried");
  assert.equal(shouldRetryRun(null, failed), false);
  assert.equal(shouldRetryRun(task, null), false);
  assert.equal(shouldRetryRun(task, run({ status: "ok", trigger: "schedule" })), false);
  assert.equal(shouldRetryRun(task, run({ status: "skipped", trigger: "schedule" })), false);
  assert.equal(shouldRetryRun(task, run({ status: "failed", trigger: "manual" })), false);
  assert.equal(shouldRetryRun(task, run({ status: "failed", trigger: "retry" })), false);
  assert.equal(shouldRetryRun(task, run({ status: "failed", trigger: "retry", attempt: 1 })), false);
  assert.equal(shouldRetryRun(task, run({ status: "failed", trigger: "approval" })), false);
  assert.equal(shouldRetryRun(task, run({ status: "waiting", trigger: "schedule" })), false, "a parked run is not retried");
  assert.equal(shouldRetryRun(task, run({ status: "failed", trigger: "schedule", attempt: 2 })), false);
  assert.equal(shouldRetryRun(task, run({ status: "failed", trigger: "schedule", errorKind: "confirmation" })), false);
  assert.equal(shouldRetryRun(task, run({ status: "failed", trigger: "schedule", errorKind: "cancelled" })), false);
});

test("routines: classifyFailureKind marks confirmation stops and cancellations", () => {
  assert.equal(
    classifyFailureKind("Stopped: this needed your confirmation for click_element, and unattended runs can't ask."),
    "confirmation",
  );
  assert.equal(classifyFailureKind("Network error", { aborted: true }), "cancelled");
  assert.equal(classifyFailureKind("Error: 500"), "error");
  assert.equal(classifyFailureKind(null), "error");
});

test("routines: labels and durations are short and readable", () => {
  assert.equal(runStatusLabel(run({ status: "ok" })), "Done");
  assert.equal(runStatusLabel(run({ status: "failed" })), "Failed");
  assert.equal(runStatusLabel(run({ status: "skipped" })), "Skipped");
  assert.equal(runStatusLabel(run({ status: "waiting" })), "Needs you");
  assert.equal(runTriggerLabel(run({ trigger: "schedule" })), "Scheduled");
  assert.equal(runTriggerLabel(run({ trigger: "manual" })), "Run now");
  assert.equal(runTriggerLabel(run({ trigger: "retry" })), "Automatic retry");
  assert.equal(runTriggerLabel(run({ trigger: "approval" })), "After your approval");
  assert.equal(formatDuration(250), "250 ms");
  assert.equal(formatDuration(1250), "1.3s");
  assert.equal(formatDuration(65_000), "1m 05s");
  assert.equal(formatDuration(-3), "0 ms");
  assert.equal(formatDuration("bad"), "0 ms");
});

test("routines: routineNotice explains retries and missed runs", () => {
  assert.equal(routineNotice(null), null);
  assert.equal(routineNotice(run()), null);
  assert.equal(
    routineNotice(run({ retryScheduled: true })),
    `Automatic retry in ${ROUTINE_RETRY_DELAY_MIN} minutes.`,
  );
  assert.match(routineNotice(run({ missed: 1 })), /^1 scheduled run was missed while Chrome was closed; this run caught up once\.$/);
  assert.match(routineNotice(run({ missed: 4 })), /^4 scheduled runs were missed/);
  const both = routineNotice(run({ retryScheduled: true, missed: 2 }));
  assert.match(both, /Automatic retry/);
  assert.match(both, /2 scheduled runs were missed/);
  const waiting = routineNotice(run({ status: "waiting", errorKind: "approval" }));
  assert.match(waiting, /Waiting for your approval/);
  assert.match(waiting, /Needs you/);
});
