// Real Chromium E2E test for automatic key handling:
//  - found working keys are auto-added to the right provider card
//  - several keys for one provider stack in its key pool
//  - the "Auto scan PC + network" button finds SSH servers and scans them
//  - the key pool shows masked keys and can remove an extra key
//
// Run: LD_LIBRARY_PATH=/tmp/chrome-libs/usr/lib/x86_64-linux-gnu \
//        FONTCONFIG_FILE=/tmp/chrome-libs/fonts.conf \
//        node tests/autokeys-e2e.mjs

import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createService } from "../service/server.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-autokeys-e2e-"));
const serviceDir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-autokeys-service-"));
const pcDir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-autokeys-pc-"));
fs.mkdirSync(path.join(root, "logs"), { recursive: true });

const steps = [];
function pass(name, detail = "") {
  steps.push(name);
  console.log(`  ok  ${name}${detail ? ` — ${detail}` : ""}`);
}

// Fake keys. They only ever go to the local mock provider server below.
const GOOGLE_KEY_1 = "AIzaAutoKeyOneCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC";
const GOOGLE_KEY_2 = "AIzaAutoKeyTwoDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD";
const OPENAI_KEY = "sk-proj-autokeysEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE";

const fakeProvider = http.createServer((req, res) => {
  const send = (status, body) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const u = new URL(req.url, "http://127.0.0.1");
  if (u.pathname === "/google/models") {
    const key = u.searchParams.get("key") || "";
    if ([GOOGLE_KEY_1, GOOGLE_KEY_2].includes(key)) return send(200, { models: [{ name: "models/gemini-2.0-flash" }, { name: "models/gemini-2.5-pro" }] });
    return send(401, { error: "bad key" });
  }
  if (u.pathname === "/openai/models") {
    if (req.headers.authorization === `Bearer ${OPENAI_KEY}`) return send(200, { data: [{ id: "gpt-auto-1" }] });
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
    token: "autokeys-e2e-token",
    quiet: true,
    providerEnv: {
      GEMINI_API_KEY: GOOGLE_KEY_1,
      GOOGLE_API_KEY: GOOGLE_KEY_2,
      PATH: process.env.PATH || "",
    },
    scannerEndpoints: {
      google: { url: `${fakeBase}/google/models`, header: "query" },
      openai: { url: `${fakeBase}/openai/models`, header: "bearer" },
    },
    scannerDeps: {
      discoveryDeps: { pcRoots: [pcDir], maxPcFiles: 50, maxPcMs: 2000 },
      pcRoots: [pcDir],
      pcLimits: { maxFiles: 50, maxMs: 2000 },
      discoverNetwork: async () => [
        { name: "srv.local", host: "srv.local", user: "alice", port: 22, keyPath: "", password: "", paths: ["$HOME"], shell: "posix" },
      ],
      runRemote: async (target) => ({
        ok: true,
        filesRead: 2,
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

  const page = await context.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });

  await page.goto(`chrome-extension://${extensionId}/src/options/options.html`);
  await page.waitForSelector("#sec-inventory", { timeout: 15000 });
  await page.locator("#sec-inventory > summary").click();
  await page.locator("#sec-scanner > summary").click();
  await page.waitForFunction(
    () => (document.getElementById("inventory-results")?.innerHTML || "").trim().length > 0,
    null,
    { timeout: 15000 },
  );

  // 1. Two working Gemini keys from the service environment auto-add to ONE
  // provider card, stacked in its key pool.
  await page.locator("#scanner-service-url").fill(info.url);
  await page.locator("#scanner-token").fill("autokeys-e2e-token");
  assert.equal(await page.locator("#inventory-autoadd").isChecked(), true, "auto-add should be on by default");
  await page.locator("#inventory-scan").click();
  await page.waitForFunction(
    () => /Saved 2 working keys/.test(document.getElementById("inventory-status")?.textContent || ""),
    null,
    { timeout: 20000 },
  );
  const invStatus = (await page.locator("#inventory-status").innerText()).trim();
  assert.match(invStatus, /Auto-added 2 keys to 1 provider card/);

  const state1 = await page.evaluate(async () => {
    const got = await chrome.storage.local.get(["trust5.config.v1", "trust5.vault.v1"]);
    const cfg = got["trust5.config.v1"] || {};
    return { providers: cfg.providers || [], activeProviderId: cfg.activeProviderId || null, vault: got["trust5.vault.v1"] || [] };
  });
  const googleCards = state1.providers.filter((p) => p.catalogId === "google");
  assert.equal(googleCards.length, 1, "one provider card, not two");
  assert.equal(googleCards[0].keys.length, 2, "both keys are stacked in the pool");
  assert.equal(googleCards[0].apiKey, GOOGLE_KEY_1, "first key stays primary");
  assert.equal(googleCards[0].model, "gemini-3.5-flash-lite", "new Google cards start on the catalog default model");
  assert.equal(state1.vault.length, 2, "both working keys are in the vault too");
  assert.equal(state1.activeProviderId, googleCards[0].id, "first auto-added provider becomes active");
  pass("two working keys auto-add onto one provider card and stack in the pool", invStatus);

  // 2. The provider card shows the pool with masked keys only, and can remove
  // an extra key.
  const pool = page.locator(`.provider[data-id="${googleCards[0].id}"] .key-pool`);
  await pool.waitFor({ state: "visible", timeout: 5000 });
  const poolText = await pool.innerText();
  assert.match(poolText, /Key pool: 2 keys/);
  assert.match(poolText, /\(primary\)/);
  const bodyText = await page.locator("body").innerText();
  for (const key of [GOOGLE_KEY_1, GOOGLE_KEY_2, OPENAI_KEY]) {
    assert.ok(!bodyText.includes(key), "full key must never appear in the page");
  }
  const googleKeyInput = await page.locator(`.provider[data-id="${googleCards[0].id}"] .api-key`).inputValue();
  assert.equal(googleKeyInput, GOOGLE_KEY_1, "primary key stays editable in the key field");
  pass("provider card shows a masked key pool");

  await page.locator(`.provider[data-id="${googleCards[0].id}"] .key-chip-remove`).click();
  await page.waitForFunction(
    (id) => {
      const cards = [...document.querySelectorAll(".provider")];
      const card = cards.find((c) => c.dataset.id === id);
      return card && /Key pool:/.test(card.querySelector(".key-pool")?.textContent || "") === false;
    },
    googleCards[0].id,
    { timeout: 5000 },
  );
  const keysAfterRemove = await page.evaluate(async () => {
    const cfg = (await chrome.storage.local.get("trust5.config.v1"))["trust5.config.v1"] || {};
    return (cfg.providers || []).find((p) => p.catalogId === "google")?.keys?.length ?? -1;
  });
  assert.equal(keysAfterRemove, 1, "removing the extra key leaves the primary key");
  pass("extra key can be removed from the pool without touching the primary");

  // 3. Auto scan PC + network finds an SSH server, scans it, tests its key and
  // auto-adds it to the correct provider card.
  await page.locator("#scanner-roots").fill("");
  await page.locator("#scanner-targets").fill("");
  assert.equal(await page.locator("#scanner-autoadd").isChecked(), true, "scanner auto-add should be on by default");
  await page.locator("#scanner-auto").click();
  await page.waitForFunction(
    () => /Done\./.test(document.getElementById("scanner-status")?.textContent || ""),
    null,
    { timeout: 30000 },
  );
  const scanStatus = (await page.locator("#scanner-status").innerText()).trim();
  const scanResults = await page.locator("#scanner-results").innerText();
  assert.match(scanStatus, /1 working key saved to the Key Vault/);
  assert.match(scanStatus, /Auto-added 1 key to 1 provider card/);
  assert.match(scanResults, /Servers found on your network: alice@srv\.local/);
  assert.ok(!scanResults.includes(OPENAI_KEY) && !scanStatus.includes(OPENAI_KEY), "full key never shown");

  const state2 = await page.evaluate(async () => {
    const cfg = (await chrome.storage.local.get("trust5.config.v1"))["trust5.config.v1"] || {};
    return { providers: cfg.providers || [] };
  });
  const openaiCard = state2.providers.find((p) => p.catalogId === "openai");
  assert.ok(openaiCard, "OpenAI provider card auto-created after the network scan");
  assert.equal(openaiCard.apiKey, OPENAI_KEY);
  assert.equal(openaiCard.keys.length, 1);
  assert.deepEqual(openaiCard.models, ["gpt-auto-1"]);
  assert.equal(openaiCard.model, "gpt-auto-1", "a blank default model is filled from the tested key's model list");
  pass("Auto scan PC + network finds a server, tests its key and auto-adds it", scanStatus);

  // 4. Screenshot and zero errors.
  await page.locator("#sec-providers").screenshot({ path: path.join(root, "logs", "autokeys-providers.png") });
  await page.locator("#sec-scanner").screenshot({ path: path.join(root, "logs", "autokeys-scanner.png") });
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
  console.error("\nautokeys e2e: FAILED");
  process.exit(1);
}
console.log(`\nautokeys e2e: PASSED (${steps.length} checks)`);
