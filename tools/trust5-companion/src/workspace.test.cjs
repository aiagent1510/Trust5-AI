const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { getWorkspaces, listWorkspaceFiles, readWorkspaceFile, launchApprovedApp } = require("./workspace");

test("workspace listing is scoped, hides secrets and reads allowed text files", async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-workspace-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    await fs.mkdir(path.join(root, "src"));
    await fs.writeFile(path.join(root, "src", "index.js"), "export const ok = true;");
    await fs.writeFile(path.join(root, ".env"), "SECRET=hidden");
    await fs.writeFile(path.join(root, "id_rsa"), "private key");
    await fs.writeFile(path.join(root, "photo.png"), "binary");
    const workspaces = await getWorkspaces({ roots: [root] });
    assert.equal(workspaces.length, 1);
    const entries = await listWorkspaceFiles(workspaces, workspaces[0].id);
    assert.deepEqual(entries.map((item) => item.name), ["src", "id_rsa", "photo.png"].filter((name) => name === "src"));
    const file = await readWorkspaceFile(workspaces, workspaces[0].id, "src/index.js");
    assert.equal(file.content, "export const ok = true;");
    await assert.rejects(() => readWorkspaceFile(workspaces, workspaces[0].id, ".env"), /excluded/);
    await assert.rejects(() => readWorkspaceFile(workspaces, workspaces[0].id, "../outside.txt"), /inside/);
});

test("workspace access rejects symlink escapes", async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-root-"));
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-outside-"));
    t.after(async () => { await fs.rm(root, { recursive: true, force: true }); await fs.rm(outside, { recursive: true, force: true }); });
    await fs.writeFile(path.join(outside, "private.txt"), "secret");
    await fs.symlink(outside, path.join(root, "linked"), "junction");
    const workspaces = await getWorkspaces({ roots: [root] });
    await assert.rejects(() => listWorkspaceFiles(workspaces, workspaces[0].id, "linked"), /Symbolic links/);
});

test("desktop launch accepts only named allowlisted applications", async () => {
    let launched = "";
    await launchApprovedApp("notepad", { spawn: (exe, args, opts) => {
        launched = exe;
        assert.deepEqual(args, []);
        assert.equal(opts.shell, false);
        const child = new EventEmitter();
        child.unref = () => {};
        process.nextTick(() => child.emit("spawn"));
        return child;
    }});
    assert.equal(launched, "notepad.exe");
    await assert.rejects(() => launchApprovedApp("powershell", { spawn: () => { throw new Error("must not run"); } }), /approved launch list/);
});

test("maintenance runner only runs approved npm checks and redacts secrets", async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-maintenance-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "node --test", build: "webpack" } }));
    const workspaces = await getWorkspaces({ roots: [root] });
    const { runWorkspaceCheck } = require("./workspace");
    let invocation;
    const result = await runWorkspaceCheck(workspaces, workspaces[0].id, "tests", {
        platform: "linux",
        spawn: (exe, args, options) => {
            invocation = { exe, args, cwd: options.cwd, shell: options.shell };
            const child = new EventEmitter();
            child.stdout = new EventEmitter();
            child.stderr = new EventEmitter();
            child.kill = () => {};
            process.nextTick(() => {
                child.stdout.emit("data", "Tests passed\\nTOKEN=supersecretvalue\\n");
                child.emit("close", 0);
            });
            return child;
        }
    });
    assert.equal(invocation.exe, "npm");
    assert.deepEqual(invocation.args, ["test"]);
    assert.equal(path.basename(invocation.cwd), path.basename(root));
    assert.equal(invocation.shell, false);
    assert.equal(result.success, true);
    assert.match(result.output, /Tests passed/);
    assert.doesNotMatch(result.output, /supersecretvalue/);
    await assert.rejects(() => runWorkspaceCheck(workspaces, workspaces[0].id, "powershell"), /Only the tests, build and audit/);
});
