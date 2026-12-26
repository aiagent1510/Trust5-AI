// Real Chromium E2E test for the dual-mode super-agent build.
// It loads the unpacked Trust5 extension and uses the new AI mode card,
// the TrustFive UK tools card, the side panel mode pill and Managed AI
// provisioning against a local Trust5 Cloud server with a fake upstream.
//
// Run:   LD_LIBRARY_PATH=/tmp/chrome-libs/usr/lib/x86_64-linux-gnu \
//          FONTCONFIG_FILE=/tmp/chrome-libs/fonts.conf \
//          node tests/superagent-e2e.mjs
// Needs: npx playwright install chromium, plus Chromium system libraries.
// This test writes no repo files except screenshots under logs/.

import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createCloudService } from "../service/cloud-server.mjs";
import { STORAGE_KEY, CLOUD_SESSION_KEY } from "../src/common/constants.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-superagent-"));
const cloudDir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-superagent-cloud-"));
fs.mkdirSync(path.join(root, "logs"), { recursive: true });

const steps = [];
function pass(name, detail = "") {
  steps.push(name);
  console.log(`  ok  ${name}${detail ? ` — ${detail}` : ""}`);
}

const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
for (const rel of [
  ...Object.values(manifest.icons || {}),
  manifest.background?.service_worker,
  manifest.side_panel?.default_path,
  manifest.options_page,
]) {
  assert.ok(fs.existsSync(path.join(root, rel)), `manifest path is missing: ${rel}`);
}

// Fake OpenAI-compatible upstream for the managed gateway.
const upstreamSeen = [];
const upstream = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  upstreamSeen.push({ url: req.url, auth: req.headers.authorization, body });
  if (req.headers.authorization !== "Bearer test-upstream-key") {
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "bad key" } }));
    return;
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(
    JSON.stringify({
      id: "chatcmpl-superagent",
      object: "chat.completion",
      model: body.model,
      choices: [{ index: 0, message: { role: "assistant", content: "Managed reply" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 },
    }),
  );
});
await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
const upstreamBase = `http://127.0.0.1:${upstream.address().port}/v1`;

let cloud;
let context;
let failed = false;

async function waitForStorage(worker, predicate, arg, timeout = 15000) {
  const started = Date.now();
  for (;;) {
    const cfg = await worker.evaluate(async (key) => (await chrome.storage.local.get(key))[key] || null, STORAGE_KEY);
    if (predicate(cfg, arg)) return cfg;
    if (Date.now() - started > timeout) throw new Error(`timed out waiting for stored config (${arg ?? ""})`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

try {
  cloud = createCloudService({
    dataDir: cloudDir,
    secret: "superagent-e2e-secret-at-least-16",
    quiet: true,
    ai: { baseUrl: upstreamBase, apiKey: "test-upstream-key", model: "trust5-auto" },
  });
  const cloudInfo = await cloud.listen(0);

  // Sign up a customer and keep the session token.
  const signupRes = await fetch(`${cloudInfo.url}/v1/auth/signup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "superagent@example.com", password: "correct horse battery" }),
  });
  const signup = await signupRes.json();
  assert.equal(signupRes.status, 201, `signup failed: ${signupRes.status}`);
  const token = signup.token;
  assert.ok(token, "signup returned no token");
  pass("local cloud server is running and a test customer signed up");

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

  const pageErrors = [];
  const consoleErrors = [];
  const watchPage = (page, label) => {
    page.on("pageerror", (err) => pageErrors.push(`${label}: ${err.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(`${label}: ${msg.text()}`);
    });
  };

  // ── Options page ─────────────────────────────────────────────────────
  const options = await context.newPage();
  watchPage(options, "options");
  await options.goto(`chrome-extension://${extensionId}/src/options/options.html`);
  await options.waitForSelector("#sec-mode", { state: "visible", timeout: 15000 });
  await options.waitForFunction(() => document.getElementById("tf-trade")?.options.length >= 20, null, { timeout: 15000 });
  const freePressed = await options.locator("#mode-free").getAttribute("aria-pressed");
  assert.equal(freePressed, "true", "Free mode should be selected on a fresh install");
  let cfg = await worker.evaluate(async (key) => (await chrome.storage.local.get(key))[key] || null, STORAGE_KEY);
  assert.notEqual(((cfg || {}).aiMode || {}).mode, "managed");
  pass("AI mode card shows Free mode as the default");

  // Start free now: Pollinations keyless provider becomes active.
  await options.locator("#free-quick-start").click();
  cfg = await waitForStorage(worker, (c, id) => {
    const p = (c.providers || []).find((x) => x.id === id);
    return !!p && c.activeProviderId === id;
  }, "pollinations", 15000).catch(async () => {
    // Provider ids are generated; find by catalogId/baseUrl instead.
    return await waitForStorage(worker, (c) => {
      const active = (c.providers || []).find((x) => x.id === c.activeProviderId);
      return !!active && (active.catalogId === "pollinations" || /pollinations/i.test(active.baseUrl || ""));
    }, "pollinations");
  });
  const pollinations = (cfg.providers || []).find((x) => x.catalogId === "pollinations" || /pollinations/i.test(x.baseUrl || ""));
  assert.ok(pollinations, "Pollinations provider was not added");
  assert.equal(cfg.activeProviderId, pollinations.id, "Pollinations is not the active provider");
  assert.equal((cfg.aiMode || {}).mode, "free");
  pass("Start free now adds keyless Pollinations and makes it active", pollinations.baseUrl);

  // Built-in AI provider (no key) becomes active.
  await options.locator("#builtin-ai-add").click();
  cfg = await waitForStorage(worker, (c) => {
    const p = (c.providers || []).find((x) => x.id === "builtin-chrome" && x.type === "builtin");
    return !!p && c.activeProviderId === "builtin-chrome";
  }, "builtin-chrome", 15000);
  assert.equal(cfg.activeModel, "chrome-builtin");
  const freeStatus = await options.locator("#mode-status").innerText();
  assert.match(freeStatus, /Built-in AI/i);
  pass("Chrome Built-in AI provider is added without a key and made active");

  // Managed while signed out must tell the user to sign in and stay free.
  await options.locator("#mode-managed").click();
  await options.waitForFunction(
    () => /sign in/i.test(document.getElementById("mode-status")?.textContent || ""),
    null,
    { timeout: 10000 },
  );
  cfg = await waitForStorage(worker, (c) => !!c);
  assert.equal((cfg.aiMode || {}).mode, "free", "signed-out Managed click changed the mode");
  pass("Managed mode while signed out asks the user to sign in and stays in Free mode");

  // TrustFive UK tools: estimator and job brief.
  await options.locator("#tf-trade").selectOption("plumbing");
  await options.locator("#tf-quantity").fill("2");
  await options.locator("#tf-estimate").click();
  await options.waitForFunction(
    () => {
      const el = document.getElementById("tf-estimate-result");
      return el && !el.hidden && /£/.test(el.textContent || "") && /not a quote/i.test(el.textContent || "");
    },
    null,
    { timeout: 10000 },
  );
  const estimateText = await options.locator("#tf-estimate-result").innerText();
  pass("TrustFive UK cost estimator shows a guide price", estimateText.split("\n")[0].slice(0, 90));

  await options.locator("#tf-description").fill("Replace kitchen tap and fix leaking pipe");
  await options.locator("#tf-postcode").fill("SW1A 1AA");
  await options.locator("#tf-brief").click();
  await options.waitForFunction(
    () => {
      const el = document.getElementById("tf-brief-result");
      const link = document.getElementById("tf-handoff");
      return el && !el.hidden && (el.textContent || "").length > 20 && link && !link.hidden;
    },
    null,
    { timeout: 10000 },
  );
  const handoff = await options.locator("#tf-handoff").getAttribute("href");
  assert.ok(handoff.startsWith("https://trustfive.co.uk/get-quotes"), `unexpected handoff URL: ${handoff}`);
  assert.ok(handoff.includes("source=trust5-extension"), "handoff URL lacks the extension source tag");
  pass("TrustFive job brief builds and links to trustfive.co.uk", handoff.slice(0, 80) + "…");

  // ── Managed mode against the local cloud server ─────────────────────
  await options.evaluate(
    async ({ key, session }) => {
      await chrome.storage.local.set({ [key]: session });
    },
    {
      key: CLOUD_SESSION_KEY,
      session: { baseUrl: cloudInfo.url, token, account: signup.account || { email: "superagent@example.com" } },
    },
  );
  await options.reload();
  await options.waitForSelector("#sec-mode", { state: "visible", timeout: 15000 });
  await options.waitForFunction(
    () => /Ready/i.test(document.getElementById("managed-status")?.textContent || ""),
    null,
    { timeout: 15000 },
  ).catch(async () => {
    // If the panel is hidden in Free mode, open the mode card and retry.
    await options.locator("#mode-managed").click();
    await options.waitForFunction(
      () => /Ready/i.test(document.getElementById("managed-status")?.textContent || ""),
      null,
      { timeout: 15000 },
    );
  });
  // Make sure the Managed panel is visible and click its main button.
  if (await options.locator("#mode-managed-panel").isHidden()) {
    await options.locator("#mode-managed").click();
    await options.waitForFunction(
      () => /Ready/i.test(document.getElementById("managed-status")?.textContent || ""),
      null,
      { timeout: 15000 },
    );
  }
  // Clicking #mode-managed above may already have provisioned; use the panel button only if needed.
  cfg = await waitForStorage(worker, (c) => !!c);
  if ((cfg.aiMode || {}).mode !== "managed") {
    await options.locator("#managed-ai-use").click();
    cfg = await waitForStorage(worker, (c) => (c.aiMode || {}).mode === "managed", "managed", 15000);
  }
  const managed = (cfg.providers || []).find((x) => x.id === "trust5-managed");
  assert.ok(managed, "trust5-managed provider was not saved");
  assert.equal(cfg.activeProviderId, "trust5-managed", "managed provider is not active");
  assert.ok(managed.baseUrl.endsWith("/v1/ai"), `unexpected managed base URL: ${managed.baseUrl}`);
  assert.equal(managed.model, "trust5-auto");
  assert.equal(managed.apiKey, token);
  await options.waitForFunction(
    () => /Managed/i.test(document.getElementById("mode-status")?.textContent || ""),
    null,
    { timeout: 10000 },
  );
  pass("Managed AI provisioning activates the trust5-managed provider", managed.baseUrl);

  // Smoke check the managed provider path through the local gateway.
  const chatRes = await fetch(`${managed.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${managed.apiKey}` },
    body: JSON.stringify({ model: managed.model, messages: [{ role: "user", content: "Hello" }] }),
  });
  const chat = await chatRes.json();
  assert.equal(chatRes.status, 200, `managed gateway chat failed: ${chatRes.status}`);
  assert.equal(chat.choices[0].message.content, "Managed reply");
  assert.equal(upstreamSeen.length, 1, "managed gateway did not call the upstream once");
  assert.equal(upstreamSeen[0].auth, "Bearer test-upstream-key");
  pass("Managed gateway answers through the extension's provisioned settings");

  await options.screenshot({ path: path.join(root, "logs", "superagent-options.png"), fullPage: true });

  // ── Side panel ───────────────────────────────────────────────────────
  const panel = await context.newPage();
  watchPage(panel, "sidepanel");
  await panel.goto(`chrome-extension://${extensionId}/src/sidepanel/sidepanel.html?layout=panel`);
  await panel.waitForSelector("#mode-pill:not([hidden])", { timeout: 15000 });
  await panel.waitForFunction(
    () => /Trust5 Managed/i.test(document.getElementById("mode-pill")?.textContent || ""),
    null,
    { timeout: 15000 },
  );
  pass("side panel pill shows Trust5 Managed", await panel.locator("#mode-pill").innerText());

  await panel.evaluate(async (key) => {
    const got = await chrome.storage.local.get(key);
    const cfg = got[key] || {};
    cfg.aiMode = { ...(cfg.aiMode || {}), mode: "free" };
    await chrome.storage.local.set({ [key]: cfg });
  }, STORAGE_KEY);
  await panel.waitForFunction(
    () => /Free mode/i.test(document.getElementById("mode-pill")?.textContent || ""),
    null,
    { timeout: 15000 },
  );
  pass("side panel pill updates to Free mode when the config changes");

  await panel.screenshot({ path: path.join(root, "logs", "superagent-sidepanel.png"), fullPage: true });

  const realPageErrors = pageErrors.filter((m) => !/favicon/i.test(m));
  const realConsoleErrors = consoleErrors.filter((m) => !/favicon|ERR_FILE_NOT_FOUND/i.test(m));
  assert.deepEqual(realPageErrors, [], `page errors: ${realPageErrors.join(" | ")}`);
  assert.deepEqual(realConsoleErrors, [], `console errors: ${realConsoleErrors.join(" | ")}`);
  pass("no page errors or console errors in the options page or side panel");
} catch (err) {
  failed = true;
  console.error(`\n  FAIL  ${err && err.message ? err.message : err}`);
  if (err && err.stack) console.error(String(err.stack).split("\n").slice(0, 4).join("\n"));
  if (steps.length) console.error(`  passed before the failure: ${steps.join("; ")}`);
} finally {
  try {
    await context?.close();
  } catch {
    /* already closed */
  }
  try {
    await cloud?.close();
  } catch {
    /* already closed */
  }
  await new Promise((resolve) => upstream.close(resolve));
  fs.rmSync(profileDir, { recursive: true, force: true });
  fs.rmSync(cloudDir, { recursive: true, force: true });
}

if (failed) {
  console.error("\nsuperagent e2e: FAILED");
  process.exit(1);
}
console.log(`\nsuperagent e2e: PASSED (${steps.length} checks)`);
