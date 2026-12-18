const test = require("node:test");
const assert = require("node:assert/strict");
const { createWorkTask, transitionWorkTask, normalizeWorkQueue } = require("../src/services/work/workQueueUtils.cjs");

test("work task creation validates instructions and applies bounded defaults", () => {
    const task = createWorkTask("  Review the Trust5 extension  ", { id: "task-1", now: 100, priority: 9, maxAttempts: 99 });
    assert.equal(task.instruction, "Review the Trust5 extension");
    assert.equal(task.id, "task-1");
    assert.equal(task.status, "queued");
    const projectTask = createWorkTask("Project task", { projectId: "trust5-project" });
    assert.equal(projectTask.projectId, "trust5-project");
    assert.equal(task.priority, 5);
    assert.equal(task.maxAttempts, 5);
    assert.equal(task.createdAt, 100);
    assert.throws(() => createWorkTask("  "), /needs an instruction/);
    assert.throws(() => createWorkTask("x".repeat(12001)), /12,000/);
});

test("work task transitions enforce the state machine and timestamps", () => {
    const queued = createWorkTask("Run regression tests", { id: "task-2", now: 10 });
    const running = transitionWorkTask(queued, "running", { now: 20 });
    assert.equal(running.attempts, 1);
    assert.equal(running.startedAt, 20);
    const paused = transitionWorkTask(running, "paused", { now: 30 });
    assert.equal(paused.status, "paused");
    const resumed = transitionWorkTask(paused, "queued", { now: 40 });
    assert.equal(resumed.status, "queued");
    assert.throws(() => transitionWorkTask(resumed, "completed"), /Cannot change/);
    const startedAgain = transitionWorkTask(resumed, "running", { now: 50 });
    const completed = transitionWorkTask(startedAgain, "completed", { now: 60 });
    assert.equal(completed.progress, 100);
    assert.equal(completed.completedAt, 60);
    assert.throws(() => transitionWorkTask(completed, "queued"), /Cannot change/);
});

test("failed tasks retain an error and can be requeued", () => {
    const running = transitionWorkTask(createWorkTask("Build extension", { now: 1 }), "running", { now: 2 });
    const failed = transitionWorkTask(running, "failed", { now: 3, error: "Build failed" });
    assert.equal(failed.lastError, "Build failed");
    assert.equal(transitionWorkTask(failed, "queued", { now: 4 }).status, "queued");
});

test("work task retry limit prevents starting beyond the configured attempts", () => {
    const first = transitionWorkTask(createWorkTask("Limited retry", { maxAttempts: 1, now: 1 }), "running", { now: 2 });
    const failed = transitionWorkTask(first, "failed", { now: 3, error: "Temporary failure" });
    const queued = transitionWorkTask(failed, "queued", { now: 4 });
    assert.throws(() => transitionWorkTask(queued, "running", { now: 5 }), /maximum retry limit/);
});

test("queue normalization rejects malformed entries and bounds history", () => {
    assert.deepEqual(normalizeWorkQueue(null), []);
    const tasks = Array.from({ length: 105 }, (_, index) => createWorkTask("Task " + index, { id: "id-" + index }));
    const normalized = normalizeWorkQueue([...tasks, { id: 1, status: "unknown" }]);
    assert.equal(normalized.length, 100);
    assert.equal(normalized[0].id, "id-5");
});
