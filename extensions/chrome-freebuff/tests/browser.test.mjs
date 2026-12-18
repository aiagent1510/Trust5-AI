// Real browser test: loads the unpacked extension in Chromium (Playwright),
// opens the side panel page, opens the command palette with Ctrl+K, runs
// "Export chat as Markdown", and checks the downloaded file.
//
// Run:   npm run test:browser
// Needs: npx playwright install chromium
// Linux: also needs the Chromium system libraries, e.g.
//        npx playwright install-deps chromium   (needs root)
//
// This test is separate from `npm test` (the pure Node unit tests) because it
// launches a real browser. It writes nothing into the repo: the browser
// profile and downloads go to a temp folder that is removed at the end.

import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { SESSION_CONVO_KEY, SESSION_CONVO_META_KEY } from "../src/common/constants.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-browser-"));
const downloadsDir = path.join(profileDir, "downloads");
fs.mkdirSync(downloadsDir, { recursive: true });

const steps = [];
function pass(name, detail = "") {
  steps.push(name);
  console.log(`  ok  ${name}${detail ? ` — ${detail}` : ""}`);
}

// 1. Every file the manifest points at must exist before Chrome is started.
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
for (const rel of [
  ...Object.values(manifest.icons || {}),
  ...Object.values(manifest.action?.default_icon || {}),
  manifest.background?.service_worker,
  manifest.side_panel?.default_path,
  manifest.options_page,
  ...(manifest.content_scripts || []).flatMap((c) => c.js || []),
]) {
  assert.ok(rel, "manifest has an empty path");
  assert.ok(fs.existsSync(path.join(root, rel)), `manifest path is missing: ${rel}`);
}
pass("manifest files exist", `${manifest.name} v${manifest.version}`);

let context;
let failed = false;
try {
  // 2. Launch Chromium with the unpacked extension loaded.
  context = await chromium.launchPersistentContext(profileDir, {
    headless: true,
    channel: "chromium",
    acceptDownloads: true,
    downloadsPath: downloadsDir,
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

  // 3. Seed one finished chat in session storage, so the worker restores it
  //    and "Export chat" has real content without needing a model call.
  await worker.evaluate(
    async ({ convoKey, metaKey, messages }) => {
      await chrome.storage.session.set({
        [convoKey]: messages,
        [metaKey]: { id: "browser-test-chat", sensitive: false },
      });
    },
    {
      convoKey: SESSION_CONVO_KEY,
      metaKey: SESSION_CONVO_META_KEY,
      messages: [
        { role: "user", content: "Hello from the browser test" },
        { role: "assistant", content: "Hi! This is a seeded reply." },
      ],
    },
  );

  // 4. Open the side panel page (same HTML/JS Chrome puts in the side panel).
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(String(err)));
  await page.goto(`chrome-extension://${extensionId}/${manifest.side_panel.default_path}`);
  await page.waitForSelector("#messages .msg.assistant", { timeout: 20000 });
  const transcript = await page.locator("#messages").innerText();
  assert.match(transcript, /Hello from the browser test/);
  assert.match(transcript, /Hi! This is a seeded reply\./);
  pass("side panel renders the restored chat");

  // 5. The new Trust5 mark is on screen and loaded.
  const brand = await page.locator(".rail-brand").evaluate((img) => ({
    ok: img.complete && img.naturalWidth > 0,
    w: img.naturalWidth,
  }));
  assert.ok(brand.ok && brand.w > 0, "rail brand icon did not load");
  pass("new Trust5 icon loads in the panel", `${brand.w}px`);

  // 6. Ctrl+K opens the command palette and focuses its search box.
  await page.keyboard.press("Control+k");
  await page.waitForSelector("#palette:not([hidden])", { timeout: 5000 });
  const focused = await page.evaluate(() => document.activeElement?.id);
  assert.equal(focused, "palette-input", "palette search box did not get focus");
  const count = await page.locator("#palette-list .palette-item").count();
  assert.ok(count >= 10, `expected the full command list, got ${count}`);
  pass("Ctrl+K opens the command palette", `${count} commands`);

  // 7. Typing filters the list; Enter runs the export; the browser downloads.
  await page.locator("#palette-input").fill("export");
  const labels = await page.locator("#palette-list .palette-item .pi-label").allInnerTexts();
  assert.deepEqual(labels, ["Export chat as Markdown"], `filter gave: ${labels.join(", ")}`);
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 15000 }),
    page.keyboard.press("Enter"),
  ]);
  const filename = download.suggestedFilename();
  assert.match(filename, /^trust5-chat-\d{4}-\d{2}-\d{2}-\d{4}\.md$/, `bad filename: ${filename}`);
  const savedPath = await download.path();
  const md = fs.readFileSync(savedPath, "utf8");
  assert.match(md, /^# Trust5 chat\n/);
  assert.match(md, /## You\n\nHello from the browser test/);
  assert.match(md, /## Trust5\n\nHi! This is a seeded reply\./);
  pass("palette export downloads a Markdown file", `${filename}, ${md.length} chars`);

  // 8. The palette closed itself and the panel shows a note about the export.
  await page.waitForFunction(() => document.getElementById("palette").hidden === true);
  await page.waitForSelector("#messages .note", { timeout: 5000 });
  const notes = await page.locator("#messages .note").allInnerTexts();
  assert.ok(
    notes.some((n) => n.includes(`Chat exported as ${filename}`)),
    `export note missing, notes: ${notes.join(" | ")}`,
  );
  pass("panel confirms the export");

  // 9. The rail button also opens the palette, and Escape closes it.
  await page.locator("#rail-palette").click();
  await page.waitForSelector("#palette:not([hidden])");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.getElementById("palette").hidden === true);
  pass("rail button opens the palette and Escape closes it");

  assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join(" | ")}`);
  pass("no page errors in the side panel");
} catch (err) {
  failed = true;
  console.error(`\n  FAIL  ${err && err.message ? err.message : err}`);
  if (steps.length) console.error(`  passed before the failure: ${steps.join("; ")}`);
} finally {
  try {
    await context?.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(profileDir, { recursive: true, force: true });
}

if (failed) {
  console.error("\nbrowser test: FAILED");
  process.exit(1);
}
console.log(`\nbrowser test: PASSED (${steps.length} checks)`);
