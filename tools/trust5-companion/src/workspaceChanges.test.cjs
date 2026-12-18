const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { getWorkspaces } = require("./workspace");
const { createWorkspaceChangeManager } = require("./workspaceChanges");

test("workspace edit history is bounded and retires a rolled-back proposal safely", async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-edit-cap-"));
    const backupDir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-edit-cap-backup-"));
    t.after(async () => {
        await fs.rm(root, { recursive: true, force: true });
        await fs.rm(backupDir, { recursive: true, force: true });
    });
    for (let index = 0; index < 21; index++) await fs.writeFile(path.join(root, "file-" + index + ".txt"), "original-" + index);
    const workspaces = await getWorkspaces({ roots: [root] });
    const manager = createWorkspaceChangeManager({ backupDir });
    const proposals = [];
    for (let index = 0; index < 20; index++) {
        proposals.push(await manager.propose(workspaces, "workspace-0", "file-" + index + ".txt", "updated-" + index));
    }
    await assert.rejects(() => manager.propose(workspaces, "workspace-0", "file-20.txt", "updated-20"), /history is full/);
    await manager.apply(workspaces, proposals[0].id);
    await manager.rollback(workspaces, proposals[0].id);
    const replacement = await manager.propose(workspaces, "workspace-0", "file-20.txt", "updated-20");
    assert.ok(replacement.id);
    const history = await manager.list();
    assert.equal(history.length, 20);
    assert.equal(history.some((item) => item.id === proposals[0].id), false);
});

test("multi-file apply creates backups and applies a reviewed workspace batch", async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-edit-batch-"));
    const backupDir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-edit-batch-backup-"));
    t.after(async () => {
        await fs.rm(root, { recursive: true, force: true });
        await fs.rm(backupDir, { recursive: true, force: true });
    });
    await fs.writeFile(path.join(root, "one.js"), "const one = 1;");
    await fs.writeFile(path.join(root, "two.js"), "const two = 2;");
    const workspaces = await getWorkspaces({ roots: [root] });
    const manager = createWorkspaceChangeManager({ backupDir });
    const first = await manager.propose(workspaces, "workspace-0", "one.js", "const one = 10;");
    const second = await manager.propose(workspaces, "workspace-0", "two.js", "const two = 20;");
    const result = await manager.applyBatch(workspaces, [first.id, second.id]);
    assert.equal(result.applied, true);
    assert.equal(result.count, 2);
    assert.equal(await fs.readFile(path.join(root, "one.js"), "utf8"), "const one = 10;");
    assert.equal(await fs.readFile(path.join(root, "two.js"), "utf8"), "const two = 20;");
    await manager.rollback(workspaces, first.id);
    await manager.rollback(workspaces, second.id);
    assert.equal(await fs.readFile(path.join(root, "one.js"), "utf8"), "const one = 1;");
    assert.equal(await fs.readFile(path.join(root, "two.js"), "utf8"), "const two = 2;");
});

test("multi-file apply rejects stale files before changing any file", async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-edit-batch-conflict-"));
    const backupDir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-edit-batch-conflict-backup-"));
    t.after(async () => {
        await fs.rm(root, { recursive: true, force: true });
        await fs.rm(backupDir, { recursive: true, force: true });
    });
    await fs.writeFile(path.join(root, "one.js"), "const one = 1;");
    await fs.writeFile(path.join(root, "two.js"), "const two = 2;");
    const workspaces = await getWorkspaces({ roots: [root] });
    const manager = createWorkspaceChangeManager({ backupDir });
    const first = await manager.propose(workspaces, "workspace-0", "one.js", "const one = 10;");
    const second = await manager.propose(workspaces, "workspace-0", "two.js", "const two = 20;");
    await fs.writeFile(path.join(root, "two.js"), "const two = 200;");
    await assert.rejects(() => manager.applyBatch(workspaces, [first.id, second.id]), /File changed after its preview/);
    assert.equal(await fs.readFile(path.join(root, "one.js"), "utf8"), "const one = 1;");
    assert.equal(await fs.readFile(path.join(root, "two.js"), "utf8"), "const two = 200;");
});

test("multi-file apply validates empty and duplicate batches", async (t) => {
    const backupDir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-edit-batch-validation-"));
    t.after(async () => { await fs.rm(backupDir, { recursive: true, force: true }); });
    const manager = createWorkspaceChangeManager({ backupDir });
    await assert.rejects(() => manager.applyBatch([], []), /between 2 and 10/);
    await assert.rejects(() => manager.applyBatch([], ["same", "same"]), /duplicate proposals/);
});
