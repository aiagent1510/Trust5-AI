// Local service PC / Laptop System Scanner route and wrapper.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createService } from "../service/server.mjs";
import { runSystemScan } from "../service/system-scan.mjs";

function makeFixture() {
  return {
    schemaVersion: 1,
    scannedAt: "2026-12-20T12:00:00.000Z",
    machine: { hostname: "trust5-pc", platform: "linux", release: "6.8.0", architecture: "x64", uptimeSeconds: 90061 },
    hardware: {
      cpu: { model: "Test Ryzen 9", logicalCores: 16 },
      memory: { totalBytes: 32 * 1024 ** 3, freeBytes: 12 * 1024 ** 3 },
      gpu: [{ name: "Test RTX 4090", driverVersion: "560.1", memoryBytes: 24 * 1024 ** 3 }],
      disks: [{ name: "/", totalBytes: 1000 ** 3, freeBytes: 400 ** 3 }],
      volumes: [{ device: "/", label: "Root", sizeBytes: 1000 ** 3, freeBytes: 400 ** 3 }],
      physicalDisks: [{ model: "Test NVMe", status: "OK", interface: "NVMe", sizeBytes: 1000 ** 3 }],
      storageDevices: [{ model: "Test NVMe", healthStatus: "Healthy", operationalStatus: "OK", temperatureC: 38 }],
      battery: { name: "Test battery", chargePercent: 87, status: 2 },
      eventHealth: { available: true, critical: 0, error: 1, latest: [{ provider: "Disk", eventId: 7, message: "Test event" }] },
      gpuTelemetry: [{ name: "Test RTX 4090", temperatureC: 41, memoryUsedMiB: 300, memoryTotalMiB: 24000, driverVersion: "560.1" }],
      storageInventoryAvailable: true,
    },
    runtimes: [{ id: "node", name: "Node.js", available: true, location: "/usr/bin/node", version: "v22.1.0" }],
    installedApps: [{ id: "vscode", name: "Visual Studio Code", installed: true, location: "/opt/code" }],
    aiServices: [
      { id: "ollama", name: "Ollama", available: true, models: ["gemma4:e4b"] },
      { id: "lm-studio", name: "LM Studio", available: false, status: "unavailable" },
    ],
    networkInterfaces: [{ name: "eth0", family: "IPv4", address: "192.168.1.50" }],
    scanScope: "This computer only. No network discovery, credential inspection, file-content scanning or remote access is performed.",
  };
}

test("PC system scan route: auth, CORS preflight, GET and POST, health flag", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-system-scan-"));
  let scans = 0;
  const fixture = makeFixture();
  const app = createService({
    dataDir: join(dir, "data"),
    token: "system-scan-token",
    systemScan: { scan: async () => { scans++; return fixture; } },
  });
  const info = await app.listen(0);
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });

  const health = await (await fetch(`${info.url}/health`)).json();
  assert.equal(health.systemScan, true);

  const noAuth = await fetch(`${info.url}/system/scan`);
  assert.equal(noAuth.status, 401);
  const wrong = await fetch(`${info.url}/system/scan`, { headers: { authorization: "Bearer wrong" } });
  assert.equal(wrong.status, 401);

  const pre = await fetch(`${info.url}/system/scan`, {
    method: "OPTIONS",
    headers: {
      origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
      "access-control-request-method": "GET",
      "access-control-request-headers": "authorization",
    },
  });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("access-control-allow-origin"), "chrome-extension://abcdefghijklmnopabcdefghijklmnop");
  assert.match(pre.headers.get("access-control-allow-methods") || "", /GET/);
  assert.match(pre.headers.get("access-control-allow-methods") || "", /POST/);
  assert.match(pre.headers.get("access-control-allow-headers") || "", /authorization/i);
  const webPre = await fetch(`${info.url}/system/scan`, {
    method: "OPTIONS",
    headers: { origin: "https://evil.example", "access-control-request-method": "GET" },
  });
  assert.equal(webPre.headers.get("access-control-allow-origin"), null);

  const getRes = await fetch(`${info.url}/system/scan`, { headers: { authorization: "Bearer system-scan-token" } });
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get("access-control-allow-origin"), null, "no browser origin, no CORS echo");
  const body = await getRes.json();
  assert.deepEqual(body, fixture);
  const postRes = await fetch(`${info.url}/system/scan`, { method: "POST", headers: { authorization: "Bearer system-scan-token" } });
  assert.equal(postRes.status, 200);
  assert.equal(scans, 2);
  assert.ok(!(await postRes.text()).includes("system-scan-token"));
});

test("PC system scan route: scanner failure is a clean 500 without raw details", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-system-scan-fail-"));
  const app = createService({
    dataDir: join(dir, "data"),
    token: "t",
    quiet: true,
    systemScan: { scan: async () => { throw new Error("secret internal detail: do-not-leak"); } },
  });
  const info = await app.listen(0);
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
  const res = await fetch(`${info.url}/system/scan`, { headers: { authorization: "Bearer t" } });
  assert.equal(res.status, 500);
  const text = await res.text();
  assert.ok(!text.includes("do-not-leak"));
  assert.equal(JSON.parse(text).error.code, "scan_failed");
});

test("runSystemScan wrapper uses the GitHub/Companion system scanner code", async () => {
  const fakeOs = {
    platform: () => "linux", hostname: () => "wrap-host", release: () => "6.0", arch: () => "x64", uptime: () => 10,
    cpus: () => [{ model: "Wrap CPU" }], totalmem: () => 2048, freemem: () => 1024,
    networkInterfaces: () => ({ lo: [{ internal: true, family: "IPv4", address: "127.0.0.1" }], eth0: [{ internal: false, family: "IPv4", address: "10.0.0.5" }] }),
  };
  const result = await runSystemScan({
    os: fakeOs,
    platform: "linux",
    env: { SECRET_TOKEN: "must-not-be-read" },
    fs: { access: async () => { throw new Error("missing"); } },
    execFile: async (file, args) => {
      if (file === "which" && args[0] === "node") return { stdout: "/usr/bin/node\n" };
      if (file === "df") return { stdout: "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda 1000 200 800 20% /\n" };
      if (file === "node") return { stdout: "v22.1.0\n" };
      throw new Error("not found");
    },
    fetch: async (url) => {
      if (url.includes("11434")) return { ok: true, status: 200, json: async () => ({ models: [{ name: "gemma4:e4b" }] }) };
      return { ok: false, status: 404, json: async () => ({}) };
    },
    scanStorage: async () => ({ available: false, volumes: [], physicalDisks: [], storageDevices: [], gpus: [], battery: null, eventHealth: null, gpuTelemetry: [] }),
  });
  assert.equal(result.machine.hostname, "wrap-host");
  assert.equal(result.hardware.cpu.model, "Wrap CPU");
  assert.equal(result.runtimes.find((r) => r.id === "node").available, true);
  assert.equal(result.aiServices.find((s) => s.id === "ollama").models[0], "gemma4:e4b");
  assert.equal(result.networkInterfaces.length, 1);
  assert.equal(result.networkInterfaces[0].address, "10.0.0.5");
  assert.match(result.scanScope, /No network discovery/);
  assert.ok(!JSON.stringify(result).includes("must-not-be-read"));
});
