// Real Chromium E2E test for the in-tool provider inventory card.
// Starts the real local Trust5 service with fake env keys and a local fake
// provider server, loads the unpacked extension, runs discovery from
// Settings → Providers on this PC, and checks the inventory and Key Vault.
//
// Run:   LD_LIBRARY_PATH=/tmp/chrome-libs/usr/lib/x86_64-linux-gnu \
//          FONTCONFIG_FILE=/tmp/chrome-libs/fonts.conf \
//          node tests/inventory-e2e.mjs
// Needs: npx playwright install chromium, plus Chromium system libraries.
// Writes no repo files except a screenshot under logs/.

import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createService } from "../service/server.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-inventory-e2e-"));
const serviceDir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-inventory-service-"));
const pcDir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-inventory-pc-"));
fs.mkdirSync(path.join(root, "logs"), { recursive: true });

const steps = [];
function pass(name, detail = "") {
  steps.push(name);
  console.log(`  ok  ${name}${detail ? ` — ${detail}` : ""}`);
}

// Fake keys. They only ever go to the local fake provider server below.
const OPENAI_KEY = "sk-proj-invAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const GROQ_KEY = "gsk_invBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
const GOOGLE_KEY = "AIzaInvCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC";

// A fixture "PC" for the Scan all PC button. It reuses the fake OpenAI key so
// the run proves the PC walk finds a file while the vault still holds 1 key.
fs.mkdirSync(path.join(pcDir, "Users", "me", "Documents"), { recursive: true });
fs.writeFileSync(path.join(pcDir, "Users", "me", "Documents", "backup-config.txt"), `OPENAI_API_KEY=${OPENAI_KEY}\n`);

// Local fake provider server: OpenAI 200 (only with the right key), Groq 401,
// Google 429.
const fakeProvider = http.createServer((req, res) => {
  const send = (status, body) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const pathname = new URL(req.url, "http://127.0.0.1").pathname;
  if (pathname === "/openai/models") {
    if (req.headers.authorization === `Bearer ${OPENAI_KEY}`) {
      return send(200, { data: [{ id: "gpt-inv-1" }, { id: "gpt-inv-2" }] });
    }
    return send(401, { error: "bad key" });
  }
  if (pathname === "/groq/models") return send(401, { error: "invalid key" });
  if (pathname === "/google/models") return send(429, { error: "rate limited" });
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
    token: "inv-e2e-token",
    quiet: true,
    providerEnv: {
      OPENAI_API_KEY: OPENAI_KEY,
      GROQ_API_KEY: GROQ_KEY,
      GOOGLE_API_KEY: GOOGLE_KEY,
      PATH: process.env.PATH || "",
    },
    scannerEndpoints: {
      openai: { url: `${fakeBase}/openai/models` },
      groq: { url: `${fakeBase}/groq/models` },
      google: { url: `${fakeBase}/google/models` },
    },
    scannerDeps: { discoveryDeps: { pcRoots: [pcDir], maxPcFiles: 500, maxPcMs: 5000 } },
  });
  const info = await service.listen(0);
  pass("local Trust5 service and fake provider server are running", info.url);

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
  assert.match(extensionId, /^[a-p]{32}$/, "extension id looks wrong");
  pass("extension loaded in Chromium", `id ${extensionId}`);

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
  // Wait until options init has wired the inventory card (it renders the empty
  // state through renderInventoryResults during wireInventory()).
  await page.waitForFunction(
    () => (document.getElementById("inventory-results")?.innerHTML || "").trim().length > 0,
    null,
    { timeout: 15000 },
  );

  // 1. Safety and limits text.
  const safetyText = await page.locator("#sec-inventory .scanner-safety").innerText();
  assert.match(safetyText, /environment variables/i, "safety text should mention environment variables");
  assert.match(safetyText, /approved|folders or files you list/i, "safety text should mention approved paths");
  assert.match(safetyText, /masked/i, "safety text should say keys are masked");
  pass("provider inventory card shows safety and limits");

  // 2. Run real discovery through the real service.
  await page.locator("#scanner-service-url").fill(info.url);
  await page.locator("#scanner-token").fill("inv-e2e-token");
  await page.locator("#inventory-paths").fill("");
  assert.equal(await page.locator("#inventory-save").isChecked(), true, "save checkbox should be on");
  await page.locator("#inventory-scan").click();
  try {
    await page.waitForFunction(
      () => /Saved 1 working key|Working: 1/.test(document.getElementById("inventory-status")?.textContent || ""),
      null,
      { timeout: 15000 },
    );
  } catch (e) {
    const dbg = await page.locator("#inventory-status").innerText().catch(() => "(no status)");
    const dbg2 = await page.locator("#inventory-results").innerText().catch(() => "(no results)");
    throw new Error(`inventory scan did not finish: status="${dbg}" results="${dbg2}" pageErrors=${pageErrors.join(" | ")} console=${consoleErrors.join(" | ")}`);
  }
  await page.waitForSelector("#inventory-results table.inv-table tbody tr", { timeout: 15000 });
  const statusText = await page.locator("#inventory-status").innerText();
  assert.match(statusText, /Working: 1/, `unexpected status: ${statusText}`);
  assert.match(statusText, /rate limited: 1/i, `unexpected status: ${statusText}`);
  assert.match(statusText, /rejected: 1/i, `unexpected status: ${statusText}`);
  assert.match(statusText, /Saved 1 working key/i, `unexpected status: ${statusText}`);
  pass("Discover providers uses the real service and saves the working key", statusText.trim());

  // 3. Table headers, rows, models and statuses.
  const headers = await page.locator("#inventory-results table.inv-table thead th").allTextContents();
  assert.deepEqual(
    headers.map((h) => h.trim()),
    ["Provider", "Credential found", "Authentication", "Models discovered", "Status"],
    `unexpected headers: ${headers.join(" | ")}`,
  );
  const rows = page.locator("#inventory-results table.inv-table tbody tr");
  assert.equal(await rows.count(), 3, "table should hold 3 credential rows");
  const tableText = await page.locator("#inventory-results table.inv-table").innerText();
  assert.match(tableText, /works \(2 models\)/, "working row status");
  assert.match(tableText, /rate limited/, "rate limited row status");
  assert.match(tableText, /rejected/, "rejected row status");
  assert.match(tableText, /gpt-inv-1/, "first model name should show");
  assert.match(tableText, /gpt-inv-2/, "second model name should show");
  assert.match(tableText, /openai/i, "provider openai should show");
  assert.match(tableText, /groq/i, "provider groq should show");
  assert.match(tableText, /google/i, "provider google should show");
  const credentialCells = await page.locator("#inventory-results table.inv-table tbody tr td:nth-child(2)").allInnerTexts();
  assert.equal(credentialCells.length, 3);
  for (const cell of credentialCells) {
    const v = cell.trim();
    assert.ok(v.includes("…"), `credential should be masked with an ellipsis: ${v}`);
    assert.ok(v.length < 20, `masked credential should be short: ${v}`);
    assert.ok(![OPENAI_KEY, GROQ_KEY, GOOGLE_KEY].includes(v), "credential cell must not show a full key");
  }
  pass("inventory table has the right headers, rows, models and masked keys");

  // 4. No full keys anywhere in the page body; vault holds only the working key.
  const bodyText = await page.locator("body").innerText();
  for (const [name, key] of [["openai", OPENAI_KEY], ["groq", GROQ_KEY], ["google", GOOGLE_KEY]]) {
    assert.ok(!bodyText.includes(key), `full ${name} key must not appear in the page`);
  }
  const stored = await page.evaluate(async () => {
    const got = await chrome.storage.local.get(["trust5.vault.v1", "scanServiceSettings"]);
    return { vault: got["trust5.vault.v1"] || [], settings: got.scanServiceSettings || null };
  });
  assert.equal(stored.vault.length, 1, `vault should hold exactly 1 key, got ${stored.vault.length}`);
  const row = stored.vault[0];
  assert.equal(row.value, OPENAI_KEY, "vault key should be the working OpenAI key");
  assert.equal(row.providerId, "openai");
  assert.equal(row.lastTest?.result?.ok, true);
  assert.deepEqual(row.lastTest?.result?.models, ["gpt-inv-1", "gpt-inv-2"]);
  assert.ok(stored.settings && stored.settings.baseUrl === info.url, "service URL should be stored");
  assert.equal(stored.settings.token, "inv-e2e-token");
  pass("Key Vault holds only the working key with its models; service settings are saved");

  // 5. Scan all PC: one click, no folders typed, finds the fixture file.
  await page.locator("#inventory-paths").fill("");
  await page.locator("#inventory-scan-pc").click();
  try {
    await page.waitForFunction(
      () => /folders checked:/.test(document.getElementById("inventory-status")?.textContent || ""),
      null,
      { timeout: 20000 },
    );
  } catch (e) {
    const dbg = await page.locator("#inventory-status").innerText().catch(() => "(no status)");
    const dbg2 = await page.locator("#inventory-results").innerText().catch(() => "(no results)");
    throw new Error(`Scan all PC did not finish: status="${dbg}" results="${dbg2}" pageErrors=${pageErrors.join(" | ")} console=${consoleErrors.join(" | ")}`);
  }
  const pcStatus = await page.locator("#inventory-status").innerText();
  assert.match(pcStatus, /Working: 1/, `Scan all PC should find the working key: ${pcStatus}`);
  assert.match(pcStatus, /folders checked: [1-9]\d*/, `Scan all PC should report folders checked: ${pcStatus}`);
  const pcTable = await page.locator("#inventory-results table.inv-table").innerText();
  assert.match(pcTable, /backup-config\.txt/, `PC scan source file should show in the table: ${pcTable}`);
  assert.equal(await page.locator("#inventory-results table.inv-table tbody tr").count(), 3);
  const vaultAfterPc = await page.evaluate(async () => ((await chrome.storage.local.get("trust5.vault.v1"))["trust5.vault.v1"] || []).length);
  assert.equal(vaultAfterPc, 1, "Scan all PC must not duplicate the vault key");
  const pcBody = await page.locator("body").innerText();
  for (const key of [OPENAI_KEY, GROQ_KEY, GOOGLE_KEY]) assert.ok(!pcBody.includes(key), "full key must not appear after PC scan");
  pass("Scan all PC runs with no folders typed and finds the key on disk", pcStatus.trim());

  // 6. A bad listed folder is a visible warning, not a dead run.
  await page.locator("#inventory-paths").fill(path.join(pcDir, "no-such-folder-xyz"));
  await page.locator("#inventory-scan").click();
  try {
    await page.waitForFunction(
      () => /Folder or file not found/.test(document.getElementById("inventory-results")?.innerText || ""),
      null,
      { timeout: 20000 },
    );
  } catch (e) {
    const dbg = await page.locator("#inventory-status").innerText().catch(() => "(no status)");
    const dbg2 = await page.locator("#inventory-results").innerText().catch(() => "(no results)");
    throw new Error(`Missing folder warning did not show: status="${dbg}" results="${dbg2}"`);
  }
  const warnResults = await page.locator("#inventory-results").innerText();
  assert.match(warnResults, /Scan notes:/);
  assert.match(warnResults, /no-such-folder-xyz/);
  assert.equal(await page.locator("#inventory-results table.inv-table tbody tr").count(), 3, "env keys still show after a bad folder");
  const missingStatus = await page.locator("#inventory-status").innerText();
  assert.match(missingStatus, /Working: 1/, `env discovery should still work: ${missingStatus}`);
  await page.locator("#inventory-paths").fill("");
  pass("a missing folder shows a warning and the env scan still finishes");

  // 7. Screenshot and zero errors.
  await page.locator("#sec-inventory").screenshot({ path: path.join(root, "logs", "inventory-options.png") });
  const realPageErrors = pageErrors.filter((m) => !/favicon/i.test(m));
  const realConsoleErrors = consoleErrors.filter((m) => !/favicon|ERR_FILE_NOT_FOUND/i.test(m));
  assert.deepEqual(realPageErrors, [], `page errors: ${realPageErrors.join(" | ")}`);
  assert.deepEqual(realConsoleErrors, [], `console errors: ${realConsoleErrors.join(" | ")}`);
  pass("no page errors or console errors in the inventory card");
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
  console.error("\ninventory e2e: FAILED");
  process.exit(1);
}
console.log(`\ninventory e2e: PASSED (${steps.length} checks)`);
