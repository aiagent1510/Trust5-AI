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
test("update check requires token and returns channel/version metadata", async t => {
  const b = await start(t, { updateManager: { check: async () => ({ currentVersion: "0.1.0", updateAvailable: true, latestVersion: "0.2.0" }) } });
  assert.equal((await fetch(b + "/v1/update/check")).status, 401);
  const r = await fetch(b + "/v1/update/check", { headers: { Authorization: "Bearer " + TOKEN } });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).update.updateAvailable, true);
});
test("health advertises implemented local scan and adapter endpoints", async t => {
  const b = await start(t);
  const h = await (await fetch(b + "/v1/health")).json();
  assert.ok(h.capabilities.includes("read-only-local-system-inventory"));
  assert.ok(h.capabilities.includes("paired-companion-network-inventory"));
});
