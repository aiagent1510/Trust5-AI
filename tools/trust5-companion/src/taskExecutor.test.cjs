const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createTaskExecutor } = require("./taskExecutor");

function memoryStore(initialTasks = []) {
    let tasks = initialTasks.map((task) => ({ ...task }));
    return {
        tasks: () => tasks,
        claimNextActionTask: async () => {
            const next = tasks.find((task) => task.status === "queued" && (task.action || (Array.isArray(task.actions) && task.actions.length)));
            if (!next) return null;
            const running = { ...next, status: "running", attempts: next.attempts + 1 };
            tasks = tasks.map((task) => task.id === next.id ? running : task);
            return running;
        },
        finishTask: async (id, result) => {
            tasks = tasks.map((task) => task.id === id ? { ...task, status: "completed", result } : task);
            return tasks.find((task) => task.id === id);
        },
        failTask: async (id, message) => {
            tasks = tasks.map((task) => task.id === id ? { ...task, status: "failed", lastError: message } : task);
            return tasks.find((task) => task.id === id);
        },
    };
}

test("task executor runs only structured action tasks and persists results", async () => {
    const store = memoryStore([
        { id: "work_free_text", status: "queued", attempts: 0, action: null },
        { id: "work_open_url", status: "queued", attempts: 0, action: { type: "desktop.open_url", url: "https://example.com", confirmed: true } },
    ]);
    const called = [];
    const executor = createTaskExecutor({
        store,
        actions: { execute: async (action) => { called.push(action); return { opened: true }; } },
    });
    const outcome = await executor.runOnce();
    assert.equal(outcome.taskId, "work_open_url");
    assert.equal(outcome.status, "completed");
    assert.equal(called.length, 1);
    assert.equal(store.tasks()[0].status, "queued");
    assert.equal(store.tasks()[1].status, "completed");
    assert.deepEqual(store.tasks()[1].result, { opened: true });
});

test("task executor records action failures without crashing the queue", async () => {
    const store = memoryStore([
        { id: "work_bad", status: "queued", attempts: 0, action: { type: "desktop.open_url" } },
    ]);
    const executor = createTaskExecutor({
        store,
        actions: { execute: async () => { throw new Error("window not found"); } },
    });
    const outcome = await executor.runOnce();
    assert.equal(outcome.status, "failed");
    assert.equal(store.tasks()[0].status, "failed");
    assert.equal(store.tasks()[0].lastError, "window not found");
});

test("task executor runs a multi-step plan in order and stops at the first failure", async () => {
    const store = memoryStore([
        {
            id: "work_plan_ok",
            status: "queued",
            attempts: 0,
            actions: [
                { type: "desktop.open_app", app: "notepad", confirmed: true },
                { type: "desktop.open_folder", folder: "downloads", confirmed: true },
            ],
        },
    ]);
    const called = [];
    const executor = createTaskExecutor({
        store,
        actions: { execute: async (action) => { called.push(action.type); return { ok: true }; } },
    });
    const outcome = await executor.runOnce();
    assert.equal(outcome.status, "completed");
    assert.deepEqual(called, ["desktop.open_app", "desktop.open_folder"]);
    assert.equal(store.tasks()[0].result.steps.length, 2);
    assert.equal(store.tasks()[0].result.steps[1].type, "desktop.open_folder");

    const failingStore = memoryStore([
        {
            id: "work_plan_fail",
            status: "queued",
            attempts: 0,
            actions: [
                { type: "desktop.open_app", app: "notepad", confirmed: true },
                { type: "desktop.focus_window", pid: 99, confirmed: true },
                { type: "desktop.lock_screen", confirmed: true },
            ],
        },
    ]);
    const failCalls = [];
    const failing = createTaskExecutor({
        store: failingStore,
        actions: { execute: async (action) => {
            failCalls.push(action.type);
            if (action.type === "desktop.focus_window") throw new Error("No matching window was found.");
            return { ok: true };
        } },
    });
    const failed = await failing.runOnce();
    assert.equal(failed.status, "failed");
    assert.equal(failingStore.tasks()[0].status, "failed");
    assert.match(failingStore.tasks()[0].lastError, /^Step 2 of 3 \(desktop\.focus_window\) failed: No matching window was found\.$/);
    assert.deepEqual(failCalls, ["desktop.open_app", "desktop.focus_window"]);
});

test("store claims action tasks in priority order and stores bounded results", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-executor-"));
    process.env.TRUST5_DATA_DIR = dir;
    const store = require("./store");
    try {
        const base = { instruction: "Open a page", status: "queued" };
        await store.addTask({ ...base, id: "work_low_001", priority: 1, action: { type: "desktop.open_url", url: "https://example.com", confirmed: true } });
        await store.addTask({ ...base, id: "work_high_001", priority: 5, action: { type: "desktop.open_app", app: "notepad", confirmed: true } });
        await store.addTask({ ...base, id: "work_text_001", priority: 5 });
        const claimed = await store.claimNextActionTask();
        assert.equal(claimed.id, "work_high_001");
        assert.equal(claimed.status, "running");
        assert.equal(claimed.attempts, 1);
        const done = await store.finishTask(claimed.id, { launched: true });
        assert.equal(done.status, "completed");
        assert.equal(done.progress, 100);
        const next = await store.claimNextActionTask();
        assert.equal(next.id, "work_low_001");
        const failed = await store.failTask(next.id, "Desktop action failed: test");
        assert.equal(failed.status, "failed");
        assert.equal(failed.lastError, "Desktop action failed: test");
        const remaining = await store.claimNextActionTask();
        assert.equal(remaining, null);
        await assert.rejects(() => store.addTask({ ...base, id: "work_bad_action", action: { type: "desktop.shell" } }), /Unsupported desktop action|Invalid desktop action|Invalid task/);
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
        delete process.env.TRUST5_DATA_DIR;
    }
});
