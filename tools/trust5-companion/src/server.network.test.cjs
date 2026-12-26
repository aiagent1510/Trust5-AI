const test = require("node:test"), assert = require("node:assert/strict");
const { createServer } = require("./server");
const TOKEN = "a".repeat(64);
async function start(t, extra = {}) {
  const server = createServer({ token: TOKEN, extensionId: "abcdefghijklmnopabcdefghijklmnop", store: { listTasks: async () => [], addTask: async x => x, changeTask: async () => null, stopAll: async () => 0 }, ...extra });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise(r => server.close(r)));
  return "http://127.0.0.1:" + server.address().port;
}
test("system scan requires token and returns real local CPU and memory inventory", async t => {
  const b = await start(t);
  assert.equal((await fetch(b + "/v1/system/scan")).status, 401);
  const r = await fetch(b + "/v1/system/scan", { headers: { Authorization: "Bearer " + TOKEN } });
  assert.equal(r.status, 200);
  const x = (await r.json()).scan;
  assert.ok(x.hardware.cpu.logicalCores > 0);
  assert.ok(x.hardware.memory.totalBytes > 0);
});
test("update check requires token and returns the update manager result", async t => {
  const b = await start(t, { updateManager: { check: async () => ({ currentVersion: "0.1.0", updateAvailable: true, latestVersion: "0.2.0" }) } });
  assert.equal((await fetch(b + "/v1/update/check")).status, 401);
  const r = await fetch(b + "/v1/update/check", { headers: { Authorization: "Bearer " + TOKEN } });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).update.updateAvailable, true);
});
test("paired network host routes are authenticated and use the paired-host manager", async t => {
  const calls = [];
  const networkScanner = {
    listMachines: async () => [{ id: "desktop", name: "Desktop" }],
    discover: async cidr => ({ cidr, candidates: [] }),
    addSshMachine: async v => ({ id: "ssh_laptop", ...v }),
    addCompanionMachine: async v => { calls.push(["add", v.name]); return { id: "desktop", ...v }; },
    scanMachine: async id => { calls.push(["scan", id]); return { machine: { id, status: "online" }, inventory: { schemaVersion: 1 } }; },
    removeMachine: async id => { calls.push(["remove", id]); return true; }
  };
  const b = await start(t, { networkScanner });
  const h = { Authorization: "Bearer " + TOKEN, "Content-Type": "application/json" };
  assert.equal((await fetch(b + "/v1/network/machines")).status, 401);
  assert.deepEqual((await (await fetch(b + "/v1/network/machines", { headers: h })).json()).machines, [{ id: "desktop", name: "Desktop" }]);
  assert.equal((await fetch(b + "/v1/network/machines/companion", { method: "POST", headers: h, body: JSON.stringify({ address: "192.168.1.10", name: "laptop" }) })).status, 201);
  assert.equal((await fetch(b + "/v1/network/machines/desktop", { method: "DELETE", headers: h })).status, 200);
  const scan = await (await fetch(b + "/v1/network/machines/desktop/scan", { method: "POST", headers: h, body: "{}" })).json();
  assert.equal(scan.machine.status, "online");
  assert.deepEqual(calls, [["add", "laptop"], ["remove", "desktop"], ["scan", "desktop"]]);
});
