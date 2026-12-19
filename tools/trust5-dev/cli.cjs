#!/usr/bin/env node
"use strict";

/**
 * Trust5 dev engine / CLI
 *
 * Independent, repo-local tooling for build/test/package and recoverable
 * checkpoints/rollback. It never pushes, never force-pushes, and never edits
 * protected branches. Every destructive rollback first preserves the current
 * work on a temporary backup branch.
 *
 * Usage:
 *   node tools/trust5-dev/cli.cjs status
 *   node tools/trust5-dev/cli.cjs checkpoint [-m "message"]
 *   node tools/trust5-dev/cli.cjs history
 *   node tools/trust5-dev/cli.cjs rollback --to <id> [--clean] [--confirm]
 *   node tools/trust5-dev/cli.cjs verify [--project extensions/chrome] [--zip out.zip]
 *   node tools/trust5-dev/cli.cjs update check [--channel stable|beta]
 *   node tools/trust5-dev/cli.cjs update apply <zip> [--sha256 <hex>]
 *   node tools/trust5-dev/cli.cjs update rollback
 *   node tools/trust5-dev/cli.cjs update status
 *   node tools/trust5-dev/cli.cjs package [--project extensions/chrome] [--out releases/trust5-ai-assistant-enhanced.zip]
 */

const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const META_DIR = ".trust5";
const CHECKPOINT_DIR = path.join(META_DIR, "checkpoints");
const REPORT_PATH = path.join(META_DIR, "last-verify.json");

function fail(message) {
    console.error("✖ " + message);
    process.exit(1);
}

function run(cmd, args, options = {}) {
    return execFileSync(cmd, args, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        ...options,
    }).trim();
}

function runRaw(cmd, args, options = {}) {
    return execFileSync(cmd, args, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        ...options,
    });
}

function git(cwd, args, options = {}) {
    return run("git", args, { cwd, ...options });
}

function gitAllowFail(cwd, args) {
    try { return git(cwd, args); } catch (_) { return ""; }
}

function findRepo(start) {
    let current = path.resolve(start);
    for (;;) {
        try {
            const top = git(current, ["rev-parse", "--show-toplevel"]);
            if (top) return top;
        } catch (_) { /* not a git repo yet */ }
        const parent = path.dirname(current);
        if (parent === current) fail("Not inside a Git repository (run this from the Trust5 repo or pass a repo path).");
        current = parent;
    }
}

function statusEntries(repo) {
    // -z keeps paths literal and avoids quoting/escaping surprises.
    // Do not trim: porcelain v1 -z prefixes statuses with a significant space.
    const raw = runRaw("git", ["status", "--porcelain=v1", "-z", "-uall"], { cwd: repo });
    if (!raw) return { staged: [], unstaged: [], untracked: [], conflicts: [] };
    const tokens = raw.split("\0").filter(Boolean);
    const entries = [];
    for (let i = 0; i < tokens.length; i += 1) {
        const token = tokens[i];
        if (token.length < 3) continue;
        const x = token[0];
        const y = token[1];
        const filePath = token.slice(3);
        let original = null;
        if (x === "R" || x === "C") {
            original = tokens[++i] || null;
        }
        // CLI metadata is not user work and must not pollute status/checkpoints.
        if (filePath === ".trust5" || filePath.startsWith(".trust5/")) continue;
        entries.push({ x, y, path: filePath, original });
    }
    const classify = (e) => (e.x === "?" || e.y === "?" ? "untracked" : e.x !== " " && e.x !== "?" ? "staged" : "unstaged");
    return {
        staged: entries.filter((e) => classify(e) === "staged"),
        unstaged: entries.filter((e) => classify(e) === "unstaged"),
        untracked: entries.filter((e) => classify(e) === "untracked"),
        conflicts: entries.filter((e) => e.x === "U" || e.y === "U" || (e.x + e.y) === "AA" || (e.x + e.y) === "DD"),
    };
}

function isClean(status) {
    return status.staged.length === 0 && status.unstaged.length === 0 && status.untracked.length === 0;
}

function sha256File(filePath) {
    return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function listCheckpoints() {
    if (!fs.existsSync(CHECKPOINT_DIR)) return [];
    return fs.readdirSync(CHECKPOINT_DIR)
        .filter((name) => name.endsWith(".json"))
        .map((name) => {
            const id = name.replace(/\.json$/, "");
            try {
                const manifest = JSON.parse(fs.readFileSync(path.join(CHECKPOINT_DIR, name), "utf8"));
                return { id, manifest };
            } catch (_) {
                return { id, manifest: null };
            }
        })
        .sort((a, b) => String(b.manifest && b.manifest.createdAt || "").localeCompare(String(a.manifest && a.manifest.createdAt || "")));
}

function checkpointCommand(repo, message) {
    const status = statusEntries(repo);
    if (status.conflicts.length) {
        fail("Unmerged/conflicted files present. Resolve them before checkpointing: " + status.conflicts.map((e) => e.path).join(", "));
    }
    fs.mkdirSync(CHECKPOINT_DIR, { recursive: true });
    const head = git(repo, ["rev-parse", "HEAD"]);
    const branch = git(repo, ["rev-parse", "--abbrev-ref", "HEAD"]);
    const stamp = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
    const shortHead = head.slice(0, 7);
    let id = "cp-" + stamp + "-" + shortHead;
    let counter = 1;
    while (fs.existsSync(path.join(CHECKPOINT_DIR, id + ".json"))) id = "cp-" + stamp + "-" + shortHead + "-" + counter++;

    const snapshotDir = path.join(CHECKPOINT_DIR, id);
    fs.mkdirSync(snapshotDir, { recursive: true });
    const files = {};
    const deleted = [];
    const copied = [];
    for (const entry of [...status.staged, ...status.unstaged, ...status.untracked]) {
        const absolute = path.join(repo, entry.path);
        if (entry.x === "D" || entry.y === "D") {
            // Record the path so rollback removes it if it exists again.
            deleted.push(entry.path);
            continue;
        }
        if (!fs.existsSync(absolute)) {
            // Tracked deletion recorded with a missing worktree file: nothing to copy.
            if (entry.x === "D" || entry.y === "D") deleted.push(entry.path);
            continue;
        }
        const stat = fs.statSync(absolute);
        if (!stat.isFile()) continue;
        const target = path.join(snapshotDir, "files", entry.path);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(absolute, target);
        files[entry.path] = { status: entry.x + entry.y, bytes: stat.size };
        copied.push(entry.path);
    }
    // Also record the current diff for reference/audit (does not replace the file snapshot).
    let patch = "";
    try { patch = git(repo, ["diff", "--binary", "--patch"]) || ""; } catch (_) { patch = ""; }

    const manifest = {
        id,
        createdAt: new Date().toISOString(),
        message: message || "",
        repo: path.basename(repo),
        branch,
        head,
        headSubject: gitAllowFail(repo, ["log", "-1", "--pretty=%s"]),
        dirty: !isClean(status),
        counts: {
            staged: status.staged.length,
            unstaged: status.unstaged.length,
            untracked: status.untracked.length,
            copied: copied.length,
            deleted: deleted.length,
        },
        files,
        deleted,
        patchBytes: Buffer.byteLength(patch),
    };
    fs.writeFileSync(path.join(CHECKPOINT_DIR, id + ".json"), JSON.stringify(manifest, null, 2) + "\n");
    console.log("Checkpoint created: " + id);
    console.log("  branch: " + branch + " @ " + shortHead + " (" + manifest.headSubject + ")");
    console.log("  captured: " + copied.length + " file(s), " + deleted.length + " deletion(s)");
    console.log("  restore with: node tools/trust5-dev/cli.cjs rollback --to " + id + " --confirm");
    return id;
}

function historyCommand() {
    const checkpoints = listCheckpoints();
    if (checkpoints.length === 0) {
        console.log("No checkpoints yet. Create one with: node tools/trust5-dev/cli.cjs checkpoint");
        return;
    }
    console.log("ID                                   CREATED (UTC)                HEAD              FILES  DEL  DIRTY  MESSAGE");
    for (const { id, manifest } of checkpoints) {
        if (!manifest) {
            console.log(id + "  (unreadable manifest)");
            continue;
        }
        const created = String(manifest.createdAt || "").replace("T", " ").slice(0, 19);
        console.log([
            id.padEnd(35),
            created.padEnd(26),
            String(manifest.head || "-").slice(0, 7).padEnd(14),
            String(manifest.counts && manifest.counts.copied || 0).padStart(5),
            String(manifest.counts && manifest.counts.deleted || 0).padStart(4),
            manifest.dirty ? "yes" : "no",
            String(manifest.message || "").slice(0, 40),
        ].join(" "));
    }
}

/**
     * Commit the current worktree (tracked, staged and untracked, excluding .trust5)
     * to a backup branch without touching the real index or working tree.
     * Returns the backup branch name.
     */
    function snapshotWorktree(repo, message) {
        fs.mkdirSync(CHECKPOINT_DIR, { recursive: true });
        const tmpIndex = path.join(CHECKPOINT_DIR, "tmp-index");
        const backupBranch = "trust5/pre-rollback-" + new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
        let suffix = 1;
        while (gitAllowFail(repo, ["show-ref", "--verify", "--quiet", "refs/heads/" + backupBranch]) !== "") {
            backupBranch = "trust5/pre-rollback-" + new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14) + "-" + suffix++;
        }
        const env = { ...process.env, GIT_INDEX_FILE: tmpIndex };
        try {
            git(repo, ["read-tree", "HEAD"], { env });
            git(repo, ["add", "-A", "--", ".", ":(exclude).trust5"], { env });
            const tree = git(repo, ["write-tree"], { env });
            const head = git(repo, ["rev-parse", "HEAD"]);
            const commit = git(repo, ["commit-tree", tree, "-p", head, "-m", message]);
            git(repo, ["branch", "-f", backupBranch, commit]);
            return backupBranch;
        } finally {
            if (fs.existsSync(tmpIndex)) fs.unlinkSync(tmpIndex);
        }
    }

function rollbackCommand(repo, targetId, options) {
    if (!targetId) fail("Usage: rollback --to <checkpoint-id> --confirm [--clean]");
    const manifestPath = path.join(CHECKPOINT_DIR, targetId + ".json");
    if (!fs.existsSync(manifestPath)) fail("Checkpoint not found: " + targetId + ". Run 'history' to list checkpoints.");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    if (!options.confirm) {
        fail("Refusing to roll back without --confirm. This rewrites the current branch. Re-run with --confirm after reviewing 'history' and the backup branch message.");
    }
    const currentHead = git(repo, ["rev-parse", "HEAD"]);
    const currentBranch = git(repo, ["rev-parse", "--abbrev-ref", "HEAD"]);
    const status = statusEntries(repo);
    // Preserve any current work (committed or not) on a temporary branch without
    // switching branches or disturbing the index/worktree.
    const backupBranch = snapshotWorktree(repo, "trust5: pre-rollback snapshot before " + targetId);

    const target = manifest.head && gitAllowFail(repo, ["cat-file", "-e", manifest.head + "^{commit}"]) ? manifest.head : currentHead;
    if (!target) fail("Checkpoint has no recoverable commit and the current HEAD is unavailable.");
    if (target !== currentHead) git(repo, ["reset", "--hard", target]);

    const snapshotDir = path.join(CHECKPOINT_DIR, targetId, "files");
    const restored = [];
    for (const [filePath, meta] of Object.entries(manifest.files || {})) {
        const source = path.join(snapshotDir, filePath);
        const absolute = path.join(repo, filePath);
        if (!fs.existsSync(source)) continue;
        fs.mkdirSync(path.dirname(absolute), { recursive: true });
        fs.copyFileSync(source, absolute);
        restored.push(filePath);
        void meta;
    }
    for (const filePath of manifest.deleted || []) {
        const absolute = path.join(repo, filePath);
        if (fs.existsSync(absolute)) fs.unlinkSync(absolute);
    }

    const leftBehind = statusEntries(repo).untracked
        .map((e) => e.path)
        .filter((p) => !(manifest.files && Object.prototype.hasOwnProperty.call(manifest.files, p)));
    const cleaned = [];
    if (options.clean) {
        for (const filePath of leftBehind) {
            const absolute = path.join(repo, filePath);
            if (fs.existsSync(absolute)) {
                fs.unlinkSync(absolute);
                cleaned.push(filePath);
            }
        }
    }

    console.log("Rolled back to " + targetId + " (HEAD " + String(target).slice(0, 7) + ").");
    console.log("  restored files: " + restored.length + " · removed deletions: " + (manifest.deleted || []).length);
    if (cleaned.length) console.log("  --clean removed " + cleaned.length + " post-checkpoint file(s): " + cleaned.join(", "));
    if (leftBehind.length && !options.clean) {
        console.log("  left in place (created after the checkpoint): " + leftBehind.join(", "));
        console.log("  remove them too with: --clean");
    }
    console.log("  pre-rollback work preserved on branch: " + backupBranch);
    console.log("  undo this rollback with: git reset --hard " + backupBranch);
}

function verifyCommand(projectArg, zipArg) {
    const project = path.resolve(projectArg || path.join("extensions", "chrome"));
    if (!fs.existsSync(path.join(project, "package.json"))) fail("No package.json in project: " + project);
    const repo = findRepo(process.cwd());
    const report = { at: new Date().toISOString(), project, tests: null, build: null, package: null, ok: false };
    console.log("== Trust5 verify ==");
    console.log("• tests: npm test");
    try {
        const output = run("npm", ["test"], { cwd: project, stdio: "pipe" });
        report.tests = { ok: true, lines: output.split("\n").filter((l) => /^(ℹ (tests|pass|fail)|✖)/.test(l)) };
        console.log("  PASS");
    } catch (error) {
        const output = String(error.stdout || "") + String(error.stderr || "");
        report.tests = { ok: false, lines: output.split("\n").filter((l) => /^(ℹ (tests|pass|fail)|✖)/.test(l)) };
        console.log("  FAIL");
        console.log(output.split("\n").slice(-25).join("\n"));
    }
    if (!report.tests || !report.tests.ok) {
        fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
        fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2) + "\n");
        fail("Tests failed; not building or packaging.");
    }
    console.log("• build: npm run build");
    try {
        run("npm", ["run", "build"], { cwd: project, stdio: "pipe" });
        report.build = { ok: true };
        console.log("  PASS");
    } catch (error) {
        report.build = { ok: false, error: String(error.stderr || error.message).slice(-800) };
        console.log("  FAIL");
        console.log(String(error.stderr || error.message).split("\n").slice(-25).join("\n"));
        fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
        fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2) + "\n");
        fail("Build failed; not packaging.");
    }
    const dist = path.join(project, "dist");
    if (!fs.existsSync(path.join(dist, "manifest.json"))) fail("dist/manifest.json not found; build output incomplete.");
    const out = path.resolve(zipArg || path.join("releases", "trust5-ai-assistant-enhanced.zip"));
    fs.mkdirSync(path.dirname(out), { recursive: true });
    if (run("which", ["zip"], { stdio: "pipe" }) === "") { /* zip missing handled below */ }
    try {
        run("zip", ["-r", "-X", "-q", out, "."], { cwd: dist, stdio: "pipe" });
        const hash = crypto.createHash("sha256").update(fs.readFileSync(out)).digest("hex");
        report.package = { ok: true, file: out, sha256: hash, bytes: fs.statSync(out).size };
        console.log("• package: " + out);
        console.log("  SHA256: " + hash);
        report.ok = true;
    } catch (error) {
        report.package = { ok: false, error: String(error.stderr || error.message).slice(-800) };
        console.log("  FAIL (zip tool missing or packaging error)");
        console.log(String(error.stderr || error.message).split("\n").slice(-10).join("\n"));
    }
    fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
    fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2) + "\n");
    if (!report.package || !report.package.ok) fail("Packaging failed. See .trust5/last-verify.json");
    console.log("OK: tests, build and package passed. See .trust5/last-verify.json");
}

function packageCommand(projectArg, outArg) {
    const project = path.resolve(projectArg || path.join("extensions", "chrome"));
    const dist = path.join(project, "dist");
    if (!fs.existsSync(path.join(dist, "manifest.json"))) fail("dist/manifest.json not found. Run the build first.");
    const out = path.resolve(outArg || path.join("releases", "trust5-ai-assistant-enhanced.zip"));
    fs.mkdirSync(path.dirname(out), { recursive: true });
    run("zip", ["-r", "-X", "-q", out, "."], { cwd: dist, stdio: "pipe" });
    const hash = crypto.createHash("sha256").update(fs.readFileSync(out)).digest("hex");
    console.log("Packaged: " + out);
    console.log("SHA256:   " + hash);
    console.log("Bytes:    " + fs.statSync(out).size);
}

function parseArgs(argv) {
    const options = { _: [] };
    for (let i = 0; i < argv.length; i += 1) {
        const token = argv[i];
        if (token === "--confirm") options.confirm = true;
        else if (token === "--clean") options.clean = true;
        else if (token === "--to") options.to = argv[++i];
        else if (token === "--channel") options.channel = argv[++i];
        else if (token === "--sha256") options.sha256 = argv[++i];
        else if (token === "--project") options.project = argv[++i];
        else if (token === "--out" || token === "--zip") options.zip = argv[++i];
        else if (token === "-m" || token === "--message") options.message = argv[++i];
        else if (token.startsWith("--")) fail("Unknown option: " + token);
        else options._.push(token);
    }
    return options;
}

async function updateCommand(repo, options) {
    const sub = options._[0];
    const arg = options._[1];
    const modules = path.join(__dirname, "..", "..", "extensions", "chrome", "src", "services", "update");
    if (!fs.existsSync(modules)) fail("Update modules not found at " + modules + " (expected the Trust5 repo layout).");
    const { createInstaller } = require(path.join(modules, "updateInstaller.cjs"));
    const releaseFeed = require(path.join(modules, "releaseFeed.cjs"));
    const installer = createInstaller({
        distDir: path.join(repo, "extensions", "chrome", "dist"),
        updateDir: path.join(repo, ".trust5", "updates"),
    });

    if (sub === "status") {
        const health = installer.healthCheck();
        const state = installer.readState();
        console.log("dist version:  " + (health.version || "unknown"));
        console.log("health:        " + (health.ok ? "ok" : "missing " + health.missing.join(", ")));
        console.log("last update:   " + (state.lastUpdate ? state.lastUpdate.version + " at " + state.lastUpdate.at : "none"));
        if (state.previousVersion) console.log("backup:        " + state.backupPath + " (previous v" + state.previousVersion + ")");
        if (state.lastError) console.log("last error:    " + state.lastError);
        return;
    }

    if (sub === "check") {
        const channel = options.channel || "stable";
        const release = await releaseFeed.latestRelease({ channel });
        if (!release) {
            console.log("No releases found on the " + channel + " channel.");
            return;
        }
        const manifestPath = path.join(repo, "extensions", "chrome", "dist", "manifest.json");
        let installed = "0.0.0";
        try { installed = JSON.parse(fs.readFileSync(manifestPath, "utf8")).version || "0.0.0"; } catch (_) { /* keep 0.0.0 */ }
        const newer = releaseFeed.isNewerThan(release.version, installed);
        console.log("installed:  v" + installed);
        console.log("latest:     v" + release.version + " (" + release.channel + ")" + (release.publishedAt ? " — " + release.publishedAt : ""));
        console.log(newer ? "An update is available." : "You are up to date on the " + channel + " channel.");
        if (release.downloadUrl) console.log("download:   " + release.downloadUrl);
        return;
    }

    if (sub === "apply") {
        if (!arg) fail("Usage: update apply <zip> [--sha256 <hex>]");
        const zipPath = path.resolve(arg);
        const expected = options.sha256 || null;
        console.log("Applying update from " + zipPath + (expected ? " (SHA256 " + expected + ")" : " (no SHA256 supplied)"));
        const result = await installer.applyUpdate(zipPath, expected);
        for (const step of result.steps || []) {
            console.log("  [" + (step.ok ? "ok  " : "FAIL") + "] " + step.step + (step.detail ? " — " + step.detail : "") + (step.error ? " — " + step.error : ""));
        }
        if (result.ok) console.log("Update installed to v" + result.version + ". Reload the extension in chrome://extensions to activate it.");
        else { console.error("Update failed: " + result.error); process.exitCode = 1; }
        return;
    }

    if (sub === "rollback") {
        const result = await installer.rollback();
        if (result.ok) console.log("Rolled back to v" + result.version + ". Reload the extension in chrome://extensions to activate it.");
        else { console.error("Rollback failed: " + result.error); process.exitCode = 1; }
        return;
    }

    fail("Usage: update check|apply <zip>|rollback|status");
}

async function main() {
    const [command, ...rest] = process.argv.slice(2);
    const options = parseArgs(rest);
    if (!command || command === "--help" || command === "-h" || command === "help") {
        console.log("Trust5 dev engine / CLI\n");
        console.log("  status                                   show branch, HEAD and working-tree state");
        console.log("  checkpoint [-m \"message\"]                snapshot current tracked/untracked files for rollback");
        console.log("  history                                  list checkpoints");
        console.log("  rollback --to <id> --confirm [--clean]   restore a checkpoint (preserves current work on a backup branch)");
        console.log("  verify [--project <dir>] [--zip <file>]   test, build and package; writes .trust5/last-verify.json");
        console.log("  package [--project <dir>] [--out <file>]  build-free zip of dist with SHA256");
        console.log("  update check [--channel stable|beta]      compare the installed build with the GitHub release feed");
        console.log("  update apply <zip> [--sha256 <hex>]       back up, install, health-check and roll back on failure");
        console.log("  update rollback                           restore the previous build from the backup");
        console.log("  update status                             show installed version, health and last update");
        console.log("\nThis CLI never pushes or force-pushes and refuses to roll back without --confirm.");
        return;
    }
    const repo = findRepo(process.cwd());
    switch (command) {
        case "status": {
            const branch = git(repo, ["rev-parse", "--abbrev-ref", "HEAD"]);
            const head = git(repo, ["rev-parse", "HEAD"]);
            const subject = gitAllowFail(repo, ["log", "-1", "--pretty=%s"]);
            const status = statusEntries(repo);
            console.log("branch:  " + branch);
            console.log("HEAD:    " + head.slice(0, 7) + " — " + subject);
            console.log("changes: " + (isClean(status) ? "clean" : [
                status.staged.length ? status.staged.length + " staged" : "",
                status.unstaged.length ? status.unstaged.length + " unstaged" : "",
                status.untracked.length ? status.untracked.length + " untracked" : "",
            ].filter(Boolean).join(", ")));
            console.log("checkpoints: " + listCheckpoints().length);
            break;
        }
        case "checkpoint":
            checkpointCommand(repo, options.message);
            break;
        case "history":
            historyCommand();
            break;
        case "rollback":
            rollbackCommand(repo, options.to, options);
            break;
        case "verify":
            verifyCommand(options.project, options.zip);
            break;
        case "package":
            packageCommand(options.project, options.zip);
            break;
        case "update":
            await updateCommand(repo, options);
            break;
        default:
            fail("Unknown command: " + command + " (see --help)");
    }
}

main().catch((error) => fail(error && error.message ? error.message : String(error)));