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

test("project history shares only completed results from the selected project", () => {
    const { buildProjectHistoryContext } = require("../src/services/work/workQueueUtils.cjs");
    const tasks = [
        { projectId: "p1", status: "completed", instruction: "Build API", result: "API built", completedAt: 10 },
        { projectId: "p2", status: "completed", instruction: "Other project", result: "Private unrelated result", completedAt: 30 },
        { projectId: "p1", status: "running", instruction: "Current task", result: "Should not appear", completedAt: 40 },
        { projectId: "p1", status: "completed", instruction: "Write tests", result: "All tests passed", completedAt: 20 },
    ];
    const context = buildProjectHistoryContext(tasks, "p1");
    assert.match(context, /Build API/);
    assert.match(context, /All tests passed/);
    assert.doesNotMatch(context, /Other project|Private unrelated|Should not appear/);
    assert.ok(context.indexOf("Build API") < context.indexOf("Write tests"));
    assert.equal(buildProjectHistoryContext(tasks, "missing"), "");
});

test("project history redacts credential-like values and respects its size limit", () => {
    const { buildProjectHistoryContext } = require("../src/services/work/workQueueUtils.cjs");
    const tasks = [{
        projectId: "p1", status: "completed", completedAt: 1,
        instruction: "Use api_key=super-secret-value and Authorization: Bearer live-token-value",
        result: "Done sk-12345678901234567890, sk_live_12345678901234567890, xoxb-12345678901234567890 and https://example.test/?token=abc123",
    }];
    const context = buildProjectHistoryContext(tasks, "p1", { maxChars: 1000 });
    assert.match(context, /REDACTED/);
    assert.doesNotMatch(context, /super-secret-value|live-token-value|sk-12345678901234567890|sk_live_12345678901234567890|xoxb-12345678901234567890|token=abc123/);
    assert.ok(context.length <= 1100);
});

test("work queue preserves build mode", () => {
    const build = createWorkTask("Repair the project", { mode: "build" });
    assert.equal(build.mode, "build");
});
