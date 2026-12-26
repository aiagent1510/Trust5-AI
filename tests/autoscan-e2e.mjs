// Real Chromium E2E test for the in-app automatic API key scan:
//  - Settings has the startup-scan controls and saves extra network ranges
//  - when the browser starts again, Trust5 scans this PC + network by itself
//    and fills the Key Vault and provider cards with the working keys
//  - the side panel has a manual "Find API keys on PC & network" action
//
// Run: LD_LIBRARY_PATH=/tmp/chrome-libs/usr/lib/x86_64-linux-gnu \
//        FONTCONFIG_FILE=/tmp/chrome-libs/fonts.conf \
//        node tests/autoscan-e2e.mjs

import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createService } from "../service/server.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-autoscan-e2e-"));
const serviceDir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-autoscan-service-"));
const pcDir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-autoscan-pc-"));
fs.mkdirSync(path.join(root, "logs"), { recursive: true });

const steps = [];
function pass(name, detail = "") {
  steps.push(name);
  console.log(`  ok  ${name}${detail ? ` — ${detail}` : ""}`);
}

// Fake keys. They only ever go to the local mock provider server below.
const GOOGLE_KEY = "AIzaAutoScanPCEEEEEEEEEEEEEEEEEEEEEEEEEEEEE1111";
const OPENAI_KEY = "sk-proj-" + "autoscanFFFFFFFFFFFFFFFFFFFFFFFFFFFF2222";
fs.writeFileSync(path.join(pcDir, ".env"), `GEMINI_API_KEY=${GOOGLE_KEY}\n`);

const fakeProvider = http.createServer((req, res) => {
  const send = (status, body) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const u = new URL(req.url, "http://127.0.0.1");
  if (u.pathname === "/google/models") {
    if (u.searchParams.get("key") === GOOGLE_KEY) return send(200, { models: [{ name: "models/gemini-auto-scan" }] });
    return send(401, { error: "bad key" });
  }
  if (u.pathname === "/openai/models") {
    if (req.headers.authorization === `Bearer ${OPENAI_KEY}`) return send(200, { data: [{ id: "gpt-auto-scan" }] });
    return send(401, { error: "bad key" });
  }
  return send(404, { error: "not found" });
});
await new Promise((resolve) => fakeProvider.listen(0, "127.0.0.1", resolve));
const fakeBase = `http://127.0.0.1:${fakeProvider.address().port}`;

const discoveredCidrs = [];
let service;
let context;
let failed = false;

try {
  service = createService({
    dataDir: serviceDir,
    token: "autoscan-e2e-token",
    quiet: true,
    providerEnv: { PATH: process.env.PATH || "" },
    scannerEndpoints: {
      google: { url: `${fakeBase}/google/models`, header: "query" },
      openai: { url: `${fakeBase}/openai/models`, header: "bearer" },
    },
    scannerDeps: {
      pcRoots: [pcDir],
      pcLimits: { maxFiles: 50, maxMs: 3000 },
      discoverNetwork: async (opts) => {
        discoveredCidrs.push(opts.extraCidrs);
        return [
          { name: "srv.local", host: "srv.local", user: "alice", port: 22, keyPath: "", password: "", paths: ["$HOME"], shell: "posix" },
        ];
      },
      runRemote: async (target) => ({
        ok: true,
        filesRead: 1,
        candidates: [
          {
            value: OPENAI_KEY,
            providers: ["openai"],
            varNames: ["OPENAI_API_KEY"],
            hits: 1,
            sources: [`${target.user}@${target.host}:/home/alice/.env`],
          },
        ],
      }),
    },
  });
  const info = await service.listen(0);
  pass("local Trust5 service and mock provider server are running", info.url);

  const launch = () =>
    chromium.launchPersistentContext(profileDir, {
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

  // First run: connect the service and set the extra network range.
  context = await launch();
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent("serviceworker", { timeout: 30000 });
  const extensionId = new URL(worker.url()).host;
  let page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/src/options/options.html`);
  await page.waitForSelector("#sec-scanner", { timeout: 15000 });
  await page.locator("#sec-scanner > summary").click();

  assert.equal(await page.locator("#scanner-autostart").isChecked(), true, "startup scan is on by default");
  assert.equal(await page.locator("#scanner-autostart-network").isChecked(), true, "network scan is on by default");
  await page.locator("#scanner-service-url").fill(info.url);
  await page.locator("#scanner-service-url").dispatchEvent("change");
  await page.locator("#scanner-token").fill("autoscan-e2e-token");
  await page.locator("#scanner-token").dispatchEvent("change");
  await page.locator("#scanner-network-cidrs").fill("192.168.50.0/24, 10.20.0.0/24");
  await page.locator("#scanner-network-cidrs").dispatchEvent("change");
  await page.waitForFunction(
    async () => {
      const got = await chrome.storage.local.get(["scanServiceSettings", "trust5.config.v1"]);
      const s = got["trust5.config.v1"]?.settings || {};
      return !!got.scanServiceSettings?.token && s.autoScanCidrs === "192.168.50.0/24, 10.20.0.0/24";
    },
    null,
    { timeout: 10000 },
  );
  await page.locator("#scanner-network-cidrs").fill("10.0.0.0/8");
  await page.locator("#scanner-network-cidrs").dispatchEvent("change");
  await page.waitForFunction(
    () => /Network range not valid/.test(document.getElementById("scanner-status")?.textContent || ""),
    null,
    { timeout: 5000 },
  );
  const badSaved = await page.evaluate(async () => {
    const got = await chrome.storage.local.get("trust5.config.v1");
    return got["trust5.config.v1"]?.settings?.autoScanCidrs || "";
  });
  assert.equal(badSaved, "192.168.50.0/24, 10.20.0.0/24", "a too-large range is rejected and not saved");
  await page.locator("#sec-scanner").screenshot({ path: path.join(root, "logs", "autoscan-settings.png") });
  pass("Settings has startup scan controls and saves extra network ranges");
  await context.close();
  context = null;

  // Second run: browser start triggers the automatic scan by itself.
  context = await launch();
  [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent("serviceworker", { timeout: 30000 });
  const extensionId2 = new URL(worker.url()).host;
  page = await context.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  await page.goto(`chrome-extension://${extensionId2}/src/options/options.html`);
  await page.waitForSelector("#sec-scanner", { timeout: 15000 });
  await page.locator("#sec-scanner > summary").click();
  // Poll from Node: an async waitForFunction predicate can resolve before the
  // startup scan has written its state.
  for (let i = 0; i < 60; i++) {
    const ready = await page.evaluate(async () => {
      const got = await chrome.storage.local.get("trust5.autoScanState.v1");
      return !!(got["trust5.autoScanState.v1"] && got["trust5.autoScanState.v1"].ok);
    });
    if (ready) break;
    if (i === 59) assert.fail("the startup scan did not write a result in 30s");
    await new Promise((r) => setTimeout(r, 500));
  }
  const state = await page.evaluate(async () => {
    const got = await chrome.storage.local.get(["trust5.autoScanState.v1", "trust5.config.v1", "trust5.vault.v1"]);
    return {
      scan: got["trust5.autoScanState.v1"],
      config: got["trust5.config.v1"] || {},
      vault: got["trust5.vault.v1"] || [],
    };
  });
  assert.equal(state.scan.ok, true);
  assert.equal(state.scan.reason, "startup");
  assert.equal(state.scan.addedVault, 2);
  assert.equal(state.scan.addedProviders, 2);
  assert.ok(!JSON.stringify(state.scan).includes(GOOGLE_KEY) && !JSON.stringify(state.scan).includes(OPENAI_KEY), "status never stores full keys");
  const cards = state.config.providers || [];
  const googleCard = cards.find((p) => p.catalogId === "google");
  const openaiCard = cards.find((p) => p.catalogId === "openai");
  assert.ok(googleCard, "PC key auto-created the Google provider card");
  assert.ok(openaiCard, "network key auto-created the OpenAI provider card");
  assert.equal(googleCard.apiKey, GOOGLE_KEY);
  assert.equal(openaiCard.apiKey, OPENAI_KEY);
  assert.equal(state.vault.length, 2, "both working keys are in the Key Vault");
  assert.deepEqual(discoveredCidrs.at(-1), ["192.168.50.0/24", "10.20.0.0/24"], "saved extra ranges reached the network scan");
  assert.match(state.scan.text, /Added 2 keys to the Key Vault/);
  assert.match(state.scan.text, /Network servers scanned: alice@srv\.local/);
  await page.waitForFunction(
    () => /Last automatic scan.*Added 2 keys/.test(document.getElementById("scanner-autostart-status")?.textContent || ""),
    null,
    { timeout: 5000 },
  );
  pass("browser start auto-scans PC + network and fills vault and provider cards", state.scan.text);
  await page.locator("#sec-scanner").screenshot({ path: path.join(root, "logs", "autoscan-status.png") });

  // 3. Side panel: the + menu and command palette have the manual action.
  const panel = await context.newPage();
  panel.on("pageerror", (err) => pageErrors.push(err.message));
  await panel.goto(`chrome-extension://${extensionId2}/src/sidepanel/sidepanel.html?layout=panel`);
  await panel.waitForSelector("#palette-input", { state: "attached", timeout: 15000 });
  assert.equal(await panel.locator("#add-keyscan").count(), 1, "Add menu has the key scan entry");
  await panel.keyboard.press("Control+k");
  await panel.locator("#palette-input").fill("find api keys");
  await panel.waitForSelector(".palette-item.active", { timeout: 5000 });
  const paletteText = await panel.locator("#palette-list").innerText();
  assert.match(paletteText, /Find API keys on PC & network/);
  await panel.keyboard.press("Enter");
  await panel.waitForFunction(
    () => [...document.querySelectorAll(".note")].some((n) => /Scanned \d+ files/.test(n.textContent || "")),
    null,
    { timeout: 30000 },
  );
  const notes = await panel.locator(".note").allInnerTexts();
  const scanNote = notes.find((n) => /Scanned \d+ files/.test(n));
  assert.match(scanNote, /Working: 2/);
  assert.ok(!scanNote.includes(GOOGLE_KEY) && !scanNote.includes(OPENAI_KEY), "panel note never shows a full key");
  pass("side panel palette action runs a manual key scan and reports the result", scanNote.replace(/\s+/g, " ").slice(0, 180));

  const realPageErrors = pageErrors.filter((m) => !/favicon/i.test(m));
  const realConsoleErrors = consoleErrors.filter((m) => !/favicon|ERR_FILE_NOT_FOUND/i.test(m));
  assert.deepEqual(realPageErrors, [], `page errors: ${realPageErrors.join(" | ")}`);
  assert.deepEqual(realConsoleErrors, [], `console errors: ${realConsoleErrors.join(" | ")}`);
  pass("no page errors or console errors");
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
  console.error("\nautoscan e2e: FAILED");
  process.exit(1);
}
console.log(`\nautoscan e2e: PASSED (${steps.length} checks)`);
