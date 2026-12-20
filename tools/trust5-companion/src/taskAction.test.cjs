const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createServer } = require("./server");

const TOKEN = "a".repeat(64);

async function withServer(t, options = {}) {
    const server = createServer({
        token: TOKEN,
        extensionId: "abcdefghijklmnopabcdefghijklmnop",
        autoExecuteTasks: false,
        ...options,
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    return "http://127.0.0.1:" + server.address().port;
}

test("task action route attaches one confirmed allowlisted action and rejects unsafe input", async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-task-action-"));
    process.env.TRUST5_DATA_DIR = dir;
    const store = require("./store");
    t.after(async () => {
        await fs.rm(dir, { recursive: true, force: true });
        delete process.env.TRUST5_DATA_DIR;
    });
    const base = await withServer(t, { store });
    const headers = { Authorization: "Bearer " + TOKEN, "Content-Type": "application/json" };
    const queued = await fetch(base + "/v1/tasks", {
        method: "POST",
        headers,
        body: JSON.stringify({ id: "work_action_001", instruction: "Open Notepad" }),
    });
    assert.equal(queued.status, 202);
    const attach = (body) => fetch(base + "/v1/tasks/work_action_001/action", {
        method: "POST",
        headers,
        body: JSON.stringify(body),
    });
    assert.equal((await attach({ type: "desktop.open_app", app: "notepad" })).status, 400);
    assert.equal((await attach({ type: "desktop.shell", command: "calc", confirmed: true })).status, 400);
    const attached = await attach({ type: "desktop.open_app", app: "notepad", confirmed: true });
    assert.equal(attached.status, 200);
    assert.deepEqual((await attached.json()).task.action, { type: "desktop.open_app", app: "notepad", confirmed: true });
    assert.equal((await attach({ type: "desktop.lock_screen", confirmed: true })).status, 409);
    const missing = await fetch(base + "/v1/tasks/work_missing_001/action", {
        method: "POST",
        headers,
        body: JSON.stringify({ type: "desktop.lock_screen", confirmed: true }),
    });
    assert.equal(missing.status, 404);
    const claimed = await store.claimNextActionTask();
    assert.equal(claimed.id, "work_action_001");
    assert.equal(claimed.action.type, "desktop.open_app");
});

test("task action route accepts a validated plan of up to three steps and rejects unsafe plans", async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-task-plan-"));
    process.env.TRUST5_DATA_DIR = dir;
    const store = require("./store");
    t.after(async () => {
        await fs.rm(dir, { recursive: true, force: true });
        delete process.env.TRUST5_DATA_DIR;
    });
    const base = await withServer(t, { store });
    const headers = { Authorization: "Bearer " + TOKEN, "Content-Type": "application/json" };
    const queued = await fetch(base + "/v1/tasks", {
        method: "POST",
        headers,
        body: JSON.stringify({ id: "work_plan_001", instruction: "Open Notepad then Downloads" }),
    });
    assert.equal(queued.status, 202);
    const attach = (body) => fetch(base + "/v1/tasks/work_plan_001/action", {
        method: "POST",
        headers,
        body: JSON.stringify(body),
    });
    assert.equal((await attach({ steps: [] })).status, 400);
    assert.equal((await attach({ steps: [{ type: "desktop.open_app", app: "notepad", confirmed: true }], })).status, 200);
    const plan = { steps: [
        { type: "desktop.open_app", app: "notepad", confirmed: true },
        { type: "desktop.open_folder", folder: "downloads", confirmed: true },
    ] };
    const second = await attach(plan);
    assert.equal(second.status, 409);

    const another = await fetch(base + "/v1/tasks", {
        method: "POST",
        headers,
        body: JSON.stringify({ id: "work_plan_002", instruction: "Open Notepad then Downloads" }),
    });
    assert.equal(another.status, 202);
    const attachOther = (body) => fetch(base + "/v1/tasks/work_plan_002/action", {
        method: "POST",
        headers,
        body: JSON.stringify(body),
    });
    assert.equal((await attachOther({ steps: [
        { type: "desktop.open_app", app: "notepad" },
    ] })).status, 400);
    assert.equal((await attachOther({ steps: [
        { type: "desktop.open_app", app: "notepad", confirmed: true },
        { type: "desktop.open_app", app: "notepad", confirmed: true },
        { type: "desktop.open_app", app: "notepad", confirmed: true },
        { type: "desktop.open_app", app: "notepad", confirmed: true },
    ] })).status, 400);
    const attached = await attachOther(plan);
    assert.equal(attached.status, 200);
    const body = await attached.json();
    assert.equal(body.task.actions.length, 2);
    assert.equal(body.task.action, undefined);
    const firstClaimed = await store.claimNextActionTask();
    assert.equal(firstClaimed.id, "work_plan_001");
    await store.finishTask(firstClaimed.id, { ok: true });
    const claimed = await store.claimNextActionTask();
    assert.equal(claimed.id, "work_plan_002");
    assert.equal(claimed.actions[1].folder, "downloads");
});
