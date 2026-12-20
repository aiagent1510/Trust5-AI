const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createServer, authorized } = require("./server");

const TOKEN = "a".repeat(64);
async function withServer(t, options = {}) {
    const server = createServer({
        token: TOKEN,
        extensionId: "abcdefghijklmnopabcdefghijklmnop",
        store: {
            listTasks: async () => [{ id: "work_test_01", status: "queued" }],
            addTask: async (task) => ({ ...task, status: "queued" }),
            changeTask: async (id, action) => ({ id, status: action === "pause" ? "paused" : action === "resume" || action === "retry" ? "queued" : "cancelled" }),
            stopAll: async () => 1
        },
        ...options
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    return "http://127.0.0.1:" + server.address().port;
}

test("bearer authorization parses whitespace and compares secrets safely", () => {
    assert.equal(authorized({ headers: { authorization: "Bearer " + TOKEN } }, TOKEN), true);
    assert.equal(authorized({ headers: { authorization: "bearer   " + TOKEN } }, TOKEN), true);
    assert.equal(authorized({ headers: { authorization: TOKEN } }, TOKEN), false);
    assert.equal(authorized({ headers: { authorization: "Bearer wrong" } }, TOKEN), false);
    assert.equal(authorized({ headers: { authorization: "Bearer " + TOKEN } }, "short"), false);
});

test("task routes accept authenticated requests and match pause path", async (t) => {
    const base = await withServer(t);
    const headers = { Authorization: "Bearer " + TOKEN, "Content-Type": "application/json" };
    const list = await fetch(base + "/v1/tasks", { headers });
    assert.equal(list.status, 200);
    assert.equal((await list.json()).tasks.length, 1);
    const paused = await fetch(base + "/v1/tasks/work_test_01/pause", { method: "POST", headers });
    assert.equal(paused.status, 200);
    assert.equal((await paused.json()).task.status, "paused");
    const retry = await fetch(base + "/v1/tasks/work_test_01/retry", { method: "POST", headers });
    assert.equal(retry.status, 200);
    assert.equal((await retry.json()).task.status, "queued");
});

test("extension origin is allowlisted and receives CORS headers", async (t) => {
    const base = await withServer(t);
    const origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
    const allowed = await fetch(base + "/v1/health", { headers: { Origin: origin } });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers.get("access-control-allow-origin"), origin);
    const health = await allowed.json();
    assert.equal(health.taskExecution, "openai-compatible-tool-worker");
    assert.equal(health.alwaysOnWorker, false);
    assert.equal(health.worker.configured, false);
    const denied = await fetch(base + "/v1/health", { headers: { Origin: "https://evil.example" } });
    assert.equal(denied.status, 403);
});

test("Companion updater launch is authenticated, channel-bounded, and detached", async (t) => {
    let invocation;
    const updateLogDir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-update-log-"));
    t.after(() => fs.rm(updateLogDir, { recursive: true, force: true }));
    const base = await withServer(t, {
        platform: "win32",
        updateLogDir,
        updaterPath: __filename,
        spawnUpdater: (...args) => { invocation = args; return { on() { return this; }, unref() { this.detached = true; } }; },
    });
    const denied = await fetch(base + "/v1/updates/install", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ channel: "stable" }) });
    assert.equal(denied.status, 401);
    const headers = { Authorization: "Bearer " + TOKEN, "Content-Type": "application/json" };
    const invalid = await fetch(base + "/v1/updates/install", { method: "POST", headers, body: JSON.stringify({ channel: "../../evil" }) });
    assert.equal(invalid.status, 400);
    const accepted = await fetch(base + "/v1/updates/install", { method: "POST", headers, body: JSON.stringify({ channel: "beta" }) });
    assert.equal(accepted.status, 202);
    assert.equal((await accepted.json()).accepted, true);
    assert.equal(invocation[0], "powershell.exe");
    assert.deepEqual(invocation[1].slice(-2), ["-Channel", "beta"]);
    assert.equal(invocation[2].detached, true);
});

test("task submission rejects malformed JSON and unauthenticated writes", async (t) => {
    const base = await withServer(t);
    const denied = await fetch(base + "/v1/tasks", { method: "POST", body: "{}" });
    assert.equal(denied.status, 401);
    const malformed = await fetch(base + "/v1/tasks", { method: "POST", headers: { Authorization: "Bearer " + TOKEN, "Content-Type": "application/json" }, body: "{" });
    assert.equal(malformed.status, 400);
});

test("validation, state conflict, and oversized bodies have distinct HTTP statuses", async (t) => {
    const base = await withServer(t, {
        store: {
            listTasks: async () => [],
            addTask: async () => { const error = new Error("Invalid task instruction."); error.code = "VALIDATION_ERROR"; throw error; },
            changeTask: async () => { const error = new Error("Invalid task state transition."); error.code = "CONFLICT"; throw error; },
            stopAll: async () => 0,
        },
    });
    const headers = { Authorization: "Bearer " + TOKEN, "Content-Type": "application/json" };
    const invalid = await fetch(base + "/v1/tasks", { method: "POST", headers, body: JSON.stringify({ id: "bad", instruction: "" }) });
    assert.equal(invalid.status, 400);
    const conflict = await fetch(base + "/v1/tasks/work_test_01/pause", { method: "POST", headers });
    assert.equal(conflict.status, 409);
    const tooLarge = await fetch(base + "/v1/tasks", { method: "POST", headers, body: JSON.stringify({ instruction: "x".repeat(17000) }) });
    assert.equal(tooLarge.status, 413);
});

test("unexpected server failures do not leak internal error messages", async (t) => {
    const base = await withServer(t, {
        store: {
            listTasks: async () => { throw new Error("private filesystem path"); },
            addTask: async () => ({}),
            changeTask: async () => null,
            stopAll: async () => 0,
        },
    });
    const response = await fetch(base + "/v1/tasks", { headers: { Authorization: "Bearer " + TOKEN } });
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: "internal_server_error" });
});


test("worker start requires an explicit configured model", async (t) => {
    const base = await withServer(t);
    const response = await fetch(base + "/v1/worker/start", {
        method: "POST",
        headers: { Authorization: "Bearer " + TOKEN }
    });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error, "worker_not_configured");
});

test("worker can start and stop with injected test executor", async (t) => {
    let started = false;
    const base = await withServer(t, {
        workerConfig: () => ({ baseUrl: "http://127.0.0.1:11434/v1", model: "test", apiKey: "test" }),
        executeTask: async () => "test result",
        store: {
            listTasks: async () => [],
            addTask: async (task) => ({ ...task, status: "queued" }),
            changeTask: async () => null,
            stopAll: async () => 0,
            claimNextTask: async () => { started = true; return null; },
            finishTask: async () => null,
            failTask: async () => null,
        },
    });
    const headers = { Authorization: "Bearer " + TOKEN };
    const start = await fetch(base + "/v1/worker/start", { method: "POST", headers });
    assert.equal(start.status, 202);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const stop = await fetch(base + "/v1/worker/stop", { method: "POST", headers });
    assert.equal(stop.status, 200);
    assert.equal(started, true);
    assert.equal((await stop.json()).worker.running, false);
});

test("workspace and desktop routes require auth and stay within configured roots", async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-api-workspace-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    await fs.writeFile(path.join(root, "notes.md"), "# Project notes");
    const base = await withServer(t, {
        workspaceRoots: [root],
        launchApp: async (app) => ({ app, launched: true })
    });
    const headers = { Authorization: "Bearer " + TOKEN, "Content-Type": "application/json" };
    const roots = await fetch(base + "/v1/workspaces", { headers });
    assert.equal(roots.status, 200);
    const workspace = (await roots.json()).workspaces[0];
    assert.ok(workspace.id);
    const files = await fetch(base + "/v1/workspaces/" + workspace.id + "/files", { headers });
    assert.deepEqual((await files.json()).files.map((item) => item.name), ["notes.md"]);
    const file = await fetch(base + "/v1/workspaces/" + workspace.id + "/file?path=notes.md", { headers });
    assert.equal((await file.json()).file.content, "# Project notes");
    const launched = await fetch(base + "/v1/desktop/launch", { method: "POST", headers, body: JSON.stringify({ app: "notepad" }) });
    assert.deepEqual(await launched.json(), { app: "notepad", launched: true });
    const denied = await fetch(base + "/v1/workspaces", {});
    assert.equal(denied.status, 401);
});

test("maintenance endpoint runs only the allowlisted project checks", async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-maintenance-api-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
    const base = await withServer(t, { workspaceRoots: [root] });
    const headers = { Authorization: "Bearer " + TOKEN, "Content-Type": "application/json" };
    const response = await fetch(base + "/v1/maintenance/run", { method: "POST", headers, body: JSON.stringify({ workspaceId: "workspace-0", check: "arbitrary-command" }) });
    assert.equal(response.status, 403);
});

test("workspace edits require preview, apply with backup, and rollback safely", async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-edit-api-"));
    const backupDir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-edit-backup-"));
    t.after(async () => { await fs.rm(root, { recursive: true, force: true }); await fs.rm(backupDir, { recursive: true, force: true }); });
    await fs.writeFile(path.join(root, "notes.md"), "Original content");
    const base = await withServer(t, { workspaceRoots: [root], workspaceChangeOptions: { backupDir } });
    const headers = { Authorization: "Bearer " + TOKEN, "Content-Type": "application/json" };
    const proposalResponse = await fetch(base + "/v1/workspaces/workspace-0/proposals", { method: "POST", headers, body: JSON.stringify({ path: "notes.md", content: "Updated content" }) });
    assert.equal(proposalResponse.status, 202);
    const proposal = (await proposalResponse.json()).proposal;
    const detailResponse = await fetch(base + "/v1/workspace-proposals/" + proposal.id, { headers });
    assert.equal(detailResponse.status, 200);
    const detail = (await detailResponse.json()).proposal;
    assert.equal(detail.beforePreview, "Original content");
    assert.equal(detail.afterPreview, "Updated content");
    assert.equal(Object.hasOwn(detail, "originalContent"), false);
    const historyResponse = await fetch(base + "/v1/workspace-proposals", { headers });
    assert.equal((await historyResponse.json()).proposals.length, 1);
    assert.equal(await fs.readFile(path.join(root, "notes.md"), "utf8"), "Original content");
    const applied = await fetch(base + "/v1/workspace-proposals/" + proposal.id + "/apply", { method: "POST", headers, body: "{}" });
    assert.equal((await applied.json()).result.applied, true);
    assert.equal(await fs.readFile(path.join(root, "notes.md"), "utf8"), "Updated content");
    const rolledBack = await fetch(base + "/v1/workspace-proposals/" + proposal.id + "/rollback", { method: "POST", headers, body: "{}" });
    assert.equal((await rolledBack.json()).result.rolledBack, true);
    assert.equal(await fs.readFile(path.join(root, "notes.md"), "utf8"), "Original content");
});

test("applied workspace changes remain rollback-capable after the manager restarts", async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-edit-persist-"));
    const backupDir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-edit-persist-backup-"));
    t.after(async () => { await fs.rm(root, { recursive: true, force: true }); await fs.rm(backupDir, { recursive: true, force: true }); });
    await fs.writeFile(path.join(root, "config.json"), "{\"enabled\":false}");
    const { getWorkspaces } = require("./workspace");
    const { createWorkspaceChangeManager } = require("./workspaceChanges");
    const workspaces = await getWorkspaces({ roots: [root] });
    const firstManager = createWorkspaceChangeManager({ backupDir });
    const proposal = await firstManager.propose(workspaces, "workspace-0", "config.json", "{\"enabled\":true}");
    await firstManager.apply(workspaces, proposal.id);
    const restartedManager = createWorkspaceChangeManager({ backupDir });
    await restartedManager.rollback(workspaces, proposal.id);
    assert.equal(await fs.readFile(path.join(root, "config.json"), "utf8"), "{\"enabled\":false}");
});

test("workspace proposal history can be listed after restart without exposing file contents", async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-edit-history-"));
    const backupDir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-edit-history-backup-"));
    t.after(async () => { await fs.rm(root, { recursive: true, force: true }); await fs.rm(backupDir, { recursive: true, force: true }); });
    await fs.writeFile(path.join(root, "notes.md"), "Original");
    const { getWorkspaces } = require("./workspace");
    const { createWorkspaceChangeManager } = require("./workspaceChanges");
    const workspaces = await getWorkspaces({ roots: [root] });
    const manager = createWorkspaceChangeManager({ backupDir });
    const proposal = await manager.propose(workspaces, "workspace-0", "notes.md", "Updated");
    await manager.apply(workspaces, proposal.id);
    const restarted = createWorkspaceChangeManager({ backupDir });
    const history = await restarted.list();
    assert.equal(history[0].status, "applied");
    assert.equal(history[0].path, "notes.md");
    assert.equal(Object.hasOwn(history[0], "originalContent"), false);
});

test("desktop input requires a visible session and is stopped by stop-all", async (t) => {
    const actions = [];
    const desktop = {
        active: false,
        status() { return { active: this.active }; },
        start() { this.active = true; return this.status(); },
        stop() { this.active = false; return this.status(); },
        async perform(action) { if (!this.active) { const error = new Error("Start a visible desktop-control session first."); error.code = "SESSION_REQUIRED"; throw error; } actions.push(action); return { success: true }; }
    };
    const base = await withServer(t, { desktop });
    const headers = { Authorization: "Bearer " + TOKEN, "Content-Type": "application/json" };
    const denied = await fetch(base + "/v1/desktop/action", { method: "POST", headers, body: JSON.stringify({ action: "key", key: "ENTER" }) });
    assert.equal(denied.status, 409);
    await fetch(base + "/v1/desktop/session/start", { method: "POST", headers, body: "{}" });
    const action = await fetch(base + "/v1/desktop/action", { method: "POST", headers, body: JSON.stringify({ action: "key", key: "ENTER" }) });
    assert.equal(action.status, 200);
    assert.equal(actions.length, 1);
    const stop = await fetch(base + "/v1/stop-all", { method: "POST", headers, body: "{}" });
    assert.equal(stop.status, 200);
    assert.equal(desktop.active, false);
});

test("workspace proposal detail returns a bounded preview without full file content", async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-edit-detail-"));
    const backupDir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-edit-detail-backup-"));
    t.after(async () => { await fs.rm(root, { recursive: true, force: true }); await fs.rm(backupDir, { recursive: true, force: true }); });
    await fs.writeFile(path.join(root, "notes.md"), "Before");
    const { getWorkspaces } = require("./workspace");
    const { createWorkspaceChangeManager } = require("./workspaceChanges");
    const workspaces = await getWorkspaces({ roots: [root] });
    const manager = createWorkspaceChangeManager({ backupDir });
    const proposal = await manager.propose(workspaces, "workspace-0", "notes.md", "After");
    const detail = await manager.get(proposal.id);
    assert.equal(detail.beforePreview, "Before");
    assert.equal(detail.afterPreview, "After");
    assert.equal(Object.hasOwn(detail, "originalContent"), false);
});

test("authenticated batch apply updates reviewed files together and retains individual rollback backups", async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-edit-batch-api-"));
    const backupDir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-edit-batch-api-backup-"));
    t.after(async () => {
        await fs.rm(root, { recursive: true, force: true });
        await fs.rm(backupDir, { recursive: true, force: true });
    });
    await fs.writeFile(path.join(root, "one.js"), "const one = 1;");
    await fs.writeFile(path.join(root, "two.js"), "const two = 2;");
    const base = await withServer(t, { workspaceRoots: [root], workspaceChangeOptions: { backupDir } });
    const headers = { Authorization: "Bearer " + TOKEN, "Content-Type": "application/json" };
    const firstResponse = await fetch(base + "/v1/workspaces/workspace-0/proposals", { method: "POST", headers, body: JSON.stringify({ path: "one.js", content: "const one = 10;" }) });
    const secondResponse = await fetch(base + "/v1/workspaces/workspace-0/proposals", { method: "POST", headers, body: JSON.stringify({ path: "two.js", content: "const two = 20;" }) });
    const first = (await firstResponse.json()).proposal;
    const second = (await secondResponse.json()).proposal;
    const applied = await fetch(base + "/v1/workspace-proposals/batch/apply", {
        method: "POST", headers, body: JSON.stringify({ proposalIds: [first.id, second.id] })
    });
    assert.equal(applied.status, 200);
    const result = (await applied.json()).result;
    assert.equal(result.applied, true);
    assert.equal(result.count, 2);
    assert.equal(await fs.readFile(path.join(root, "one.js"), "utf8"), "const one = 10;");
    assert.equal(await fs.readFile(path.join(root, "two.js"), "utf8"), "const two = 20;");
    const rollbackOne = await fetch(base + "/v1/workspace-proposals/" + first.id + "/rollback", { method: "POST", headers, body: "{}" });
    const rollbackTwo = await fetch(base + "/v1/workspace-proposals/" + second.id + "/rollback", { method: "POST", headers, body: "{}" });
    assert.equal((await rollbackOne.json()).result.rolledBack, true);
    assert.equal((await rollbackTwo.json()).result.rolledBack, true);
    assert.equal(await fs.readFile(path.join(root, "one.js"), "utf8"), "const one = 1;");
    assert.equal(await fs.readFile(path.join(root, "two.js"), "utf8"), "const two = 2;");
});

test("Companion can auto-start its worker on listening when explicitly enabled", async (t) => {
    let starts = 0;
    const worker = { start: () => { starts += 1; return { running: true }; }, status: () => ({ running: starts > 0 }), stop: async () => ({ running: false }) };
    const store = { listTasks: async () => [], stopAll: async () => [], recoverInterruptedTasks: async () => 0 };
    const server = createServer({ token: TOKEN, worker, store, autoStartWorker: true, workerConfig: () => ({ baseUrl: "http://127.0.0.1:11434/v1", model: "test" }) });
    t.after(() => new Promise((resolve) => server.close(resolve)));
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(starts, 1);
});

test("Companion does not auto-start the worker when unconfigured", async (t) => {
    let starts = 0;
    const worker = { start: () => { starts += 1; return { running: true }; }, status: () => ({ running: false }), stop: async () => ({ running: false }) };
    const store = { listTasks: async () => [], stopAll: async () => [], recoverInterruptedTasks: async () => 0 };
    const server = createServer({ token: TOKEN, worker, store, autoStartWorker: true, workerConfig: () => null });
    t.after(() => new Promise((resolve) => server.close(resolve)));
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(starts, 0);
});


test("profile backup API requires authentication and stores an encrypted-backup payload through the vault", async (t) => {
    let saved = null;
    const profileVault = {
        read: async () => saved,
        write: async (backup) => { saved = backup; return { saved: true, encrypted: true }; },
        status: async () => ({ exists: !!saved, encrypted: true })
    };
    const base = await withServer(t, { profileVault });
    const headers = { Authorization: "Bearer " + TOKEN, "Content-Type": "application/json" };
    const denied = await fetch(base + "/v1/profile-backup");
    assert.equal(denied.status, 401);
    const backup = { schemaVersion: 1, preferences: { activeModelProfileId: "local" }, apiKeys: { ollama: "" } };
    const write = await fetch(base + "/v1/profile-backup", { method: "PUT", headers, body: JSON.stringify({ backup }) });
    assert.equal(write.status, 200);
    assert.equal((await write.json()).result.encrypted, true);
    const read = await fetch(base + "/v1/profile-backup", { headers });
    assert.deepEqual((await read.json()).backup, backup);
});

test("provider settings persist without plaintext keys and use the portable encrypted vault", async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-provider-api-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    let upstreamAuthorization = "";
    const base = await withServer(t, {
        providerConfigFile: path.join(root, "provider.json"),
        providerVaultFile: path.join(root, "provider.vault.json"),
        fetch: async (_url, options) => {
            upstreamAuthorization = options.headers.authorization || "";
            return { ok: true, status: 200, json: async () => ({ data: [{ id: "model-live", owned_by: "test-provider" }] }) };
        }
    });
    const origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
    const headers = { Authorization: "Bearer " + TOKEN, "Content-Type": "application/json", Origin: origin };
    let response = await fetch(base + "/v1/provider", { method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": "PUT", "Access-Control-Request-Headers": "authorization,content-type" } });
    assert.equal(response.status, 204);
    assert.match(response.headers.get("access-control-allow-methods"), /PUT/);
    response = await fetch(base + "/v1/provider", { method: "PUT", headers, body: JSON.stringify({ baseUrl: "https://api.example/v1", model: "model-live", keyless: false }) });
    assert.equal(response.status, 200);
    response = await fetch(base + "/v1/provider", { headers });
    assert.equal((await response.json()).configured, false);
    response = await fetch(base + "/v1/provider/unlock", { method: "POST", headers, body: JSON.stringify({ passphrase: "portable provider passphrase" }) });
    assert.equal(response.status, 200);
    response = await fetch(base + "/v1/provider", { method: "PUT", headers, body: JSON.stringify({ baseUrl: "https://api.example/v1", model: "model-live", apiKey: "provider-secret-value", keyless: false }) });
    assert.equal(response.status, 200);
    assert.equal((await fs.readFile(path.join(root, "provider.json"), "utf8")).includes("provider-secret-value"), false);
    assert.equal((await fs.readFile(path.join(root, "provider.vault.json"), "utf8")).includes("provider-secret-value"), false);
    response = await fetch(base + "/v1/providers/models", { method: "POST", headers, body: JSON.stringify({ baseUrl: "https://api.example/v1" }) });
    assert.equal(response.status, 200);
    assert.equal(upstreamAuthorization, "Bearer provider-secret-value");
    assert.deepEqual((await response.json()).models, [{ id: "model-live", owned_by: "test-provider" }]);
    response = await fetch(base + "/v1/provider/vault/export", { headers });
    assert.equal(response.status, 200);
    const backup = await response.json();
    assert.equal(typeof backup.encryptedVault, "string");
    assert.equal(backup.encryptedVault.includes("provider-secret-value"), false);
    response = await fetch(base + "/v1/provider/lock", { method: "POST", headers });
    assert.equal(response.status, 200);
    response = await fetch(base + "/v1/provider", { headers });
    assert.equal((await response.json()).configured, false);
    response = await fetch(base + "/v1/provider/unlock", { method: "POST", headers, body: JSON.stringify({ passphrase: "wrong provider passphrase" }) });
    assert.equal(response.status, 401);
    response = await fetch(base + "/v1/provider/unlock", { method: "POST", headers, body: JSON.stringify({ passphrase: "portable provider passphrase" }) });
    assert.equal(response.status, 200);
    response = await fetch(base + "/v1/provider", { headers });
    assert.equal((await response.json()).configured, true);
});

test("provider configuration requires HTTPS for public endpoints but allows local model servers", () => {
    const { validateProviderConfig } = require("./server");
    assert.equal(validateProviderConfig("http://127.0.0.1:11434/v1", "gemma4:e4b").baseUrl, "http://127.0.0.1:11434/v1");
    assert.equal(validateProviderConfig("http://192.168.1.25:1234/v1", "local-model").baseUrl, "http://192.168.1.25:1234/v1");
    assert.throws(() => validateProviderConfig("http://public.example/v1", "remote-model"), /Use HTTPS/);
    assert.equal(validateProviderConfig("https://api.example/v1", "remote-model").baseUrl, "https://api.example/v1");
});


test("portable full-profile backups encrypt, export and restore without DPAPI", async (t) => {
    const { createPortableVault } = require("./portableVault.cjs");
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-portable-profile-"));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const passphrase = "correct horse battery staple 2026";
    const portableProfileVault = createPortableVault({ filePath: path.join(directory, "profile.portable.vault.json") });
    const portableVault = createPortableVault({ filePath: path.join(directory, "provider.vault.json") });
    const base = await withServer(t, { portableProfileVault, portableVault, vaultPassphrase: passphrase });
    const headers = { Authorization: "Bearer " + TOKEN, "Content-Type": "application/json" };
    const backup = { tool: "trust5-full-backup", version: 1, exportedAt: new Date().toISOString(), config: { providers: [{ id: "ollama" }] }, vault: [{ providerId: "test", value: "synthetic-test-secret" }], usage: {}, freewalk: [], taskRuns: {}, scout: [], hosts: [] };
    const exported = await fetch(base + "/v1/profile-backup/portable/export", { method: "POST", headers, body: JSON.stringify({ backup }) });
    assert.equal(exported.status, 200);
    const payload = await exported.json();
    assert.equal(typeof payload.encryptedBackup, "string");
    assert.equal(payload.encryptedBackup.includes("synthetic-test-secret"), false);
    const imported = await fetch(base + "/v1/profile-backup/portable/import", { method: "PUT", headers, body: JSON.stringify({ encryptedBackup: payload.encryptedBackup }) });
    assert.equal(imported.status, 200);
    const restored = await imported.json();
    assert.deepEqual(restored.backup.vault, backup.vault);
    assert.equal(restored.status.encryption, "AES-256-GCM with scrypt");
});

test("portable profile import rejects malformed backups without replacing the existing encrypted file", async (t) => {
    const { createPortableVault, encryptObject } = require("./portableVault.cjs");
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-portable-profile-invalid-"));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const passphrase = "correct horse battery staple 2026";
    const profilePath = path.join(directory, "profile.portable.vault.json");
    const portableProfileVault = createPortableVault({ filePath: profilePath });
    const portableVault = createPortableVault({ filePath: path.join(directory, "provider.vault.json") });
    const base = await withServer(t, { portableProfileVault, portableVault, vaultPassphrase: passphrase });
    const headers = { Authorization: "Bearer " + TOKEN, "Content-Type": "application/json" };
    const valid = { tool: "trust5-full-backup", version: 1, config: { providers: [] }, vault: [] };
    await fetch(base + "/v1/profile-backup/portable/export", { method: "POST", headers, body: JSON.stringify({ backup: valid }) });
    const before = await fs.readFile(profilePath, "utf8");
    const invalidEncrypted = JSON.stringify(encryptObject({ tool: "wrong-format", version: 1 }, passphrase));
    const response = await fetch(base + "/v1/profile-backup/portable/import", { method: "PUT", headers, body: JSON.stringify({ encryptedBackup: invalidEncrypted }) });
    assert.equal(response.status, 400);
    assert.equal(await fs.readFile(profilePath, "utf8"), before);
});
