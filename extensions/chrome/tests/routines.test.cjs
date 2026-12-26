"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const routines = require("../src/services/work/routines.cjs");

test("routine runs are normalized, bounded and newest first", () => {
    const log = routines.appendRoutineRun([], { taskId: "t1", taskName: "Daily   review", trigger: "schedule", status: "ok", startedAt: 2000, finishedAt: 2600, summary: "done", missed: 2 });
    assert.equal(log.length, 1);
    assert.equal(log[0].taskName, "Daily review");
    assert.equal(log[0].durationMs, 600);
    assert.equal(log[0].missed, 2);
    const withBad = routines.appendRoutineRun(log, { taskId: "", status: "ok", startedAt: 1 });
    assert.equal(withBad.length, 1);
    assert.equal(routines.normalizeRoutineRun(null), null);
    assert.equal(routines.normalizeRoutineRun({ taskId: "x", startedAt: -5 }), null);
});

test("routine log caps entries per task and in total", () => {
    let log = [];
    for (let i = 1; i <= 30; i += 1) log = routines.appendRoutineRun(log, { taskId: "a", status: "ok", startedAt: i * 1000 });
    for (let i = 1; i <= 90; i += 1) log = routines.appendRoutineRun(log, { taskId: "b", status: "ok", startedAt: 100000 + i * 1000 });
    assert.equal(log.filter((run) => run.taskId === "a").length, routines.ROUTINE_PER_TASK_MAX);
    assert.equal(log.length, routines.ROUTINE_PER_TASK_MAX * 2);
    assert.ok(log[0].startedAt > log[log.length - 1].startedAt);
    const pruned = routines.pruneRoutineLog(log, ["b"]);
    assert.equal(pruned.every((run) => run.taskId === "b"), true);
    const merged = routines.mergeRoutineLogs(log.slice(0, 3), log.slice(0, 5));
    assert.equal(merged.length, 5);
});

test("runsForTask and lastRunForTask return only that task's runs", () => {
    const log = [
        { taskId: "a", status: "ok", startedAt: 1000 },
        { taskId: "b", status: "ok", startedAt: 2000 },
        { taskId: "a", status: "failed", startedAt: 3000 },
    ];
    assert.deepEqual(routines.runsForTask(log, "a").map((run) => run.startedAt), [3000, 1000]);
    assert.equal(routines.runsForTask(log, "a", 1)[0].status, "failed");
    assert.equal(routines.lastRunForTask(log, "b").startedAt, 2000);
    assert.deepEqual(routines.runsForTask(log, "", 5), []);
});

test("missed runs count skipped whole intervals and ignore fresh runs", () => {
    const now = 10 * 86400e3;
    assert.equal(routines.detectMissedRuns({ finishedAt: now - 3600e3 }, 1440, now), 0);
    assert.equal(routines.detectMissedRuns({ finishedAt: now - 86400e3 }, 1440, now), 0);
    assert.equal(routines.detectMissedRuns({ finishedAt: now - 3 * 86400e3 }, 1440, now), 2);
    assert.equal(routines.detectMissedRuns(null, 1440, now), 0);
    assert.equal(routines.detectMissedRuns({ finishedAt: now - 9000e3 }, 0, now), 0);
});

test("one automatic retry only for a scheduled first failure of an enabled task", () => {
    const failed = { taskId: "a", trigger: "schedule", status: "failed", attempt: 1, errorKind: "error" };
    assert.equal(routines.shouldRetryRun({ enabled: true }, failed), true);
    assert.equal(routines.shouldRetryRun({ enabled: false }, failed), false);
    assert.equal(routines.shouldRetryRun({ enabled: true, paused: true }, failed), false);
    assert.equal(routines.shouldRetryRun({ enabled: true }, { ...failed, trigger: "manual" }), false);
    assert.equal(routines.shouldRetryRun({ enabled: true }, { ...failed, trigger: "retry" }), false);
    assert.equal(routines.shouldRetryRun({ enabled: true }, { ...failed, attempt: 2 }), false);
    assert.equal(routines.shouldRetryRun({ enabled: true }, { ...failed, status: "ok" }), false);
    assert.equal(routines.shouldRetryRun({ enabled: true }, { ...failed, errorKind: "confirmation" }), false);
    assert.equal(routines.shouldRetryRun({ enabled: true }, { ...failed, errorKind: "cancelled" }), false);
    assert.equal(routines.classifyFailureKind("Stopped: this needed your confirmation"), "confirmation");
    assert.equal(routines.classifyFailureKind("x", { aborted: true }), "cancelled");
    assert.equal(routines.classifyFailureKind("boom"), "error");
});

test("labels, duration and routine notice are short and safe", () => {
    assert.equal(routines.runStatusLabel({ status: "ok" }), "Done");
    assert.equal(routines.runStatusLabel({ status: "waiting" }), "Needs you");
    assert.equal(routines.runStatusLabel({ status: "weird" }), "Failed");
    assert.equal(routines.runTriggerLabel({ trigger: "retry" }), "Automatic retry");
    assert.equal(routines.runTriggerLabel({ trigger: "manual" }), "Run now");
    assert.equal(routines.formatDuration(400), "400 ms");
    assert.equal(routines.formatDuration(1500), "1.5s");
    assert.equal(routines.formatDuration(65000), "1m 05s");
    const notice = routines.routineNotice({ status: "ok", retryScheduled: true, missed: 2 });
    assert.match(notice, /Automatic retry in 5 minutes/);
    assert.match(notice, /2 scheduled runs were missed/);
    assert.equal(routines.routineNotice({ status: "ok", retryScheduled: false, missed: 0 }), null);
});
