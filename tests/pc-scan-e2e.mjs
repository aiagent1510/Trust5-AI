// Real Chromium E2E test for the Settings → PC scanner card.
// Uses the real local Trust5 service with a fixed read-only scan result (the
// scanner code itself is tested in service/system-scan.test.mjs and here runs
// through the same /system/scan route the real Companion scanner uses).
//
// Run: LD_LIBRARY_PATH=/tmp/chrome-libs/usr/lib/x86_64-linux-gnu \
//        FONTCONFIG_FILE=/tmp/chrome-libs/fonts.conf node tests/pc-scan-e2e.mjs

import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createService } from "../service/server.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-pcscan-e2e-"));
const serviceDir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-pcscan-service-"));
fs.mkdirSync(path.join(root, "logs"), { recursive: true });

const steps = [];
function pass(name, detail = "") {
  steps.push(name);
  console.log(`  ok  ${name}${detail ? ` — ${detail}` : ""}`);
}

const scanFixture = {
  schemaVersion: 1,
  scannedAt: "2026-12-20T12:00:00.000Z",
  machine: { hostname: "trust5-e2e-pc", platform: "win32", release: "10.0.26100", architecture: "x64", uptimeSeconds: 90061 },
  hardware: {
    cpu: { model: "AMD Ryzen 9 7950X", logicalCores: 32 },
    memory: { totalBytes: 64 * 1024 ** 3, freeBytes: 20 * 1024 ** 3 },
    gpu: [{ name: "NVIDIA RTX 4090", driverVersion: "560.94", memoryBytes: 24 * 1024 ** 3 }],
    disks: [{ name: "C:", totalBytes: 2000 ** 3, freeBytes: 700 ** 3 }],
    volumes: [{ device: "C:", label: "Windows", sizeBytes: 2000 ** 3, freeBytes: 700 ** 3 }],
    physicalDisks: [{ model: "Samsung 990 Pro", status: "OK", interface: "NVMe", sizeBytes: 2000 ** 3 }],
    storageDevices: [{ model: "Samsung 990 Pro", healthStatus: "Healthy", operationalStatus: "OK", temperatureC: 41 }],
    battery: { name: "Test battery", chargePercent: 87, status: 2 },
    eventHealth: { available: true, critical: 0, error: 2, latest: [{ provider: "Disk", eventId: 7, message: "Test disk event" }] },
    gpuTelemetry: [{ name: "NVIDIA RTX 4090", temperatureC: 45, memoryUsedMiB: 512, memoryTotalMiB: 24564, driverVersion: "560.94" }],
    storageInventoryAvailable: true,
  },
  runtimes: [
    { id: "node", name: "Node.js", available: true, location: "C:\\Program Files\\nodejs\\node.exe", version: "v22.1.0" },
    { id: "docker", name: "Docker", available: false },
  ],
  installedApps: [{ id: "vscode", name: "Visual Studio Code", installed: true, location: "C:\\Program Files\\Microsoft VS Code\\Code.exe" }],
  aiServices: [
    { id: "ollama", name: "Ollama", available: true, models: ["gemma4:e4b", "qwen2.5-coder:7b"] },
    { id: "lm-studio", name: "LM Studio", available: false, status: "unavailable" },
  ],
  networkInterfaces: [{ name: "Wi-Fi", family: "IPv4", address: "192.168.1.50" }],
  scanScope: "This computer only. No network discovery, credential inspection, file-content scanning or remote access is performed.",
};

let service;
let context;
let failed = false;

try {
  service = createService({
    dataDir: serviceDir,
    token: "pcscan-e2e-token",
    quiet: true,
    systemScan: { scan: async () => scanFixture },
  });
  const info = await service.listen(0);
  pass("local Trust5 service is running with the PC scanner route", info.url);

  context = await chromium.launchPersistentContext(profileDir, {
    headless: true,
    channel: "chromium",
    viewport: { width: 1280, height: 1200 },
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`, "--no-sandbox", "--disable-dev-shm-usage"],
  });
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent("serviceworker", { timeout: 30000 });
  const extensionId = new URL(worker.url()).host;
  pass("extension loaded in Chromium", `id ${extensionId}`);

  const page = await context.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });

  await page.goto(`chrome-extension://${extensionId}/src/options/options.html`);
  await page.waitForSelector("#sec-pc-scan", { timeout: 15000 });
  await page.locator("#sec-pc-scan > summary").click();
  await page.locator("#sec-scanner > summary").click();
  await page.waitForFunction(
    () => (document.getElementById("inventory-results")?.innerHTML || "").trim().length > 0,
    null,
    { timeout: 15000 },
  );

  // 1. Card text and safety.
  const safetyText = await page.locator("#sec-pc-scan .scanner-safety").innerText();
  assert.match(safetyText, /read-only/i);
  assert.match(safetyText, /does not read API keys/i);
  assert.match(safetyText, /127\.0\.0\.1:11434/);
  const railLink = await page.locator('a.rail[href="#sec-pc-scan"], nav.rail a[href="#sec-pc-scan"]').count();
  assert.ok(railLink >= 1, "rail link to PC scanner is missing");
  pass("PC scanner card shows safety and limits");

  // 2. Without the service settings it asks for them clearly.
  await page.locator("#pc-scan-run").click();
  await page.waitForFunction(
    () => /Set the local service URL and token/.test(document.getElementById("pc-scan-status")?.textContent || ""),
    null,
    { timeout: 5000 },
  );
  pass("PC scan asks for the service URL and token first");

  // 3. Run the scan through the real service.
  await page.locator("#scanner-service-url").fill(info.url);
  await page.locator("#scanner-token").fill("pcscan-e2e-token");
  await page.locator("#pc-scan-run").click();
  await page.waitForFunction(
    () => /Scan completed/.test(document.getElementById("pc-scan-status")?.textContent || ""),
    null,
    { timeout: 15000 },
  );
  const statusText = await page.locator("#pc-scan-status").innerText();
  assert.match(statusText, /Local AI services available: 1/);
  assert.match(statusText, /This computer only/);
  pass("Scan this PC / Laptop calls the real service and completes", statusText.trim());

  // 4. Results show the machine, hardware, AI services, apps, tools and network.
  const resultsText = await page.locator("#pc-scan-results").innerText();
  for (const expected of [
    "trust5-e2e-pc", "win32", "AMD Ryzen 9 7950X", "64.0 GB total", "NVIDIA RTX 4090",
    "Samsung 990 Pro", "41°C", "Test battery", "87% remaining", "2 error events",
    "Ollama", "Available", "gemma4:e4b", "qwen2.5-coder:7b", "LM Studio", "Not detected",
    "Visual Studio Code", "Node.js", "Detected", "Docker", "Wi-Fi", "192.168.1.50",
    "This computer only", "No network discovery",
  ]) {
    assert.ok(resultsText.includes(expected), `PC scan results should include "${expected}"`);
  }
  const html = await page.locator("#pc-scan-results").innerHTML();
  assert.ok(!/<script/i.test(html), "results must not inject scripts");
  pass("results render hardware, disks, AI models, apps, tools and network interfaces");

  // 5. Wrong token is a clear error, not a broken page.
  await page.locator("#scanner-token").fill("wrong-token");
  await page.locator("#pc-scan-run").click();
  await page.waitForFunction(
    () => /Wrong service token/.test(document.getElementById("pc-scan-status")?.textContent || ""),
    null,
    { timeout: 10000 },
  );
  await page.locator("#scanner-token").fill("pcscan-e2e-token");
  pass("wrong service token shows a clear message");

  // 6. Screenshot and zero errors.
  await page.locator("#sec-pc-scan").screenshot({ path: path.join(root, "logs", "pc-scanner-options.png") });
  const realPageErrors = pageErrors.filter((m) => !/favicon/i.test(m));
  const realConsoleErrors = consoleErrors.filter((m) => !/favicon|ERR_FILE_NOT_FOUND|401 \(Unauthorized\)/i.test(m));
  assert.deepEqual(realPageErrors, [], `page errors: ${realPageErrors.join(" | ")}`);
  assert.deepEqual(realConsoleErrors, [], `console errors: ${realConsoleErrors.join(" | ")}`);
  pass("no page errors or unexpected console errors in the PC scanner card");
} catch (err) {
  failed = true;
  console.error(`\n  FAIL  ${err && err.message ? err.message : err}`);
  if (err && err.stack) console.error(String(err.stack).split("\n").slice(0, 5).join("\n"));
  if (steps.length) console.error(`  passed before the failure: ${steps.join("; ")}`);
} finally {
  try { await context?.close(); } catch { /* closed */ }
  try { await service?.close(); } catch { /* closed */ }
  fs.rmSync(profileDir, { recursive: true, force: true });
  fs.rmSync(serviceDir, { recursive: true, force: true });
}

if (failed) {
  console.error("\npc scanner e2e: FAILED");
  process.exit(1);
}
console.log(`\npc scanner e2e: PASSED (${steps.length} checks)`);
