const test = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("./server");
const TOKEN = "s".repeat(64);
async function withServer(t, systemScanner) {
    const server = createServer({
        token: TOKEN,
        extensionId: "abcdefghijklmnopabcdefghijklmnop",
        systemScanner
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    return "http://127.0.0.1:" + server.address().port;
}
test("system scan requires Companion authentication and returns only the injected local inventory", async (t) => {
    let scans = 0;
    const inventory = {
        schemaVersion: 1, scannedAt: "2026-12-18T00:00:00.000Z",
        machine: { hostname: "test-host", platform: "win32", release: "10" },
        hardware: { cpu: { model: "Test CPU", logicalCores: 8 }, memory: { totalBytes: 1000, freeBytes: 500 }, gpu: [], disks: [] },
        runtimes: [], installedApps: [], aiServices: [], networkInterfaces: [],
        scanScope: "This computer only."
    };
    const base = await withServer(t, { scan: async () => { scans++; return inventory; } });
    const denied = await fetch(base + "/v1/system/scan");
    assert.equal(denied.status, 401);
    assert.equal(scans, 0);
    const response = await fetch(base + "/v1/system/scan", {
        headers: {
            Authorization: "Bearer " + TOKEN,
            Origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop"
        }
    });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).scan, inventory);
    assert.equal(scans, 1);
});
test("system scan rejects non-allowlisted browser origins", async (t) => {
    const base = await withServer(t, { scan: async () => ({ schemaVersion: 1 }) });
    const response = await fetch(base + "/v1/system/scan", {
        headers: { Authorization: "Bearer " + TOKEN, Origin: "https://untrusted.example" }
    });
    assert.equal(response.status, 403);
});
