const test = require("node:test");
const assert = require("node:assert/strict");
const { createServer, authorized } = require("./server");

const TOKEN = "a".repeat(64);
async function withServer(t, options = {}) {
    const server = createServer({
        token: TOKEN,
        extensionId: "abcdefghijklmnopabcdefghijklmnop",
        store: {
            listTasks: async () => [{ id: "work_test_01", status: "queued" }],
            addTask: async (task) => ({ ...task, status: "queued" }),
            changeTask: async (id, action) => ({ id, status: action === "pause" ? "paused" : action === "resume" ? "queued" : "cancelled" }),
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
});

test("extension origin is allowlisted and receives CORS headers", async (t) => {
    const base = await withServer(t);
    const origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
    const allowed = await fetch(base + "/v1/health", { headers: { Origin: origin } });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers.get("access-control-allow-origin"), origin);
    const denied = await fetch(base + "/v1/health", { headers: { Origin: "https://evil.example" } });
    assert.equal(denied.status, 403);
});

test("task submission rejects malformed JSON and unauthenticated writes", async (t) => {
    const base = await withServer(t);
    const denied = await fetch(base + "/v1/tasks", { method: "POST", body: "{}" });
    assert.equal(denied.status, 401);
    const malformed = await fetch(base + "/v1/tasks", { method: "POST", headers: { Authorization: "Bearer " + TOKEN, "Content-Type": "application/json" }, body: "{" });
    assert.equal(malformed.status, 400);
});
