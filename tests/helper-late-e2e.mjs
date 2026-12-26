// Real Chromium E2E test for the launch order the starter file creates:
//  - Chrome is already open with Trust5, but the helper is not running yet
//  - the helper starts later (like double-clicking Start-Trust5.cmd)
//  - within one minute the extension retries on its alarm, pairs by itself,
//    scans this PC and fills the Key Vault and provider card
//
// Run: LD_LIBRARY_PATH=/tmp/chrome-libs/usr/lib/x86_64-linux-gnu \
//        FONTCONFIG_FILE=/tmp/chrome-libs/fonts.conf \
//        node tests/helper-late-e2e.mjs

import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createService } from "../service/server.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-late-e2e-"));
const serviceDir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-late-service-"));
const pcDir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-late-pc-"));
const HELPER_PORT = 47800;
const HELPER_URL = `http://127.0.0.1:${HELPER_PORT}`;

const steps = [];
function pass(name, detail = "") {
  steps.push(name);
  console.log(`  ok  ${name}${detail ? ` — ${detail}` : ""}`);
}

async function waitFor(check, timeoutMs = 30000, intervalMs = 1000) {
  const until = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < until) {
    try {
      const value = await check();
      if (value) return value;
    } catch (e) {
      lastError = e;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms${lastError ? `: ${lastError.message}` : ""}`);
}

// Fake key. It only ever goes to the local mock provider server below.
const GOOGLE_KEY = "AIzaLateStartPCLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLL1111";
fs.writeFileSync(path.join(pcDir, ".env"), `GEMINI_API_KEY=${GOOGLE_KEY}\n`);

const fakeProvider = http.createServer((req, res) => {
  const send = (status, body) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const u = new URL(req.url, "http://127.0.0.1");
  if (u.pathname === "/google/models") {
    if (u.searchParams.get("key") === GOOGLE_KEY) return send(200, { models: [{ name: "models/gemini-late" }] });
    return send(401, { error: "bad key" });
  }
  return send(404, { error: "not found" });
});
await new Promise((resolve) => fakeProvider.listen(0, "127.0.0.1", resolve));
const fakeBase = `http://127.0.0.1:${fakeProvider.address().port}`;

let service;
let context;
let failed = false;

try {
  // Make sure port 47800 is free before Chrome starts.
  const probe = http.createServer();
  await new Promise((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(HELPER_PORT, "127.0.0.1", resolve);
  });
  await new Promise((resolve) => probe.close(resolve));

  context = await chromium.launchPersistentContext(profileDir, {
    headless: true,
    channel: "chromium",
    viewport: { width: 1280, height: 1100 },
    args: [
      `--disable-extensions-except=${root}`,
      `--load-extension=${root}`,
      "--no-sandbox",
      "--disable-dev-shm-usage",
    ],
  });

  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent("serviceworker", { timeout: 30000 });
  const extensionId = new URL(worker.url()).host;

  // Give the install-time attempt time to fail and schedule its retry alarm.
  await new Promise((resolve) => setTimeout(resolve, 2500));
  const first = await worker.evaluate(async () => chrome.storage.local.get(["scanServiceSettings", "trust5.autoScanState.v1"]));
  assert.equal(first.scanServiceSettings, undefined, "no helper settings before the helper starts");
  assert.equal(first["trust5.autoScanState.v1"], undefined, "no scan state before the helper starts");
  pass("Chrome and Trust5 start with no helper running");

  // Now double-click Start-Trust5.cmd (the helper starts on the default port).
  service = createService({
    dataDir: serviceDir,
    quiet: true,
    providerEnv: { PATH: process.env.PATH || "" },
    scannerEndpoints: {
      google: { url: `${fakeBase}/google/models`, header: "query" },
    },
    scannerDeps: {
      pcRoots: [pcDir],
      pcLimits: { maxFiles: 50, maxMs: 3000 },
      discoverNetwork: async () => [],
    },
  });
  const info = await service.listen(HELPER_PORT, "127.0.0.1");
  assert.equal(info.url, HELPER_URL);
  pass("helper starts later on the default port");

  // Wait for the one-minute retry alarm to pair and scan.
  const page = await context.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  await page.goto(`chrome-extension://${extensionId}/src/options/options.html`);
  await page.waitForSelector("#sec-scanner", { timeout: 15000 });
  await page.locator("#sec-scanner > summary").click();
  const startedAt = Date.now();
  const state = await waitFor(async () => {
    const got = await page.evaluate(async () => {
      const all = await chrome.storage.local.get(["scanServiceSettings", "trust5.autoScanState.v1", "trust5.config.v1", "trust5.vault.v1"]);
      return {
        settings: all.scanServiceSettings || {},
        scan: all["trust5.autoScanState.v1"] || null,
        config: all["trust5.config.v1"] || {},
        vault: all["trust5.vault.v1"] || [],
      };
    });
    return got.scan && got.settings.token ? got : null;
  }, 85000, 1000);
  const waitedSec = Math.round((Date.now() - startedAt) / 100) / 10;

  assert.equal(state.settings.baseUrl, HELPER_URL);
  assert.ok(typeof state.settings.token === "string" && state.settings.token.length >= 16);
  assert.equal(state.scan.ok, true, `scan should succeed: ${state.scan.error || ""}`);
  assert.equal(state.scan.addedVault, 1);
  assert.equal(state.scan.addedProviders, 1);
  assert.ok(!JSON.stringify(state.scan).includes(GOOGLE_KEY), "status never stores the full key");
  const card = (state.config.providers || []).find((p) => p.catalogId === "google");
  assert.ok(card && card.apiKey === GOOGLE_KEY, "Google provider card was created automatically");
  assert.equal(state.vault.length, 1);
  pass("alarm pairs and scans within one minute of the helper starting", `~${waitedSec}s; ${state.scan.text}`);

  const realPageErrors = pageErrors.filter((m) => !/favicon/i.test(m));
  const realConsoleErrors = consoleErrors.filter((m) => !/favicon|ERR_FILE_NOT_FOUND|ERR_CONNECTION_REFUSED/i.test(m));
  assert.deepEqual(realPageErrors, [], `page errors: ${realPageErrors.join(" | ")}`);
  assert.deepEqual(realConsoleErrors, [], `console errors: ${realConsoleErrors.join(" | ")}`);
  pass("no page errors or unexpected console errors");
} catch (err) {
  failed = true;
  console.error(`\n  FAIL  ${err && err.message ? err.message : err}`);
  if (err && err.stack) console.error(String(err.stack).split("\n").slice(0, 5).join("\n"));
  if (steps.length) console.error(`  passed before the failure: ${steps.join("; ")}`);
} finally {
  try {
    await context?.close();
  } catch {
    /* already closed */
  }
  try {
    await service?.close();
  } catch {
    /* already closed */
  }
  await new Promise((resolve) => fakeProvider.close(resolve));
  fs.rmSync(profileDir, { recursive: true, force: true });
  fs.rmSync(serviceDir, { recursive: true, force: true });
  fs.rmSync(pcDir, { recursive: true, force: true });
}

if (failed) {
  console.error("\nhelper-late e2e: FAILED");
  process.exit(1);
}
console.log(`\nhelper-late e2e: PASSED (${steps.length} checks)`);
