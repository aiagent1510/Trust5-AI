// Real Chromium E2E test for the in-tool key scanner card.
// It starts the real local Trust5 service with a fake provider check server,
// loads the unpacked extension, runs a scan from Settings → Key scanner, and
// checks that only the working key lands in the extension Key Vault.
//
// Run:   LD_LIBRARY_PATH=/tmp/chrome-libs/usr/lib/x86_64-linux-gnu \
//          FONTCONFIG_FILE=/tmp/chrome-libs/fonts.conf \
//          node tests/scanner-e2e.mjs
// Needs: npx playwright install chromium, plus Chromium system libraries.
// This test writes no repo files except a screenshot under logs/.

import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createService } from "../service/server.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-scanner-e2e-"));
const serviceDir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-scanner-service-"));
const scanDir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-scanner-files-"));
fs.mkdirSync(path.join(root, "logs"), { recursive: true });

const steps = [];
function pass(name, detail = "") {
  steps.push(name);
  console.log(`  ok  ${name}${detail ? ` — ${detail}` : ""}`);
}

// Fake keys. They only ever go to the local check server below.
const OPENAI_KEY = "sk-proj-e2eAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const GROQ_KEY = "gsk_e2eBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
const GOOGLE_KEY = "AIzaE2eCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC";

fs.mkdirSync(path.join(scanDir, "docs"), { recursive: true });
fs.writeFileSync(path.join(scanDir, "docs", "notes.txt"), `OpenAI key: OPENAI_API_KEY=${OPENAI_KEY}\n`);
fs.writeFileSync(path.join(scanDir, "docs", "settings.yaml"), `groq_api_key: "${GROQ_KEY}"\n`);
fs.writeFileSync(path.join(scanDir, "docs", "plan.md"), `Use ${GOOGLE_KEY} for maps.\n`);

// Local fake provider check server: 200 for OpenAI, 401 for Groq, 429 for Google.
const fakeProvider = http.createServer((req, res) => {
  if (req.url === "/ok") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ data: [{ id: "test-model" }] }));
  } else if (req.url === "/bad") {
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "invalid key" }));
  } else if (req.url === "/limit") {
    res.writeHead(429, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "rate limited" }));
  } else {
    res.writeHead(404, { "content-type": "application/json" });
    res.end("{}");
  }
});
await new Promise((resolve) => fakeProvider.listen(0, "127.0.0.1", resolve));
const fakeBase = `http://127.0.0.1:${fakeProvider.address().port}`;

let service;
let context;
let failed = false;

try {
  service = createService({
    dataDir: serviceDir,
    token: "scanner-e2e-token",
    quiet: true,
    scannerEndpoints: {
      openai: { url: `${fakeBase}/ok` },
      groq: { url: `${fakeBase}/bad` },
      google: { url: `${fakeBase}/limit` },
    },
    scannerDeps: { pcRoots: [scanDir], pcLimits: { maxFiles: 500, maxMs: 5000 } },
  });
  const info = await service.listen(0);
  pass("local Trust5 service and fake check server are running", info.url);

  context = await chromium.launchPersistentContext(profileDir, {
    headless: true,
    channel: "chromium",
    viewport: { width: 1280, height: 1000 },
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
  await page.waitForSelector("#sec-scanner", { timeout: 15000 });
  await page.locator("#sec-scanner > summary").click();

  // 1. Safety and limits text and guide link.
  const safetyText = await page.locator("#sec-scanner .scanner-safety").innerText();
  assert.match(safetyText, /permission|authorised/i, "safety text should require permission");
  assert.match(safetyText, /2xx|working/i, "safety text should explain working keys");
  assert.match(safetyText, /512/, "safety text should state the 512 KiB remote limit");
  const guideHref = await page.locator('#sec-scanner a[href*="docs/SCANNER.md"]').getAttribute("href");
  assert.ok(guideHref && guideHref.includes("docs/SCANNER.md"), "scanner guide link missing");
  assert.ok(fs.existsSync(path.join(root, "docs", "SCANNER.md")), "docs/SCANNER.md is missing");
  pass("scanner card shows safety and limits and links the scanner guide");

  // 2. Targets example and clear.
  await page.locator("#scanner-targets-example").click();
  const exampleRaw = await page.locator("#scanner-targets").inputValue();
  const example = JSON.parse(exampleRaw);
  assert.ok(Array.isArray(example) && example.length === 2, "targets example should hold 2 machines");
  assert.equal(example[0].host, "192.168.1.20");
  assert.equal(example[1].shell, "powershell");
  await page.locator("#scanner-targets-clear").click();
  assert.equal((await page.locator("#scanner-targets").inputValue()).trim(), "");
  pass("targets example fills valid JSON and Clear empties it");

  // 3. Run a real scan through the service.
  await page.locator("#scanner-service-url").fill(info.url);
  await page.locator("#scanner-token").fill("scanner-e2e-token");
  await page.locator("#scanner-roots").fill(path.join(scanDir, "docs"));
  assert.equal(await page.locator("#scanner-test").isChecked(), true, "test checkbox should be on");
  assert.equal(await page.locator("#scanner-save").isChecked(), true, "save checkbox should be on");
  await page.locator("#scanner-run").click();
  await page.waitForFunction(
    () => /saved to the Key Vault|Done\./i.test(document.getElementById("scanner-status")?.textContent || ""),
    null,
    { timeout: 30000 },
  );
  await page.waitForFunction(
    () => /Saved to Key Vault/.test(document.getElementById("scanner-results")?.innerText || ""),
    null,
    { timeout: 10000 },
  );
  const statusText = await page.locator("#scanner-status").innerText();
  const resultsText = await page.locator("#scanner-results").innerText();
  assert.match(statusText, /1 working key saved to the Key Vault/i, `unexpected status: ${statusText}`);
  pass("Run scan uses the local service and saves the working key", statusText.trim());

  // 4. Vault and saved connection settings.
  const stored = await page.evaluate(async () => {
    const got = await chrome.storage.local.get(["trust5.vault.v1", "scanServiceSettings"]);
    return { vault: got["trust5.vault.v1"] || [], settings: got.scanServiceSettings || null };
  });
  assert.equal(stored.vault.length, 1, `vault should hold exactly 1 key, got ${stored.vault.length}`);
  const row = stored.vault[0];
  assert.ok(row.value.startsWith("sk-proj-e2e"), "saved key should be the working OpenAI key");
  assert.equal(row.providerId, "openai");
  assert.equal(row.lastTest?.result?.ok, true);
  assert.ok(Array.isArray(row.sources) && row.sources.some((s) => s.includes("notes.txt")), "source should name notes.txt");
  assert.ok(stored.settings && stored.settings.baseUrl === info.url, "service URL should be stored");
  assert.equal(stored.settings.token, "scanner-e2e-token");
  pass("Key Vault holds only the working key and service settings are saved");

  // 5. Results are masked; no full key or non-working key is shown.
  assert.match(resultsText, /Working: 1/, `summary should say Working: 1 — ${resultsText}`);
  assert.match(resultsText, /Rate limited: 1/, `summary should say Rate limited: 1 — ${resultsText}`);
  assert.match(resultsText, /Rejected: 1/, `summary should say Rejected: 1 — ${resultsText}`);
  const shown = `${resultsText}\n${statusText}`;
  assert.ok(!shown.includes(OPENAI_KEY), "full working key must not be shown");
  assert.ok(!shown.includes(GROQ_KEY), "rejected key must not be shown");
  assert.ok(!shown.includes(GOOGLE_KEY), "rate-limited key must not be shown");
  assert.ok(!shown.includes("sk-proj-e2eAAAA"), "working key should be masked");
  assert.match(resultsText, /openai/i, "provider name should be shown");
  pass("results show counts, masked key and provider, with no full keys");

  // 6. With auto-save off: manual save button appears and dedupes.
  await page.locator("#scanner-save").uncheck();
  await page.locator("#scanner-run").click();
  await page.waitForFunction(
    () => /Press "Save working keys to Key Vault"/i.test(document.getElementById("scanner-status")?.textContent || ""),
    null,
    { timeout: 30000 },
  );
  await page.waitForSelector("#scanner-save-working", { timeout: 10000 });
  let vaultLen = await page.evaluate(async () => ((await chrome.storage.local.get("trust5.vault.v1"))["trust5.vault.v1"] || []).length);
  assert.equal(vaultLen, 1, "vault should still hold 1 key before manual save");
  await page.locator("#scanner-save-working").click();
  await page.waitForFunction(
    () => /Saved 0 new working keys/i.test(document.getElementById("scanner-status")?.textContent || ""),
    null,
    { timeout: 10000 },
  );
  vaultLen = await page.evaluate(async () => ((await chrome.storage.local.get("trust5.vault.v1"))["trust5.vault.v1"] || []).length);
  assert.equal(vaultLen, 1, "manual save should not duplicate the key");
  pass("manual save button appears and does not duplicate the vault key");

  // 7. Scan all PC button: no folder typed, one click scans the PC roots.
  await page.locator("#scanner-roots").fill("");
  await page.locator("#scanner-scan-pc").click();
  await page.waitForFunction(
    () => /saved to the Key Vault|Done\./i.test(document.getElementById("scanner-status")?.textContent || ""),
    null,
    { timeout: 30000 },
  );
  const pcResults = await page.locator("#scanner-results").innerText();
  const pcStatus = await page.locator("#scanner-status").innerText();
  assert.match(pcResults, /Working: 1/, `Scan all PC should find the fixture keys — ${pcResults}`);
  assert.match(pcResults, /Scanned [1-9]\d* files/, `Scan all PC should report files read — ${pcResults}`);
  assert.match(pcStatus, /saved to the Key Vault|Done\./i, `unexpected PC scan status: ${pcStatus}`);
  const vaultAfterPc = await page.evaluate(async () => ((await chrome.storage.local.get("trust5.vault.v1"))["trust5.vault.v1"] || []).length);
  assert.equal(vaultAfterPc, 1, "Scan all PC should not duplicate the vault key");
  pass("Scan all PC runs with no folders typed and finds the working key", `${pcStatus.trim()}`);

  // 8. Screenshot and zero errors.
  await page.locator("#sec-scanner").screenshot({ path: path.join(root, "logs", "scanner-options.png") });
  const realPageErrors = pageErrors.filter((m) => !/favicon/i.test(m));
  const realConsoleErrors = consoleErrors.filter((m) => !/favicon|ERR_FILE_NOT_FOUND/i.test(m));
  assert.deepEqual(realPageErrors, [], `page errors: ${realPageErrors.join(" | ")}`);
  assert.deepEqual(realConsoleErrors, [], `console errors: ${realConsoleErrors.join(" | ")}`);
  pass("no page errors or console errors in the scanner card");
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
  fs.rmSync(scanDir, { recursive: true, force: true });
}

if (failed) {
  console.error("\nscanner e2e: FAILED");
  process.exit(1);
}
console.log(`\nscanner e2e: PASSED (${steps.length} checks)`);
