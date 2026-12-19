const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync, execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const CLI = path.join(__dirname, "cli.cjs");

function makeRepo() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-dev-"));
    const run = (args) => spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(run(["init", "-b", "main"]).status, 0, "git init failed");
    run(["config", "user.email", "test@example.com"]);
    run(["config", "user.name", "Trust5 Test"]);
    return dir;
}

function git(dir, args) {
    return spawnSync("git", args, { cwd: dir, encoding: "utf8" }).stdout.trim();
}

function gitOk(dir, args) {
    return spawnSync("git", args, { cwd: dir, encoding: "utf8" }).status === 0;
}

function runCli(dir, args) {
    return spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: "utf8" });
}

function write(dir, file, content) {
    const absolute = path.join(dir, file);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, content);
}

test("checkpoint captures edits, new files and deletions; rollback restores the snapshot and preserves pre-rollback work", () => {
    const dir = makeRepo();
    write(dir, "a.txt", "one\n");
    write(dir, "d.txt", "delete me\n");
    git(dir, ["add", "-A"]);
    assert.ok(gitOk(dir, ["commit", "-m", "base"]), "base commit failed");

    // Create the checkpoint state: edit a, add b, delete d.
    write(dir, "a.txt", "two\n");
    write(dir, "b.txt", "new file\n");
    fs.unlinkSync(path.join(dir, "d.txt"));
    const checkpoint = runCli(dir, ["checkpoint"]);
    assert.equal(checkpoint.status, 0, checkpoint.stderr);
    const id = (checkpoint.stdout.match(/Checkpoint created: (\S+)/) || [])[1];
    assert.ok(id, "checkpoint id missing: " + checkpoint.stdout);

    // Move ahead of the checkpoint.
    write(dir, "a.txt", "three\n");
    write(dir, "c.txt", "after checkpoint\n");

    // Refuse to roll back without --confirm.
    const refused = runCli(dir, ["rollback", "--to", id]);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /--confirm/);
    assert.equal(fs.readFileSync(path.join(dir, "a.txt"), "utf8"), "three\n", "refused rollback must not modify worktree");

    const rolled = runCli(dir, ["rollback", "--to", id, "--confirm"]);
    assert.equal(rolled.status, 0, rolled.stderr);
    assert.match(rolled.stdout, /Rolled back to/);
    assert.equal(fs.readFileSync(path.join(dir, "a.txt"), "utf8"), "two\n", "edited file restored to checkpoint");
    assert.ok(fs.existsSync(path.join(dir, "b.txt")), "added file restored");
    assert.equal(fs.readFileSync(path.join(dir, "b.txt"), "utf8"), "new file\n");
    assert.ok(!fs.existsSync(path.join(dir, "d.txt")), "deletion restored");
    assert.ok(fs.existsSync(path.join(dir, "c.txt")), "post-checkpoint untracked file is reported, not silently deleted");

    // Current work before rollback is preserved on a backup branch.
    const branches = git(dir, ["branch", "--list"]);
    assert.match(branches, /trust5\/pre-rollback-/, "backup branch missing");
    const backupBranch = branches.split("\n").map((s) => s.trim()).find((s) => s.startsWith("trust5/pre-rollback-"));
    assert.equal(git(dir, ["show", backupBranch + ":a.txt"]), "three", "pre-rollback edits not preserved on backup branch");
    assert.equal(git(dir, ["show", backupBranch + ":c.txt"]), "after checkpoint", "pre-rollback untracked file not preserved");

    // --clean also removes files created after the checkpoint.
    const cleaned = runCli(dir, ["rollback", "--to", id, "--confirm", "--clean"]);
    assert.equal(cleaned.status, 0, cleaned.stderr);
    assert.ok(!fs.existsSync(path.join(dir, "c.txt")), "--clean should remove post-checkpoint file");
    assert.equal(fs.readFileSync(path.join(dir, "a.txt"), "utf8"), "two\n");
    assert.equal(git(dir, ["rev-parse", "--abbrev-ref", "HEAD"]), "main", "rollback must return to the original branch");
});

test("history lists checkpoints and status reports clean/dirty state", () => {
    const dir = makeRepo();
    write(dir, "a.txt", "one\n");
    git(dir, ["add", "-A"]);
    assert.ok(gitOk(dir, ["commit", "-m", "base"]));
    const checkpoint = runCli(dir, ["checkpoint", "-m", "snapshot before edits"]);
    assert.equal(checkpoint.status, 0, checkpoint.stderr);
    const id = (checkpoint.stdout.match(/Checkpoint created: (\S+)/) || [])[1];
    assert.ok(id);

    write(dir, "a.txt", "changed\n");
    const status = runCli(dir, ["status"]);
    assert.equal(status.status, 0, status.stderr);
    assert.match(status.stdout, /1 unstaged/);
    assert.match(status.stdout, /checkpoints: 1/);

    const history = runCli(dir, ["history"]);
    assert.equal(history.status, 0, history.stderr);
    assert.match(history.stdout, new RegExp(id));
    assert.match(history.stdout, /snapshot before edits/);
});

test("package builds a zip from dist and prints a SHA256 that matches the file", () => {
    const dir = makeRepo();
    write(dir, "extensions/chrome/dist/manifest.json", JSON.stringify({ name: "Trust5 Test", version: "0.0.0" }));
    write(dir, "extensions/chrome/dist/content.js", "console.log(1);\n");
    git(dir, ["add", "-A"]);
    assert.ok(gitOk(dir, ["commit", "-m", "base"]));

    const out = path.join(dir, "out.zip");
    const packed = runCli(dir, ["package", "--project", "extensions/chrome", "--out", out]);
    assert.equal(packed.status, 0, packed.stderr);
    assert.ok(fs.existsSync(out), "zip not created");
    assert.match(packed.stdout, /SHA256:/);
    const printed = (packed.stdout.match(/SHA256:\s+([a-f0-9]{64})/) || [])[1];
    const crypto = require("node:crypto");
    const actual = crypto.createHash("sha256").update(fs.readFileSync(out)).digest("hex");
    assert.equal(printed, actual, "printed hash must match the zip");
    const listed = spawnSync("unzip", ["-l", out], { encoding: "utf8" }).stdout;
    assert.match(listed, /manifest\.json/);
    assert.match(listed, /content\.js/);
});

test("update apply installs a release zip with backup and rollback restores it", () => {
    const dir = makeRepo();
    const dist = path.join(dir, "extensions", "chrome", "dist");
    fs.mkdirSync(dist, { recursive: true });
    fs.writeFileSync(path.join(dist, "manifest.json"), JSON.stringify({ version: "0.1.0" }));
    fs.writeFileSync(path.join(dist, "background.bundle.js"), "old");
    git(dir, ["add", "-A"]);
    assert.ok(gitOk(dir, ["commit", "-m", "base"]));

    const stage = path.join(dir, "stage");
    fs.mkdirSync(stage, { recursive: true });
    fs.writeFileSync(path.join(stage, "manifest.json"), JSON.stringify({ version: "0.2.0" }));
    fs.writeFileSync(path.join(stage, "background.bundle.js"), "new");
    const zip = path.join(dir, "release.zip");
    execFileSync("zip", ["-r", "-X", "-q", zip, "."], { cwd: stage, stdio: "pipe" });

    const applied = runCli(dir, ["update", "apply", zip]);
    assert.equal(applied.status, 0, applied.stderr);
    assert.match(applied.stdout, /Update installed to v0\.2\.0/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dist, "manifest.json"), "utf8")).version, "0.2.0");
    assert.equal(fs.readFileSync(path.join(dist, "background.bundle.js"), "utf8"), "new");

    const rolled = runCli(dir, ["update", "rollback"]);
    assert.equal(rolled.status, 0, rolled.stderr);
    assert.match(rolled.stdout, /Rolled back to v0\.1\.0/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dist, "manifest.json"), "utf8")).version, "0.1.0");
    assert.equal(fs.readFileSync(path.join(dist, "background.bundle.js"), "utf8"), "old");

    // A broken release must fail, roll back automatically and leave the old build intact.
    const badStage = path.join(dir, "badstage");
    fs.mkdirSync(badStage, { recursive: true });
    fs.writeFileSync(path.join(badStage, "readme.txt"), "no manifest");
    const badZip = path.join(dir, "bad.zip");
    execFileSync("zip", ["-r", "-X", "-q", badZip, "."], { cwd: badStage, stdio: "pipe" });
    const failed = runCli(dir, ["update", "apply", badZip]);
    assert.notEqual(failed.status, 0);
    assert.match(`${failed.stdout}\n${failed.stderr}`, /FAIL\] install/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dist, "manifest.json"), "utf8")).version, "0.1.0", "broken release must roll back to the previous build");
});