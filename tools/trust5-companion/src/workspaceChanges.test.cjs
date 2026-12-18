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
