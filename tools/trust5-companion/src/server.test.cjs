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

test("desktop action routes require auth and return only allowlisted results", async (t) => {
    const calls = [];
    const base = await withServer(t, {
        desktopActions: {
            catalog: () => [{ type: "desktop.list_windows", readOnly: true }],
            execute: async (action) => { calls.push(action); return { type: action.type, windows: [] }; },
        },
    });
    const headers = { Authorization: "Bearer " + TOKEN, "Content-Type": "application/json" };
    assert.equal((await fetch(base + "/v1/desktop/actions")).status, 401);
    const catalog = await (await fetch(base + "/v1/desktop/actions", { headers })).json();
    assert.equal(catalog.actions[0].type, "desktop.list_windows");
    const result = await fetch(base + "/v1/desktop/actions", { method: "POST", headers, body: JSON.stringify({ type: "desktop.list_windows" }) });
    assert.equal(result.status, 200);
    assert.equal((await result.json()).ok, true);
    assert.equal(calls[0].type, "desktop.list_windows");
    const blocked = await withServer(t, {
        desktopActions: {
            catalog: () => [],
            execute: async () => { const error = new Error("Desktop actions are available only on Windows."); error.code = "WINDOWS_ONLY"; throw error; },
        },
    });
    const unavailable = await fetch(blocked + "/v1/desktop/actions", { method: "POST", headers, body: "{}" });
    assert.equal(unavailable.status, 501);
});

test("DPAPI secret vault routes store, list, reveal and delete named secrets", async (t) => {
    const data = new Map();
    const secretVault = {
        list: async () => [...data.keys()].sort(),
        get: async (name) => data.has(name) ? data.get(name) : null,
        set: async (name, value) => { data.set(name, value); return { name, stored: true }; },
        remove: async (name) => ({ name, removed: data.delete(name) }),
    };
    const base = await withServer(t, { secretVault });
    const headers = { Authorization: "Bearer " + TOKEN, "Content-Type": "application/json" };
    assert.equal((await fetch(base + "/v1/secrets/provider.openai")).status, 401);
    assert.equal((await fetch(base + "/v1/secrets/provider.openai", { method: "PUT", headers, body: JSON.stringify({ value: "sk-test" }) })).status, 200);
    assert.deepEqual(await (await fetch(base + "/v1/secrets", { headers })).json(), { secrets: ["provider.openai"] });
    assert.deepEqual(await (await fetch(base + "/v1/secrets/provider.openai", { headers })).json(), { name: "provider.openai", value: "sk-test" });
    const removed = await fetch(base + "/v1/secrets/provider.openai", { method: "DELETE", headers });
    assert.equal((await removed.json()).removed, true);
    assert.equal((await fetch(base + "/v1/secrets/provider.openai", { headers })).status, 404);
});
