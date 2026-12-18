const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createWorkspaceManager, isAllowedFile } = require("./workspaceManager.cjs");

async function fixture() {
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-workspace-"));
    const root = path.join(temp, "project"); const stateDir = path.join(temp, "companion-state");
    await fs.mkdir(path.join(root, "src"), { recursive: true });
    await fs.writeFile(path.join(root, "src", "app.js"), "const answer = 41;\nmodule.exports = answer;\n");
    await fs.writeFile(path.join(root, ".env"), "SECRET=never-read\n");
    return { temp, root, stateDir, cleanup: () => fs.rm(temp, { recursive: true, force: true }) };
}

test("workspace paths allow bounded code/text files and deny traversal, secrets, dependencies and binaries", () => {
    assert.equal(isAllowedFile("src/app.js"), true);
    for (const value of ["../outside.ts", "/etc/passwd.txt", "C:\\secret.ts", ".env", "config/.env.local", "node_modules/pkg/index.js", ".git/config", "image.png"]) assert.equal(isAllowedFile(value), false, value);
});

test("workspace proposal approval checks the base hash, creates a backup and supports guarded rollback", async () => {
    const f = await fixture();
    try {
        const manager = createWorkspaceManager({ root: f.root, stateDir: f.stateDir });
        assert.equal((await manager.load()).enabled, true);
        const proposal = await manager.propose("src/app.js", "const answer = 42;\nmodule.exports = answer;\n", "Fix the constant");
        assert.equal(proposal.status, "pending");
        const review = await manager.getProposal(proposal.id);
        assert.match(review.originalContent, /41/);
        assert.match(review.proposedContent, /42/);
        assert.match(review.baseSha256, /^[a-f0-9]{64}$/);
        assert.equal((await fs.readFile(path.join(f.root, "src", "app.js"), "utf8")).includes("42"), false);
        await manager.approve(proposal.id);
        assert.match(await fs.readFile(path.join(f.root, "src", "app.js"), "utf8"), /42/);
        assert.equal((await manager.getProposal(proposal.id)).status, "approved");
        await manager.rollback(proposal.id);
        assert.match(await fs.readFile(path.join(f.root, "src", "app.js"), "utf8"), /41/);
        assert.equal((await manager.getProposal(proposal.id)).status, "rolled-back");
        const reloaded = createWorkspaceManager({ root: f.root, stateDir: f.stateDir });
        await reloaded.load();
        assert.equal((await reloaded.listProposals())[0].status, "rolled-back");
    } finally { await f.cleanup(); }
});

test("workspace refuses stale proposals, symlink escapes, and rollback over later edits", async () => {
    const f = await fixture();
    const outside = path.join(f.temp, "outside"); await fs.mkdir(outside); await fs.writeFile(path.join(outside, "secret.ts"), "secret");
    try {
        await fs.symlink(outside, path.join(f.root, "linked"), "dir");
        const manager = createWorkspaceManager({ root: f.root, stateDir: f.stateDir }); await manager.load();
        await assert.rejects(manager.readFile("linked/secret.ts"), /Symbolic links/);
        const stale = await manager.propose("src/app.js", "module.exports = 'patch';\n", "stale test");
        await fs.writeFile(path.join(f.root, "src", "app.js"), "module.exports = 'user edit';\n");
        await assert.rejects(manager.approve(stale.id), /File changed since/);
        const fresh = await manager.propose("src/app.js", "module.exports = 'approved';\n", "fresh test");
        await manager.approve(fresh.id);
        await fs.writeFile(path.join(f.root, "src", "app.js"), "module.exports = 'later edit';\n");
        await assert.rejects(manager.rollback(fresh.id), /Refusing to overwrite/);
        await assert.rejects(manager.propose("../outside/secret.ts", "nope", "escape"), /outside the allowed project-file policy/);
        assert.match(await fs.readFile(path.join(outside, "secret.ts"), "utf8"), /secret/);
    } finally { await f.cleanup(); }
});

test("workspace is disabled unless an explicit existing project root is configured", async () => {
    assert.throws(() => createWorkspaceManager({ root: "", stateDir: "/tmp/state" }), /TRUST5_WORKSPACE_ROOT/);
    const f = await fixture();
    try { await assert.rejects(createWorkspaceManager({ root: path.join(f.root, "missing"), stateDir: f.stateDir }).load()); }
    finally { await f.cleanup(); }
});
