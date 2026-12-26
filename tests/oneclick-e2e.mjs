// Real Chromium E2E test for one-click helper setup:
//  - a real local Trust5 helper runs on the default port (47800)
//  - a fresh extension profile has NO saved service URL or token
//  - on install the extension pairs with the helper by itself, scans this PC,
//    tests the found key, and fills the Key Vault and provider card
//  - the full key never appears in the scan state or the page
//
// Run: LD_LIBRARY_PATH=/tmp/chrome-libs/usr/lib/x86_64-linux-gnu \
//        FONTCONFIG_FILE=/tmp/chrome-libs/fonts.conf \
//        node tests/oneclick-e2e.mjs

import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createService } from "../service/server.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-oneclick-e2e-"));
const serviceDir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-oneclick-service-"));
const pcDir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-oneclick-pc-"));
const HELPER_PORT = 47800;
const HELPER_URL = `http://127.0.0.1:${HELPER_PORT}`;

const steps = [];
function pass(name, detail = "") {
  steps.push(name);
  console.log(`  ok  ${name}${detail ? ` — ${detail}` : ""}`);
}

async function waitFor(check, timeoutMs = 30000, intervalMs = 250) {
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
const GOOGLE_KEY = "AIzaOneClickPCGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGG1111";
fs.writeFileSync(path.join(pcDir, ".env"), `GEMINI_API_KEY=${GOOGLE_KEY}\n`);

const fakeProvider = http.createServer((req, res) => {
  const send = (status, body) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const u = new URL(req.url, "http://127.0.0.1");
  if (u.pathname === "/google/models") {
    if (u.searchParams.get("key") === GOOGLE_KEY) return send(200, { models: [{ name: "models/gemini-oneclick" }] });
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
  let info;
  try {
    info = await service.listen(HELPER_PORT, "127.0.0.1");
  } catch (e) {
    throw new Error(`Port ${HELPER_PORT} is busy; close any running Trust5 helper and run this test again. (${e.code || e.message})`);
  }
  assert.equal(info.url, HELPER_URL);
  pass("real local helper is running on the default port", info.url);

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

  // Fresh profile: nothing is connected yet.
  const before = await worker.evaluate(async () => chrome.storage.local.get(["scanServiceSettings", "trust5.autoScanState.v1"]));
  assert.equal(before.scanServiceSettings, undefined, "fresh install has no helper URL or token");
  assert.equal(before["trust5.autoScanState.v1"], undefined, "fresh install has no scan state");

  // Wait for the install-time automatic scan to pair and finish, with no
  // token or URL typed anywhere.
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
    return got.scan && got.scan.at ? got : null;
  }, 30000);
  assert.equal(state.settings.baseUrl, HELPER_URL, "helper URL was filled automatically");
  assert.ok(typeof state.settings.token === "string" && state.settings.token.length >= 16, "helper token was filled automatically");
  assert.equal(state.scan.ok, true, `scan should succeed: ${state.scan.error || ""}`);
  assert.equal(state.scan.addedVault, 1);
  assert.equal(state.scan.addedProviders, 1);
  assert.ok(!JSON.stringify(state.scan).includes(GOOGLE_KEY), "status never stores the full key");
  const card = (state.config.providers || []).find((p) => p.catalogId === "google");
  assert.ok(card, "Google provider card was created automatically");
  assert.equal(card.apiKey, GOOGLE_KEY);
  assert.equal(state.vault.length, 1, "working key is in the Key Vault");
  assert.match(state.scan.text, /Added 1 key to the Key Vault/);
  const savedId = fs.readFileSync(path.join(serviceDir, "extension-id.txt"), "utf8").trim();
  assert.equal(savedId, extensionId, "helper remembers the extension id for the Windows launcher");
  pass("fresh install pairs by itself, scans and fills the vault and provider card", state.scan.text);

  // Settings shows the connection and the last automatic scan.
  await page.waitForFunction(
    () => (document.getElementById("scanner-token")?.value || "").length >= 16,
    null,
    { timeout: 5000 },
  );
  assert.equal(await page.locator("#scanner-service-url").inputValue(), HELPER_URL);
  await page.waitForFunction(
    () => /Last automatic scan.*Added 1 key/.test(document.getElementById("scanner-autostart-status")?.textContent || ""),
    null,
    { timeout: 5000 },
  );
  const bodyText = await page.locator("body").innerText();
  assert.ok(!bodyText.includes(GOOGLE_KEY), "full key must never appear on the page");
  await page.locator("#sec-scanner").screenshot({ path: path.join(root, "logs", "oneclick-scanner.png") });
  pass("Settings shows the auto-connected helper and the scan result");

  // An old shortcut or bookmark can open sidepanel.html in a full browser tab.
  // That must show one notice and no second copy of the chat and scanner.
  const tabPage = await context.newPage();
  tabPage.on("pageerror", (err) => pageErrors.push(err.message));
  tabPage.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  await tabPage.goto(`chrome-extension://${extensionId}/src/sidepanel/sidepanel.html?autoscan=1`, { waitUntil: "domcontentloaded" });
  await tabPage.waitForSelector("#tab-notice:not([hidden])", { timeout: 15000 });
  assert.equal(await tabPage.locator("#palette-input").isVisible(), false, "no second panel in the tab");
  assert.equal(await tabPage.locator("#messages").isVisible(), false, "no second chat in the tab");
  assert.equal(await tabPage.locator("#tab-open-panel").isVisible(), true, "notice has an Open side panel button");
  const tabNoticeText = await tabPage.locator("#tab-notice").innerText();
  assert.match(tabNoticeText, /Chrome side panel/);
  pass("sidepanel.html in a tab shows the side panel notice, not a second app");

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
  console.error("\noneclick e2e: FAILED");
  process.exit(1);
}
console.log(`\noneclick e2e: PASSED (${steps.length} checks)`);
