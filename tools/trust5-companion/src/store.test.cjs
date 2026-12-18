const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

test("companion queue persists tasks and handles idempotent submissions", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-companion-"));
    process.env.TRUST5_DATA_DIR = dir;
    const store = require("./store");
    try {
        const input = { id: "work_test_001", instruction: "Build a feature", priority: 4, workspaceId: "workspace-0" };
        const first = await store.addTask(input);
        const second = await store.addTask(input);
        assert.equal(first.id, second.id);
        assert.equal(first.workspaceId, "workspace-0");
        assert.equal((await store.listTasks()).length, 1);
        assert.equal((await store.listTasks())[0].status, "queued");
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
        delete process.env.TRUST5_DATA_DIR;
    }
});

test("companion pause, resume, cancel and stop-all transitions are bounded", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-companion-"));
    process.env.TRUST5_DATA_DIR = dir;
    const store = require("./store");
    try {
        await store.addTask({ id: "work_test_002", instruction: "Task A" });
        assert.equal((await store.changeTask("work_test_002", "pause")).status, "paused");
        assert.equal((await store.changeTask("work_test_002", "resume")).status, "queued");
        assert.equal(await store.stopAll(), 1);
        assert.equal((await store.listTasks())[0].status, "paused");
        assert.equal((await store.changeTask("work_test_002", "cancel")).status, "cancelled");
        await assert.rejects(() => store.changeTask("work_test_002", "resume"), /Invalid task state/);
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
        delete process.env.TRUST5_DATA_DIR;
    }
});

test("companion rejects invalid tasks and preserves unreadable queue files", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-companion-"));
    process.env.TRUST5_DATA_DIR = dir;
    const store = require("./store");
    try {
        await assert.rejects(() => store.addTask({ id: "bad", instruction: "" }), /Invalid task/);
        await fs.writeFile(path.join(dir, "queue.json"), "{broken", "utf8");
        await assert.rejects(() => store.listTasks(), /unreadable/);
        assert.equal(await fs.readFile(path.join(dir, "queue.json"), "utf8"), "{broken");
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
        delete process.env.TRUST5_DATA_DIR;
    }
});
