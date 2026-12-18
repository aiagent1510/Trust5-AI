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

test("new-file proposals are staged without writes, never overwrite, and can be safely rolled back", async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-new-file-"));
    const backupDir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-new-file-backup-"));
    t.after(async () => { await fs.rm(root, { recursive: true, force: true }); await fs.rm(backupDir, { recursive: true, force: true }); });
    await fs.mkdir(path.join(root, "src"));
    await fs.writeFile(path.join(root, "src", "existing.js"), "keep me");
    const workspaces = await getWorkspaces({ roots: [root] });
    const manager = createWorkspaceChangeManager({ backupDir });
    const proposal = await manager.proposeNew(workspaces, "workspace-0", "src/newFeature.js", "export const feature = true;\\n");
    assert.equal(proposal.isNewFile, true);
    assert.equal(await fs.stat(path.join(root, "src", "newFeature.js")).then(() => true, () => false), false);
    await assert.rejects(() => manager.proposeNew(workspaces, "workspace-0", "src/existing.js", "overwrite"), /already exists/);
    await assert.rejects(() => manager.proposeNew(workspaces, "workspace-0", "../outside.js", "escape"), /inside the selected workspace/);
    await assert.rejects(() => manager.proposeNew(workspaces, "workspace-0", "src/.env", "secret"), /supported, non-sensitive/);
    await manager.apply(workspaces, proposal.id);
    assert.equal(await fs.readFile(path.join(root, "src", "newFeature.js"), "utf8"), "export const feature = true;\\n");
    await manager.rollback(workspaces, proposal.id);
    await assert.rejects(() => fs.stat(path.join(root, "src", "newFeature.js")), { code: "ENOENT" });
    assert.equal(await fs.readFile(path.join(root, "src", "existing.js"), "utf8"), "keep me");
});

test("new-file rollback refuses to remove content changed after approval", async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-new-file-conflict-"));
    const backupDir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-new-file-conflict-backup-"));
    t.after(async () => { await fs.rm(root, { recursive: true, force: true }); await fs.rm(backupDir, { recursive: true, force: true }); });
    const workspaces = await getWorkspaces({ roots: [root] });
    const manager = createWorkspaceChangeManager({ backupDir });
    const proposal = await manager.proposeNew(workspaces, "workspace-0", "generated.md", "Trust5 version");
    await manager.apply(workspaces, proposal.id);
    await fs.writeFile(path.join(root, "generated.md"), "user changed this");
    await assert.rejects(() => manager.rollback(workspaces, proposal.id), /changed since the edit/);
    assert.equal(await fs.readFile(path.join(root, "generated.md"), "utf8"), "user changed this");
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

test("reviewed batch can safely create a new file alongside editing one and rollback both", async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-new-batch-"));
    const backupDir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-new-batch-backup-"));
    t.after(async () => { await fs.rm(root, { recursive: true, force: true }); await fs.rm(backupDir, { recursive: true, force: true }); });
    await fs.mkdir(path.join(root, "src"));
    await fs.writeFile(path.join(root, "src", "existing.js"), "old");
    const workspaces = await getWorkspaces({ roots: [root] });
    const manager = createWorkspaceChangeManager({ backupDir });
    const edit = await manager.propose(workspaces, "workspace-0", "src/existing.js", "updated");
    const create = await manager.proposeNew(workspaces, "workspace-0", "src/new.js", "new content");
    const applied = await manager.applyBatch(workspaces, [edit.id, create.id]);
    assert.equal(applied.count, 2);
    await manager.rollback(workspaces, create.id);
    await manager.rollback(workspaces, edit.id);
    assert.equal(await fs.readFile(path.join(root, "src", "existing.js"), "utf8"), "old");
    await assert.rejects(() => fs.stat(path.join(root, "src", "new.js")), { code: "ENOENT" });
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
