const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

test("persistent queue claims, completes and retries tasks", async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-worker-"));
    process.env.TRUST5_DATA_DIR = dir;
    delete require.cache[require.resolve("./store")];
    const store = require("./store");
    t.after(async () => { delete process.env.TRUST5_DATA_DIR; await fs.rm(dir, { recursive: true, force: true }); });
    await store.addTask({ id: "work_worker_01", instruction: "Write a summary" });
    const claimed = await store.claimNextTask();
    assert.equal(claimed.status, "running");
    assert.equal(claimed.attempts, 1);
    const completed = await store.finishTask(claimed.id, "Summary ready");
    assert.equal(completed.status, "completed");
    assert.equal(completed.result, "Summary ready");
    assert.equal(await store.claimNextTask(), null);
});

test("interrupted running tasks are returned to the queue after restart", async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-recovery-"));
    process.env.TRUST5_DATA_DIR = dir;
    delete require.cache[require.resolve("./store")];
    const store = require("./store");
    t.after(async () => { delete process.env.TRUST5_DATA_DIR; await fs.rm(dir, { recursive: true, force: true }); });
    await store.addTask({ id: "work_recover_01", instruction: "Continue after restart" });
    await store.claimNextTask();
    assert.equal(await store.recoverInterruptedTasks(), 1);
    const recovered = (await store.listTasks())[0];
    assert.equal(recovered.status, "queued");
    assert.match(recovered.lastError, /restarted/);
    assert.ok(recovered.logs.some((entry) => entry.event === "recovered-after-restart"));
});


test("a task claimed just before stopping can be released without consuming a retry", async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-release-"));
    process.env.TRUST5_DATA_DIR = dir;
    delete require.cache[require.resolve("./store")];
    const store = require("./store");
    t.after(async () => { delete process.env.TRUST5_DATA_DIR; await fs.rm(dir, { recursive: true, force: true }); });
    await store.addTask({ id: "work_release_01", instruction: "Wait for worker" });
    const claimed = await store.claimNextTask();
    const released = await store.releaseClaimedTask(claimed.id);
    assert.equal(released.status, "queued");
    assert.equal(released.attempts, 0);
});

test("persistent queue preserves build execution mode", async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-build-mode-"));
    process.env.TRUST5_DATA_DIR = dir;
    delete require.cache[require.resolve("./store")];
    const store = require("./store");
    t.after(async () => { delete process.env.TRUST5_DATA_DIR; await fs.rm(dir, { recursive: true, force: true }); });
    const build = await store.addTask({ id: "work_build_01", instruction: "Fix the build", mode: "build" });
    assert.equal(build.mode, "build");
});
test("persistent queue validates and preserves swarm execution mode", async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-swarm-"));
    process.env.TRUST5_DATA_DIR = dir;
    delete require.cache[require.resolve("./store")];
    const store = require("./store");
    t.after(async () => { delete process.env.TRUST5_DATA_DIR; await fs.rm(dir, { recursive: true, force: true }); });
    const swarm = await store.addTask({ id: "work_swarm_01", instruction: "Plan a release", mode: "swarm", projectId: "project-trust5" });
    const plain = await store.addTask({ id: "work_plain_01", instruction: "Write a summary", mode: "unknown" });
    assert.equal(swarm.mode, "swarm");
    assert.equal(swarm.projectId, "project-trust5");
    assert.equal(plain.mode, "text");
});

test("task checkpoints persist across Companion restart recovery", async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-checkpoint-"));
    process.env.TRUST5_DATA_DIR = dir;
    delete require.cache[require.resolve("./store")];
    const store = require("./store");
    t.after(async () => { delete process.env.TRUST5_DATA_DIR; await fs.rm(dir, { recursive: true, force: true }); });
    await store.addTask({ id: "work_checkpoint_01", instruction: "Inspect then repair" });
    const claimed = await store.claimNextTask();
    const saved = await store.checkpointTask(claimed.id, "Read package.json; tests are next.", 45);
    assert.equal(saved.progress, 45);
    assert.equal(saved.checkpoint, "Read package.json; tests are next.");
    assert.equal(await store.recoverInterruptedTasks(), 1);
    const recovered = (await store.listTasks())[0];
    assert.equal(recovered.status, "queued");
    assert.equal(recovered.checkpoint, "Read package.json; tests are next.");
    const resumed = await store.claimNextTask();
    assert.equal(resumed.checkpoint, "Read package.json; tests are next.");
});

test("task checkpoints ignore tasks that are no longer running and cap saved notes", async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-checkpoint-guard-"));
    process.env.TRUST5_DATA_DIR = dir;
    delete require.cache[require.resolve("./store")];
    const store = require("./store");
    t.after(async () => { delete process.env.TRUST5_DATA_DIR; await fs.rm(dir, { recursive: true, force: true }); });
    await store.addTask({ id: "work_checkpoint_02", instruction: "Finish quickly" });
    const claimed = await store.claimNextTask();
    const saved = await store.checkpointTask(claimed.id, "x".repeat(7000), 140);
    assert.equal(saved.checkpoint.length, 6000);
    assert.equal(saved.progress, 95);
    await store.finishTask(claimed.id, "Done");
    assert.equal(await store.checkpointTask(claimed.id, "late checkpoint", 80), null);
});
