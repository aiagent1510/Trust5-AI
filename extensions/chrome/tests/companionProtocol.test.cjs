const test = require("node:test");
const assert = require("node:assert/strict");
const { createPlatformRequest, normalizePlatformResponse } = require("../src/services/work/companionProtocol.cjs");

test("platform protocol maps legacy UI task requests onto persistent Companion v1 routes", () => {
    const health = createPlatformRequest("/health");
    assert.equal(health.route, "/v1/health");
    assert.deepEqual(normalizePlatformResponse(health, { ok: true, capabilities: ["specialist-swarm", "scoped-workspace-read"], worker: { configured: true, running: false }, queue: { queued: 2 } }), {
        ok: true, executorConfigured: true, teamConfigured: true, workspaceEnabled: true, queued: 2, platformCompanion: true, worker: { configured: true, running: false },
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
    assert.equal(createPlatformRequest("/worker/start", "POST").route, "/v1/worker/start");
    assert.deepEqual(normalizePlatformResponse({ kind: "worker" }, { worker: { running: true } }), { running: true });
});

test("unsupported Platform endpoints fail clearly rather than silently using the legacy contract", () => {
    assert.throws(() => createPlatformRequest("/profile-sync"), /separate encrypted profile-backup/);
    assert.throws(() => createPlatformRequest("/workspace/status"), /being connected separately/);
    assert.throws(() => createPlatformRequest("/unknown"), /not supported by the selected Platform Companion/);
});
