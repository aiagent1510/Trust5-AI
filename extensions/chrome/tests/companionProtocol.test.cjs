const test = require("node:test");
const assert = require("node:assert/strict");
const { createPlatformRequest, normalizePlatformResponse } = require("../src/services/work/companionProtocol.cjs");

test("platform protocol maps legacy UI task requests onto persistent Companion v1 routes", () => {
    const health = createPlatformRequest("/health");
    assert.equal(health.route, "/v1/health");
    assert.deepEqual(normalizePlatformResponse(health, { ok: true, version: "1.0.0", capabilities: ["specialist-swarm", "scoped-workspace-read"], worker: { configured: true, running: false }, queue: { queued: 2 } }), {
        ok: true, version: "1.0.0", executorConfigured: true, teamConfigured: true, workspaceEnabled: true, queued: 2, platformCompanion: true, worker: { configured: true, running: false },
    });
    assert.deepEqual(normalizePlatformResponse(createPlatformRequest("/tasks"), { tasks: [{ id: "work_1" }] }), [{ id: "work_1" }]);
});

test("task submission preserves focused/team intent and creates the Platform task ID", () => {
    const task = createPlatformRequest("/tasks", "POST", { instruction: "Build a feature", priority: 3, mode: "team" });
    assert.equal(task.route, "/v1/tasks");
    assert.match(task.body.id, /^work_[\w-]{30,}$/);
    assert.equal(task.body.instruction, "Build a feature");
    assert.equal(task.body.mode, "swarm");
    assert.equal(task.body.priority, 3);
    assert.equal(createPlatformRequest("/tasks", "POST", { instruction: "Answer", mode: "focused" }).body.mode, "text");
});

test("task controls translate stop to cancel and worker controls use the explicit v1 API", () => {
    assert.equal(createPlatformRequest("/tasks/work_abc/stop", "POST").route, "/v1/tasks/work_abc/cancel");
    assert.equal(createPlatformRequest("/tasks/work_abc/pause", "POST").route, "/v1/tasks/work_abc/pause");
    assert.equal(createPlatformRequest("/tasks/work_abc/retry", "POST").route, "/v1/tasks/work_abc/retry");
    assert.equal(createPlatformRequest("/worker/start", "POST").route, "/v1/worker/start");
    assert.deepEqual(normalizePlatformResponse({ kind: "worker" }, { worker: { running: true } }), { running: true });
});

test("Platform update activation accepts only explicit stable or beta channels", () => {
    assert.deepEqual(createPlatformRequest("/updates/install", "POST", { channel: "stable" }), {
        route: "/v1/updates/install", method: "POST", kind: "updateInstall", body: { channel: "stable" },
    });
    assert.deepEqual(normalizePlatformResponse(createPlatformRequest("/updates/install", "POST", { channel: "beta" }), { accepted: true, state: "staging" }), { accepted: true, state: "staging" });
    assert.throws(() => createPlatformRequest("/updates/install", "POST", { channel: "../../" }), /valid Trust5 update channel/);
});

test("Platform profile vault uses its protected backup API without legacy profile-sync routes", () => {
    const backup = { schemaVersion: 1, preferences: { darkMode: true }, apiKeys: { openai: "secret" } };
    const put = createPlatformRequest("/profile-backup", "PUT", { backup });
    assert.equal(put.route, "/v1/profile-backup");
    assert.deepEqual(put.body, { backup });
    assert.equal(createPlatformRequest("/profile-backup", "GET").route, "/v1/profile-backup");
    assert.throws(() => createPlatformRequest("/profile-sync"), /separate encrypted profile-backup/);
});

test("workspace API adapts Platform workspaces, safe file reads and reviewed edit actions", () => {
    const roots = createPlatformRequest("/workspace/status");
    assert.equal(roots.route, "/v1/workspaces");
    assert.equal(normalizePlatformResponse(roots, { workspaces: [{ id: "project-1", name: "Sample project" }] }).enabled, true);
    assert.equal(createPlatformRequest("/workspace/files?workspaceId=project-1&path=src", "GET").route, "/v1/workspaces/project-1/files?path=src");
    assert.equal(createPlatformRequest("/workspace/file?workspaceId=project-1&path=src%2Fmain.js", "GET").route, "/v1/workspaces/project-1/file?path=src%2Fmain.js");
    const proposal = createPlatformRequest("/workspace/proposals", "POST", { workspaceId: "project-1", path: "src/main.js", content: "safe" });
    assert.equal(proposal.route, "/v1/workspaces/project-1/proposals");
    assert.deepEqual(createPlatformRequest("/workspace/proposals", "POST", { workspaceId: "project-1", path: "src/new.js", content: "safe", newFile: true }).body, { path: "src/new.js", content: "safe", newFile: true });
    assert.equal(createPlatformRequest("/workspace/proposals/edit-id/approve", "POST").route, "/v1/workspace-proposals/edit-id/apply");
    assert.equal(createPlatformRequest("/workspace/proposals/edit-id/reject", "POST").route, "/v1/workspace-proposals/edit-id/discard");
    const batch = createPlatformRequest("/workspace/proposals/batch/apply", "POST", { proposalIds: ["edit-a", "edit-b"] });
    assert.equal(batch.route, "/v1/workspace-proposals/batch/apply");
    assert.deepEqual(batch.body, { proposalIds: ["edit-a", "edit-b"] });
    assert.deepEqual(normalizePlatformResponse(batch, { result: { applied: true, count: 2 } }), { applied: true, count: 2 });
    assert.throws(() => createPlatformRequest("/workspace/proposals/batch/apply", "POST", { proposalIds: ["one"] }), /between two and ten/);
    assert.deepEqual(createPlatformRequest("/workspace/check", "POST", { workspaceId: "project-1", check: "tests" }).body, { workspaceId: "project-1", check: "tests" });
    assert.throws(() => createPlatformRequest("/workspace/proposals", "POST", { path: "a.js", content: "x" }), /Choose an authorized workspace/);
});

test("unsupported Platform endpoints fail clearly rather than silently using the legacy contract", () => {
    assert.throws(() => createPlatformRequest("/profile-sync"), /separate encrypted profile-backup/);
    assert.throws(() => createPlatformRequest("/unknown"), /not supported by the selected Platform Companion/);
});
