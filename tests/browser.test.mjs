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
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  SESSION_CONVO_KEY,
  SESSION_CONVO_META_KEY,
  PAGE_WATCH_NOTES_KEY,
  UPDATE_SETTINGS_KEY,
  UPDATE_STATE_KEY,
  UPDATE_HISTORY_KEY,
} from "../src/common/constants.js";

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
const [verMajor, verMinor] = manifest.version.split(".").map(Number);
const nextStable = `${verMajor}.${verMinor + 1}.0`;
const nextBeta = `${verMajor}.${verMinor + 2}.0-beta.1`;
const badStable = `${verMajor}.${verMinor + 1}.1`;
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
  let page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(String(err)));
  await page.goto(`chrome-extension://${extensionId}/${manifest.side_panel.default_path}?layout=panel`);
  await page.waitForSelector("#messages .msg.assistant", { timeout: 20000 });
  // First run without the helper: dismiss the Get started card like a user.
  await page.waitForSelector("#get-started:not([hidden]) #get-started-skip", { timeout: 10000 }).catch(() => {});
  if (await page.locator("#get-started-skip").isVisible().catch(() => false)) {
    await page.locator("#get-started-skip").click();
    await page.waitForFunction(() => document.getElementById("get-started").hidden === true, null, { timeout: 5000 });
  }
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

  // 10. Page watch: serve a local page, add a watch from the panel, wait for
  //     the baseline check, change the page, check again, and see the note in
  //     chat. Then pause, resume, remove, and check the alarm follows each step.
  let pageBody = "<html><body><h1>Deals</h1><p>Price: 10 pounds</p></body></html>";
  let hits = 0;
  let feedMode = "good";
  const updateZip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("trust5 browser test update package")]);
  const updateSha256 = createHash("sha256").update(updateZip).digest("hex");
  const baseUrl = () => `http://127.0.0.1:${server.address().port}`;
  const updateFeed = () => {
    const asset = (name, digest) => ({
      name,
      size: updateZip.length,
      digest: `sha256:${digest}`,
      browser_download_url: `${baseUrl()}/updates/package.zip`,
    });
    const releases = [
      {
        tag_name: `v${nextStable}`,
        name: `Trust5 ${nextStable}`,
        prerelease: false,
        draft: false,
        published_at: "2026-12-19T08:00:00Z",
        body: "Faster page watch\nClearer update notes",
        assets: [asset(`trust5-extension-${nextStable}.zip`, updateSha256)],
      },
      {
        tag_name: `v${nextBeta}`,
        name: `Trust5 ${nextBeta} beta 1`,
        prerelease: true,
        draft: false,
        body: "Beta release notes",
        assets: [asset(`trust5-extension-${nextBeta}.zip`, updateSha256)],
      },
    ];
    if (feedMode === "bad") {
      releases.unshift({
        tag_name: `v${badStable}`,
        name: `Trust5 ${badStable}`,
        prerelease: false,
        draft: false,
        body: "Broken checksum test",
        assets: [asset(`trust5-extension-${badStable}.zip`, "0".repeat(64))],
      });
    }
    return { schema: "trust5.update-feed.v1", releases };
  };
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, "http://127.0.0.1").pathname;
    if (pathname === "/updates/feed.json") {
      const json = JSON.stringify(updateFeed());
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(json);
      return;
    }
    if (pathname === "/updates/package.zip") {
      res.writeHead(200, { "content-type": "application/zip", "content-length": updateZip.length });
      res.end(updateZip);
      return;
    }
    hits++;
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(pageBody);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const watchUrl = `${baseUrl()}/deal`;
  try {
    await page.keyboard.press("Control+k");
    await page.waitForSelector("#palette:not([hidden])");
    await page.locator("#palette-input").fill("watches");
    const watchLabels = await page.locator("#palette-list .palette-item .pi-label").allInnerTexts();
    assert.deepEqual(watchLabels, ["Page watches"], `watch filter gave: ${watchLabels.join(", ")}`);
    await page.keyboard.press("Enter");
    await page.waitForSelector("#watch-dialog:not([hidden])");

    await page.locator("#watch-url").fill(watchUrl);
    await page.locator("#watch-interval").selectOption("5");
    await page.locator("#watch-add button[type=submit]").click();
    await page.waitForSelector("#watch-list .watch-row", { timeout: 10000 });
    // The baseline check starts right after add; wait until it has run.
    await page.waitForFunction(
      () => /checked /.test(document.querySelector("#watch-list .watch-status")?.textContent || ""),
      null,
      { timeout: 15000 },
    );
    assert.ok(hits >= 1, "the worker never fetched the watched page");
    const watchId = await page.locator("#watch-list .watch-row").getAttribute("data-id");
    const alarmName = `osk:watch:${watchId}`;
    const alarmsAfterAdd = await worker.evaluate(() => chrome.alarms.getAll());
    const watchAlarm = alarmsAfterAdd.find((a) => a.name === alarmName);
    assert.ok(watchAlarm, "watch alarm was not created");
    assert.equal(watchAlarm.periodInMinutes, 5, "watch alarm has the wrong period");
    pass("page watch adds a page and sets a 5-minute alarm", watchUrl);

    // Change the page and run "Check now": the note lands in the chat.
    pageBody = "<html><body><h1>Deals</h1><p>Price: 12 pounds</p></body></html>";
    await page.locator("#watch-list .watch-row button[data-watch-action=check]").click();
    await page.waitForFunction(
      () => [...document.querySelectorAll("#messages .note")].some((n) => n.textContent.includes("Page changed")),
      null,
      { timeout: 15000 },
    );
    const watchNotes = await page.locator("#messages .note").allInnerTexts();
    assert.ok(
      watchNotes.some((n) => n.includes('Page changed: 127.0.0.1/deal — added "12" · removed "10"')),
      `change note missing, notes: ${watchNotes.join(" | ")}`,
    );
    pass("page watch puts a change note in the chat");

    // Real timer end to end: close the panel, change the page, let a real
    // chrome.alarms alarm fire in the worker, then reopen the panel. The note
    // must wait in the worker's queue and show on reopen. The one-shot alarm
    // below uses the watch's own alarm name and fires once, like a timer tick.
    await page.close();
    pageBody = "<html><body><h1>Deals</h1><p>Price: 13 pounds</p></body></html>";
    await worker.evaluate((name) => chrome.alarms.create(name, { when: Date.now() + 1500 }), alarmName);
    let queued = [];
    for (let i = 0; i < 40; i++) {
      queued = await worker.evaluate(async (key) => {
        const raw = await chrome.storage.local.get(key);
        return raw[key] || [];
      }, PAGE_WATCH_NOTES_KEY);
      if (queued.length) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    assert.ok(
      queued.some((n) => n.text.includes('added "13"') && n.text.includes('removed "12"')),
      `timer note missing from the worker queue: ${JSON.stringify(queued)}`,
    );
    page = await context.newPage();
    page.on("pageerror", (err) => pageErrors.push(String(err)));
    await page.goto(`chrome-extension://${extensionId}/${manifest.side_panel.default_path}?layout=panel`);
    await page.waitForSelector("#messages .msg.assistant", { timeout: 20000 });
    await page.waitForFunction(
      () => [...document.querySelectorAll("#messages .note")].some((n) => n.textContent.includes('added "13"')),
      null,
      { timeout: 15000 },
    );
    pass("page watch timer fires while the panel is closed and notes it on reopen");

    // Reopen the watch dialog on the new page for pause/resume/remove.
    await page.keyboard.press("Control+k");
    await page.waitForSelector("#palette:not([hidden])");
    await page.locator("#palette-input").fill("watches");
    await page.keyboard.press("Enter");
    await page.waitForSelector("#watch-dialog:not([hidden])");
    await page.waitForSelector("#watch-list .watch-row", { timeout: 10000 });

    // Pause clears the alarm; resume sets it again; remove clears it for good.
    await page.locator("#watch-list .watch-row button[data-watch-action=toggle]").click();
    await page.waitForFunction(
      (id) =>
        document.querySelector(`#watch-list .watch-row[data-id="${id}"] button[data-watch-action=toggle]`)?.textContent ===
        "Resume",
      watchId,
    );
    let alarms = await worker.evaluate(() => chrome.alarms.getAll());
    assert.equal(alarms.find((a) => a.name === alarmName), undefined, "paused watch kept its alarm");

    await page.locator("#watch-list .watch-row button[data-watch-action=toggle]").click();
    await page.waitForFunction(
      (id) =>
        document.querySelector(`#watch-list .watch-row[data-id="${id}"] button[data-watch-action=toggle]`)?.textContent ===
        "Pause",
      watchId,
    );
    alarms = await worker.evaluate(() => chrome.alarms.getAll());
    assert.ok(alarms.find((a) => a.name === alarmName), "resumed watch did not get its alarm back");

    await page.locator("#watch-list .watch-row button[data-watch-action=remove]").click();
    await page.waitForFunction(() => document.querySelectorAll("#watch-list .watch-row").length === 0);
    alarms = await worker.evaluate(() => chrome.alarms.getAll());
    assert.equal(alarms.find((a) => a.name === alarmName), undefined, "removed watch kept its alarm");
    pass("page watch pauses, resumes and removes");

    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.getElementById("watch-dialog").hidden === true);
    pass("Escape closes the page watch dialog");

    // 11. Update Manager: use a local release feed shaped like GitHub Releases.
    //     Check manually from the palette, see the in-app notice and update
    //     screen, switch stable/beta, press Update on the notice, verify the
    //     SHA-256, save the ZIP to Downloads, and refuse a bad checksum.
    const updateDownloads = [];
    page.on("download", (d) => updateDownloads.push(d.suggestedFilename()));
    const updateAlarm = (await worker.evaluate(() => chrome.alarms.getAll())).find((a) => a.name === "osk:update-check");
    assert.ok(updateAlarm, "the ten-minute update check alarm was not created");
    assert.equal(updateAlarm.periodInMinutes, 10, "update check alarm has the wrong period");
    await worker.evaluate(
      async ({ key, feedUrl }) => {
        await chrome.storage.local.set({ [key]: { channel: "stable", feedUrl } });
      },
      { key: UPDATE_SETTINGS_KEY, feedUrl: `${baseUrl()}/updates/feed.json` },
    );

    await page.keyboard.press("Control+k");
    await page.waitForSelector("#palette:not([hidden])");
    await page.locator("#palette-input").fill("update");
    const updateLabels = await page.locator("#palette-list .palette-item .pi-label").allInnerTexts();
    assert.deepEqual(updateLabels, ["Check for updates"], `update filter gave: ${updateLabels.join(", ")}`);
    await page.keyboard.press("Enter");
    await page.waitForSelector("#update-dialog:not([hidden])");
    await page.waitForFunction(
      (v) => document.getElementById("update-headline")?.textContent === `Trust5 AI ${v} is available`,
      nextStable,
      { timeout: 15000 },
    );
    await page.waitForFunction(() => !document.getElementById("update-check").disabled);
    assert.equal(await page.locator("#update-current").innerText(), `v${manifest.version}`);
    assert.equal(await page.locator("#update-new").innerText(), `v${nextStable}`);
    assert.equal(await page.locator("#update-size").innerText(), `${updateZip.length} B`);
    assert.match(await page.locator("#update-notes").innerText(), /Faster page watch/);
    await page.waitForSelector("#update-banner:not([hidden])");
    assert.equal(await page.locator("#update-banner-title").innerText(), `Trust5 ${nextStable} is available`);
    assert.equal(await page.locator("#update-now").innerText(), "Update");
    assert.match(await page.locator("#update-banner-sub").innerText(), /settings, API keys and chats will be preserved/);
    pass("update check shows the in-app notice and update screen", `v${manifest.version} -> v${nextStable}`);

    // Beta channel: the newer prerelease appears; stable hides it again.
    await page.locator("#update-channel").selectOption("beta");
    await page.waitForFunction(
      (v) => document.getElementById("update-headline")?.textContent === `Trust5 AI ${v} is available`,
      nextBeta,
      { timeout: 15000 },
    );
    assert.equal(await page.locator("#update-new").innerText(), `v${nextBeta}`);
    assert.equal(await page.locator("#update-notes").innerText(), "Beta release notes");
    await page.locator("#update-channel").selectOption("stable");
    await page.waitForFunction(
      (v) => document.getElementById("update-headline")?.textContent === `Trust5 AI ${v} is available`,
      nextStable,
      { timeout: 15000 },
    );
    await page.waitForFunction(() => !document.getElementById("update-check").disabled);
    pass("update channel switches between stable and beta");

    // Close the dialog, then press Update on the notice itself.
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.getElementById("update-dialog").hidden === true);
    await page.waitForSelector("#update-banner:not([hidden])");
    const updateDownloadPromise = page.waitForEvent("download", { timeout: 25000 });
    await page.locator("#update-now").click();
    await page.waitForSelector("#update-dialog:not([hidden])");
    await page.waitForFunction(
      (v) => document.getElementById("update-headline")?.textContent === `Trust5 AI ${v} is downloaded and verified`,
      nextStable,
      { timeout: 20000 },
    );
    await page.waitForFunction(() => !document.getElementById("update-check").disabled);
    const updateDownload = await updateDownloadPromise;
    assert.equal(updateDownload.suggestedFilename(), `trust5-extension-${nextStable}.zip`);
    const savedPath = await updateDownload.path();
    assert.ok(savedPath, "the verified update ZIP did not reach the browser's download path");
    const savedBytes = fs.readFileSync(savedPath);
    assert.deepEqual(savedBytes, updateZip, "the saved ZIP differs from the release file");
    const steps = await page.locator("#update-steps").innerText();
    assert.ok(steps.includes(`Saved to Downloads as trust5-extension-${nextStable}.zip`));
    assert.match(steps, /chrome:\/\/extensions/);
    const historyText = await page.locator("#update-history").textContent();
    assert.ok(historyText.includes(`v${nextStable}`));
    assert.match(historyText, /downloaded and verified/);
    const storedHistory = await worker.evaluate(async (key) => (await chrome.storage.local.get(key))[key] || [], UPDATE_HISTORY_KEY);
    assert.equal(storedHistory[0].version, nextStable);
    assert.equal(storedHistory[0].sha256, updateSha256);
    assert.equal(storedHistory[0].bytes, updateZip.length);
    pass("Update button downloads, verifies SHA-256 and saves the ZIP", `${updateZip.length} bytes`);

    // A release with the wrong checksum must fail and must not be saved.
    feedMode = "bad";
    await page.locator("#update-check").click();
    await page.waitForFunction(
      (v) => document.getElementById("update-headline")?.textContent === `Trust5 AI ${v} is available`,
      badStable,
      { timeout: 15000 },
    );
    await page.waitForFunction(() => !document.getElementById("update-install").disabled);
    await page.locator("#update-install").click();
    await page.waitForFunction(
      () => /did not match its SHA-256 checksum/.test(document.getElementById("update-error")?.textContent || ""),
      null,
      { timeout: 15000 },
    );
    await page.waitForFunction(() => !document.getElementById("update-check").disabled);
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(updateDownloads.some((name) => name.includes(badStable)), false, "a bad-checksum ZIP was saved");
    const badState = await worker.evaluate(async (key) => (await chrome.storage.local.get(key))[key], UPDATE_STATE_KEY);
    assert.equal(badState.status, "available");
    assert.match(badState.installError, /checksum/);
    pass("update refuses a file with the wrong SHA-256 and saves nothing");

    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.getElementById("update-dialog").hidden === true);
    pass("Escape closes the update dialog");
  } finally {
    server.closeAllConnections?.();
    server.close();
  }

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
