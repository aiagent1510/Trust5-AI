"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("./server");

const TOKEN = "desktop-action-test-token-0123456789abcdef";

async function withServer(options, run) {
    const server = createServer({
        token: TOKEN,
        extensionId: "trust5-test-extension",
        autoStartWorker: false,
        desktopActions: options.desktopActions,
    });
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    try {
        const address = server.address();
        await run("http://127.0.0.1:" + address.port);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
}

function headers() {
    return {
        Authorization: "Bearer " + TOKEN,
        Origin: "chrome-extension://trust5-test-extension",
        "Content-Type": "application/json",
    };
}

test("desktop action catalogue requires Companion authentication", async () => {
    await withServer({ desktopActions: { catalog: () => [{ type: "desktop.open_app" }], execute: async () => ({}) } }, async (base) => {
        const denied = await fetch(base + "/v1/desktop/actions");
        assert.equal(denied.status, 401);
        const allowed = await fetch(base + "/v1/desktop/actions", { headers: headers() });
        assert.equal(allowed.status, 200);
        assert.deepEqual((await allowed.json()).actions, [{ type: "desktop.open_app" }]);
    });
});

test("desktop action plan endpoint passes the explicitly confirmed plan to the allowlisted executor", async () => {
    const received = [];
    await withServer({ desktopActions: {
        catalog: () => [],
        execute: async (plan) => { received.push(plan); return { completed: plan.steps.length, steps: [{ type: "desktop.open_app", launched: true }] }; },
    } }, async (base) => {
        const plan = { steps: [{ type: "desktop.open_app", app: "notepad", confirmed: true }] };
        const response = await fetch(base + "/v1/desktop/actions", { method: "POST", headers: headers(), body: JSON.stringify(plan) });
        assert.equal(response.status, 200);
        const body = await response.json();
        assert.equal(body.ok, true);
        assert.equal(body.result.completed, 1);
        assert.deepEqual(received, [plan]);
    });
});
