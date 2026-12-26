// Real Chromium check: with the Companion started through its normal entry
// point and no token typed anywhere, Trust5 pairs by itself, learns the
// extension id, and Settings shows the Companion scanner is connected.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(root, "..");
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-companion-e2e-profile-"));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-companion-e2e-data-"));
const PORT = 43127;
const BASE = `http://127.0.0.1:${PORT}`;
const steps = [];
let failed = false;
let context;
let companion;
const pass = (name, detail = "") => {
  steps.push(name);
  console.log(`  ok  ${name}${detail ? ` — ${detail}` : ""}`);
};

async function waitFor(fn, ms, poll = 250) {
  const end = Date.now() + ms;
  do {
    try {
      const value = await fn();
      if (value) return value;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, poll));
  } while (Date.now() < end);
  return null;
}

try {
  const env = { ...process.env, TRUST5_DATA_DIR: dataDir, TRUST5_COMPANION_PORT: String(PORT), TRUST5_AUTO_START_WORKER: "0" };
  delete env.TRUST5_COMPANION_TOKEN;
  delete env.TRUST5_EXTENSION_ID;
  companion = spawn(process.execPath, [path.join(rootDir, "tools/trust5-companion/src/server.js")], {
    cwd: path.join(rootDir, "tools/trust5-companion"),
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let companionOut = "";
  companion.stdout.on("data", (c) => { companionOut += c; });
  companion.stderr.on("data", (c) => { companionOut += c; });
  const healthy = await waitFor(async () => {
    const res = await fetch(`${BASE}/v1/health`);
    return res.ok ? res.json() : null;
  }, 10000, 150);
  if (!healthy) throw new Error(`Companion did not start: ${companionOut.slice(0, 300)}`);
  if (!healthy.authenticated || !healthy.scanner?.connected) throw new Error("Companion health did not report scanner connected");
  pass("Companion starts with no token env and reports scanner connected");
  if (!healthy.webData?.available || healthy.webData.version !== "0.12.0" || !(healthy.webData.sites > 0) || !healthy.capabilities.includes("read-only-web-data-api")) {
    throw new Error("Companion health did not report the web data engine: " + JSON.stringify(healthy.webData));
  }
  pass("Companion health reports api-anything 0.12.0 web data and its capability", `${healthy.webData.sites} sites`);

  context = await chromium.launchPersistentContext(profileDir, {
    headless: true,
    channel: "chromium",
    viewport: { width: 1280, height: 1100 },
    args: [`--disable-extensions-except=${rootDir}`, `--load-extension=${rootDir}`, "--no-sandbox", "--disable-dev-shm-usage"],
  });
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent("serviceworker", { timeout: 30000 });
  const extensionId = new URL(worker.url()).host;

  const paired = await waitFor(async () => {
    const got = await worker.evaluate(async () => chrome.storage.local.get("trust5.companionSettings.v1"));
    const s = got["trust5.companionSettings.v1"];
    return s && s.token && s.baseUrl ? s : null;
  }, 15000, 250);
  if (!paired) throw new Error("extension did not pair with the Companion automatically");
  const secret = fs.readFileSync(path.join(dataDir, "pairing-secret.txt"), "utf8").trim();
  if (paired.token !== secret) throw new Error("paired token does not match generated secret");
  if (paired.baseUrl !== BASE) throw new Error(`unexpected baseUrl ${paired.baseUrl}`);
  if (fs.readFileSync(path.join(dataDir, "extension-id.txt"), "utf8").trim() !== extensionId) {
    throw new Error("Companion did not save the extension id from pairing");
  }
  pass("Trust5 pairs with the Companion by itself and saves the extension id");

  const page = await context.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("console", (msg) => { if (msg.type() === "error") consoleErrors.push(msg.text()); });
  await page.goto(`chrome-extension://${extensionId}/src/options/options.html`);
  await page.waitForSelector("#sec-scanner", { timeout: 15000 });
  await page.locator("#sec-scanner > summary").click();
  await page.waitForFunction(
    () => /Trust5 Companion is connected\. The PC scanner is ready\./.test(document.getElementById("companion-status")?.textContent || ""),
    null,
    { timeout: 10000 },
  );
  const bodyText = await page.locator("body").innerText();
  if (bodyText.includes(secret)) throw new Error("pairing secret appeared on the Settings page");
  pass("Settings shows the Companion connected and the PC scanner ready");

  // Any site as API: Try it fills the example, and the panel calls the real
  // Companion. Use a public IP page so no DNS or website request is needed.
  await page.locator("#sec-webdata > summary").click();
  await page.locator("#webdata-try").click();
  const example = await page.evaluate(() => ({
    url: document.getElementById("webdata-url").value,
    fields: document.getElementById("webdata-fields").value,
  }));
  if (example.url !== "https://www.google.com/maps/search/ramen+in+vancouver" || example.fields !== "name,rating,reviews") {
    throw new Error("Try it did not fill the example: " + JSON.stringify(example));
  }
  pass("Web data Try it fills the Google Maps example");
  await page.fill("#webdata-url", "https://93.184.216.34/not-a-bundled-page");
  await page.fill("#webdata-fields", "name");
  await page.locator("#webdata-run").click();
  await page.waitForFunction(
    () => /^Failed \(input\): No built-in site reader matches this address yet\./.test(document.getElementById("webdata-status")?.textContent || ""),
    null,
    { timeout: 15000 },
  );
  const unknown = await page.evaluate(() => ({ status: document.getElementById("webdata-status").textContent, result: document.getElementById("webdata-result").textContent }));
  if (!/Next:/.test(unknown.status) || !/"next"/.test(unknown.result)) throw new Error("Unknown address did not show why and what next: " + JSON.stringify(unknown));
  pass("Web data explains an unknown address and the next step");
  await page.fill("#webdata-url", "http://127.0.0.1/admin");
  await page.fill("#webdata-fields", "");
  await page.locator("#webdata-run").click();
  await page.waitForFunction(
    () => /Local and private network addresses are blocked/.test(document.getElementById("webdata-status")?.textContent || ""),
    null,
    { timeout: 15000 },
  );
  pass("Web data blocks a local network address");

  // Second way: call by bundled site and operation instead of a page address.
  await page.locator("#webdata-try-hn").click();
  const hn = await page.evaluate(() => ({
    url: document.getElementById("webdata-url").value,
    site: document.getElementById("webdata-site").value,
    op: document.getElementById("webdata-op").value,
    args: document.getElementById("webdata-args").value,
    fields: document.getElementById("webdata-fields").value,
  }));
  if (hn.url !== "" || hn.site !== "hacker-news" || hn.op !== "search" || hn.args !== "query=sqlite" || hn.fields !== "title,url,points") {
    throw new Error("Try another did not fill the Hacker News example: " + JSON.stringify(hn));
  }
  pass("Web data Try another fills the Hacker News site and operation example");
  await page.fill("#webdata-op", "definitely-not-an-op");
  await page.locator("#webdata-run").click();
  await page.waitForFunction(
    () => /^Failed \(input\): No operation named "definitely-not-an-op" exists on site "hacker-news"\./.test(document.getElementById("webdata-status")?.textContent || ""),
    null,
    { timeout: 15000 },
  );
  const badOp = await page.evaluate(() => ({ status: document.getElementById("webdata-status").textContent, result: document.getElementById("webdata-result").textContent }));
  if (!/api-anything ops hacker-news/.test(badOp.status) || !/"next"/.test(badOp.result)) throw new Error("Unknown operation did not show why and what next: " + JSON.stringify(badOp));
  pass("Web data by site and op explains an unknown operation");
  await page.locator("#webdata-try-hn").click();
  await page.locator("#webdata-run").click();
  await page.waitForFunction(
    () => {
      const text = document.getElementById("webdata-status")?.textContent || "";
      return /^Done · tier 1 ·/.test(text) && /hacker-news\/search/.test(text) || /^Failed/.test(text);
    },
    null,
    { timeout: 25000 },
  );
  const hnResult = await page.evaluate(() => ({ status: document.getElementById("webdata-status").textContent, result: document.getElementById("webdata-result").textContent }));
  if (!/^Done · tier 1 · \d+ rows · \d+ ms · hacker-news\/search$/.test(hnResult.status)) {
    throw new Error("Hacker News search by site and op did not return rows: " + JSON.stringify(hnResult));
  }
  if (!/"title"/.test(hnResult.result) || !/"url"/.test(hnResult.result)) throw new Error("Hacker News rows have no title and url: " + hnResult.result.slice(0, 300));
  pass("Web data by site and op returns live Hacker News rows", hnResult.status);

  const realPageErrors = pageErrors.filter((m) => !/favicon/i.test(m));
  const realConsoleErrors = consoleErrors.filter((m) => !/favicon|ERR_FILE_NOT_FOUND|ERR_CONNECTION_REFUSED/i.test(m));
  if (realPageErrors.length || realConsoleErrors.length) {
    throw new Error(`page errors: ${realPageErrors.join(" | ")}; console errors: ${realConsoleErrors.join(" | ")}`);
  }
  pass("no page errors or unexpected console errors");
} catch (err) {
  failed = true;
  console.error(`\n  FAIL  ${err && err.message ? err.message : err}`);
  if (steps.length) console.error(`  passed before the failure: ${steps.join("; ")}`);
} finally {
  try { await context?.close(); } catch { /* closed */ }
  try { if (companion?.pid) process.kill(companion.pid, "SIGTERM"); } catch { /* gone */ }
  await new Promise((r) => setTimeout(r, 250));
  fs.rmSync(profileDir, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
}
if (failed) process.exit(1);
console.log(`\ncompanion e2e: PASSED (${steps.length} checks)`);
