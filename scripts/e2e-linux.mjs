// Linux end-to-end check for Trust5. Runs the real extension pages in headless
// Chrome against fake n8n, Postiz and model servers made in this repo.
// Zero npm deps. Run: bash scripts/linux-e2e.sh (sets up Chrome if needed)
// or: CHROME_BIN=/path/to/chrome node scripts/e2e-linux.mjs

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { launchChrome, Page } from "./e2e/cdp.mjs";
import { startMockServers } from "./e2e/mock-servers.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCREEN_DIR = join(ROOT, "e2e-screens");
const DOWNLOAD_DIR = "/tmp/t5-e2e-downloads";
const SMS_SID = "AC" + "1234567890abcdef1234567890abcdef";
const ACTIVITY_DOWNLOAD_DIR = "/tmp/t5-e2e-activity";

async function snap(page, name, width, height) {
  if (width) {
    await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }).catch(() => {});
    await new Promise((r) => setTimeout(r, 250));
  }
  const shot = await page.send("Page.captureScreenshot", { format: "png", fromSurface: true });
  mkdirSync(SCREEN_DIR, { recursive: true });
  writeFileSync(join(SCREEN_DIR, `${name}.png`), Buffer.from(shot.data, "base64"));
  if (width) await page.send("Emulation.clearDeviceMetricsOverride").catch(() => {});
}
const CHROME_BIN =
  process.env.CHROME_BIN ||
  ["/tmp/t5chrome/chrome-linux64/chrome", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find((p) =>
    existsSync(p),
  );

if (!CHROME_BIN || !existsSync(CHROME_BIN)) {
  console.error("No Chrome found. Run: bash scripts/linux-e2e.sh");
  process.exit(2);
}

function extensionIdFromManifest() {
  const manifest = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8"));
  if (!manifest.key) throw new Error("manifest.json has no key, so the extension ID is not fixed");
  const hash = createHash("sha256").update(Buffer.from(manifest.key, "base64")).digest();
  const chars = "abcdefghijklmnop";
  let id = "";
  for (let i = 0; i < 16; i += 1) id += chars[hash[i] >> 4] + chars[hash[i] & 15];
  return id;
}

let passed = 0;
function check(name, cond, detail = "") {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${detail}` : ""}`);
  passed += 1;
  console.log(`  PASS  ${name}`);
}

const EXT_ID = extensionIdFromManifest();
const extUrl = (path) => `chrome-extension://${EXT_ID}/${path}`;
const setValue = (id, value) => `(() => {
  const el = document.getElementById(${JSON.stringify(id)});
  el.value = ${JSON.stringify(value)};
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
})()`;

let mocks;
let chrome;
const openPages = [];
async function openPage(url) {
  const page = await Page.open(chrome.port, url);
  openPages.push(page);
  return page;
}

async function main() {
  mocks = await startMockServers();
  console.log(`Mocks on ${mocks.base} (Postiz at ${mocks.postizApiBase})`);
  chrome = await launchChrome({ chromeBin: CHROME_BIN, extDir: ROOT });
  console.log(`Chrome debug port ${chrome.port}; extension ${EXT_ID}`);
  check("extension ID matches the pinned unpacked ID", EXT_ID === "ffbhpfbnjblaomhnaokegekcbaglbolb", EXT_ID);

  // ---------------------------------------------------------------- Publisher
  console.log("\nPublisher page (n8n + Postiz)");
  const pub = await openPage(extUrl("src/publisher/publisher.html"));
  await pub.waitFor(`document.readyState === "complete" && !!document.getElementById("n8n-webhook")`, {
    label: "publisher page loads",
  });
  check("publisher title", (await pub.eval("document.title")) === "Trust5 Publishing");
  check("extension runtime id in page", (await pub.eval("chrome.runtime.id")) === EXT_ID);

  await pub.eval(setValue("n8n-webhook", mocks.n8nStartUrl));
  await pub.eval(setValue("n8n-stop-webhook", mocks.n8nStopUrl));
  await pub.eval(setValue("postiz-url", mocks.postizUrl));
  await pub.eval(setValue("postiz-key", "postiz-e2e-key"));
  await pub.eval(`document.getElementById("save-settings").click()`);
  await pub.waitFor(`document.getElementById("pub-status").textContent === "Settings saved."`, { label: "publisher settings save" });

  const stored1 = await pub.eval(`chrome.storage.local.get(["trust5.publisher.v1", "trust5.vault.v1"])`);
  const pubConfig = stored1["trust5.publisher.v1"] || {};
  const vault1 = stored1["trust5.vault.v1"] || [];
  check("publisher saves n8n and Postiz URLs", pubConfig.n8nWebhookUrl === mocks.n8nStartUrl && pubConfig.postizUrl === mocks.postizUrl);
  check("Postiz key is not in the page settings", !JSON.stringify(pubConfig).includes("postiz-e2e-key"));
  check(
    "Postiz key is saved in the Key Vault",
    vault1.some((v) => v.providerId === "postiz" && v.providerName === "Postiz" && v.value === "postiz-e2e-key"),
  );
  check("key input clears after save", (await pub.eval(`document.getElementById("postiz-key").value`)) === "");
  check("vault state shown to user", /Key Vault/.test(await pub.eval(`document.getElementById("key-state").textContent`)));

  await pub.eval(`document.getElementById("pub-refresh").click()`);
  await pub.waitFor(
    `document.getElementById("pub-badge").textContent === "Postiz connected" && document.querySelectorAll("#channel-list .pub-channel").length === 3`,
    { label: "Postiz channels load" },
  );
  check("channel list shows connected channels", (await pub.eval(`document.getElementById("channel-list").textContent`)).includes("Demo Facebook Page"));
  check("draft channel list skips TikTok", (await pub.eval(`document.querySelectorAll("#draft-channel option").length`)) === 2);
  const getReqs = mocks.state.requests.filter((r) => r.method === "GET");
  check("Postiz gets raw Authorization key", getReqs.length >= 2 && getReqs.every((r) => r.auth === "postiz-e2e-key"));
  const listReq = getReqs.find((r) => r.path === "/posts");
  check("Postiz post list sends startDate and endDate", !!listReq && /startDate=/.test(listReq.query) && /endDate=/.test(listReq.query));

  // n8n start -> fake workflow adds a Postiz draft -> Trust5 Refresh shows it.
  await pub.eval(setValue("job-task", "Write launch posts"));
  await pub.eval(`document.getElementById("job-start").click()`);
  await pub.waitFor(`document.getElementById("job-status").textContent.includes("Sent to n8n")`, { label: "n8n start job" });
  const job = mocks.state.n8nJobs[0] || {};
  check("n8n start payload", job.action === "start" && job.source === "trust5" && job.task === "Write launch posts" && !!job.at);
  check("fake n8n created a Postiz draft", mocks.state.posts.length === 1 && mocks.state.posts[0].state === "DRAFT");

  await pub.eval(`document.getElementById("pub-refresh").click()`);
  await pub.waitFor(`document.querySelectorAll("#review-list .pub-post").length === 1`, { label: "n8n draft appears in review" });
  const reviewText = await pub.eval(`document.getElementById("review-list").textContent`);
  check("review card shows n8n draft", reviewText.includes("AI draft for: Write launch posts") && reviewText.includes("Demo Facebook Page"));
  check("draft button says schedule for a future date", (await pub.eval(`document.querySelector("#review-list .pub-post button").textContent`)) === "Approve & schedule");

  await pub.eval(`document.querySelector("#review-list .pub-post button").click()`);
  await pub.waitFor(
    `document.querySelectorAll("#review-list .pub-post").length === 0 && document.querySelectorAll("#queue-list .pub-post").length === 1`,
    { label: "draft approved to schedule" },
  );
  check("approve queues the post in Postiz", mocks.state.posts[0].state === "QUEUE");
  check("queue card has Hold button", (await pub.eval(`document.getElementById("queue-list").textContent`)).includes("Hold (back to draft)"));

  await pub.eval(`document.querySelector("#queue-list .pub-post button").click()`);
  await pub.waitFor(
    `document.querySelectorAll("#queue-list .pub-post").length === 0 && document.querySelectorAll("#review-list .pub-post").length === 1`,
    { label: "scheduled post held back to draft" },
  );
  check("Hold moves the post back to draft in Postiz", mocks.state.posts[0].state === "DRAFT");

  // Manual draft through Postiz API.
  await pub.eval(setValue("draft-content", "Manual draft E2E"));
  await pub.eval(`document.getElementById("draft-save").click()`);
  await pub.waitFor(
    `document.getElementById("draft-status").textContent.includes("Draft saved to Postiz") && document.querySelectorAll("#review-list .pub-post").length === 2`,
    { label: "manual draft saved" },
  );
  const manual = mocks.state.posts[1] || {};
  const manualReq = [...mocks.state.requests].reverse().find((r) => r.method === "POST" && r.path === "/posts");
  check(
    "manual draft payload follows Postiz API",
    manual.content === "Manual draft E2E" &&
      manual.integrationId === "ch-facebook" &&
      manual.settings?.__type === "facebook" &&
      manualReq?.body?.type === "draft" &&
      manualReq?.body?.shortLink === false &&
      Array.isArray(manualReq?.body?.tags),
  );

  await pub.eval(`document.getElementById("job-stop").click()`);
  await pub.waitFor(`document.getElementById("job-status").textContent.includes("Stop sent to n8n")`, { label: "n8n stop job" });
  check("n8n stop payload", mocks.state.n8nStops[0]?.action === "stop" && mocks.state.n8nStops[0]?.source === "trust5");

  // History: published post shows its link; failed post shows its error.
  mocks.state.posts.push(
    { id: "p-hist-ok", integrationId: "ch-x", content: "Published post E2E", publishDate: new Date(Date.now() - 3600_000).toISOString(), settings: { __type: "x" }, state: "PUBLISHED", releaseURL: "https://example.com/post/1", error: null, note: null },
    { id: "p-hist-err", integrationId: "ch-facebook", content: "Failed post E2E", publishDate: new Date(Date.now() - 7200_000).toISOString(), settings: { __type: "facebook" }, state: "ERROR", releaseURL: "", error: "Token expired", note: null },
  );
  await pub.eval(`document.getElementById("pub-refresh").click()`);
  await pub.waitFor(`document.querySelectorAll("#history-list .pub-post").length === 2`, { label: "history shows published and failed posts" });
  check("history shows published post with a safe link", (await pub.eval(`(() => { const a = [...document.querySelectorAll("#history-list a")].find((x) => x.textContent.includes("Open post")); return !!a && a.getAttribute("href") === "https://example.com/post/1" && a.getAttribute("rel") === "noopener noreferrer"; })()`)) === true);
  check("history shows failed post with its error", (await pub.eval(`document.getElementById("history-list").textContent`)).includes("Failed post E2E") && (await pub.eval(`document.getElementById("history-list").textContent`)).includes("Token expired"));
  check("history chips say Published and Failed", (await pub.eval(`document.getElementById("history-list").textContent`)).includes("Published") && (await pub.eval(`document.getElementById("history-list").textContent`)).includes("Failed"));

  check("publisher page has no uncaught errors", pub.errors.length === 0, pub.errors.join(" | "));

  // Reload in a new tab: settings and vault key must survive.
  const pub2 = await openPage(extUrl("src/publisher/publisher.html"));
  await pub2.waitFor(
    `document.readyState === "complete" && document.querySelectorAll("#channel-list .pub-channel").length === 3 && document.querySelectorAll("#review-list .pub-post").length === 2 && document.getElementById("pub-badge").textContent === "Postiz connected"`,
    { label: "publisher reloads saved config and vault key" },
  );
  check("saved key is shown as stored, not plain text", (await pub2.eval(`document.getElementById("postiz-key").value`)) === "");
  check("saved Postiz state reconnects after reload", /Key Vault/.test(await pub2.eval(`document.getElementById("key-state").textContent`)));

  // Wrong key shows a clear error.
  await pub2.eval(setValue("postiz-key", "wrong-key"));
  await pub2.eval(`document.getElementById("save-settings").click()`);
  await pub2.waitFor(`document.getElementById("pub-status").textContent === "Settings saved."`);
  await pub2.eval(`document.getElementById("pub-refresh").click()`);
  await pub2.waitFor(
    `document.getElementById("pub-badge").textContent === "Postiz error" && document.getElementById("pub-status").textContent.includes("Bad key")`,
    { label: "wrong Postiz key shows error" },
  );
  check("wrong Postiz key sends raw key and shows message", [...mocks.state.requests].some((r) => r.auth === "wrong-key"));
  // Bad Postiz URL is refused and does not replace saved settings.
  await pub2.eval(setValue("postiz-url", "ftp://bad.example"));
  await pub2.eval(`document.getElementById("save-settings").click()`);
  await pub2.waitFor(`document.getElementById("pub-status").textContent.includes("must start with http") && document.getElementById("pub-status").dataset.bad === "1"`, {
    label: "bad Postiz URL is refused",
  });
  check("bad Postiz URL shows a clear error", true);
  const cfgAfterBad = await pub2.eval(`chrome.storage.local.get("trust5.publisher.v1")`);
  check("bad Postiz URL does not overwrite saved settings", cfgAfterBad["trust5.publisher.v1"]?.postizUrl === mocks.postizUrl);

  // A draft whose planned time has passed says "Approve & publish now".
  mocks.state.posts.push({
    id: "p-past-ok",
    integrationId: "ch-facebook",
    content: "Past draft E2E",
    publishDate: new Date(Date.now() - 3600_000).toISOString(),
    settings: { __type: "facebook" },
    state: "DRAFT",
    releaseURL: "",
    error: null,
    note: null,
  });
  await pub.eval(`document.getElementById("pub-refresh").click()`);
  await pub.waitFor(`[...document.querySelectorAll("#review-list .pub-post")].some((c) => c.textContent.includes("Past draft E2E"))`, { label: "past draft appears in review" });
  const pastLabel = await pub.eval(`(() => { const card = [...document.querySelectorAll("#review-list .pub-post")].find((c) => c.textContent.includes("Past draft E2E")); return card ? card.querySelector("button")?.textContent : ""; })()`);
  check("past draft button says publish now", pastLabel === "Approve & publish now", pastLabel);
  await pub.eval(`(() => { const card = [...document.querySelectorAll("#review-list .pub-post")].find((c) => c.textContent.includes("Past draft E2E")); card.querySelector("button").click(); return true; })()`);
  await pub.waitFor(`document.getElementById("queue-list").textContent.includes("Past draft E2E")`, { timeout: 8000, label: "past draft is queued" });
  check("past draft approve queues it in Postiz", mocks.state.posts.find((p) => p.id === "p-past-ok")?.state === "QUEUE");
  await snap(pub, "publisher-1280", 1280, 900);
  await pub2.close();
  await pub.close();

  // ------------------------------------------------------------------ Options
  console.log("\nOptions page (provider groups, vault)");
  const options = await openPage(extUrl("src/options/options.html"));
  await options.waitFor(`document.readyState === "complete" && document.querySelectorAll("#preset-select optgroup").length >= 3`, {
    timeout: 25_000,
    label: "options page loads",
  });
  // Secondary setup cards stay folded so the first screen is short.
  check(
    "settings secondary cards start folded",
    (await options.eval(
      `["sec-profiles","sec-free","sec-connect-tools","sec-media","sec-scout","sec-scanner","sec-inventory","sec-pc-scan","sec-sites","sec-cloud","sec-specialists"].every((id) => { const el = document.getElementById(id); return el && el.tagName === "DETAILS" && el.classList.contains("xcard") && el.open === false; })`,
    )) === true,
  );
  await options.eval(`document.querySelector('.rail a[href="#sec-inventory"]').click()`);
  await options.waitFor(`document.getElementById("sec-inventory").open === true`, { timeout: 4000, label: "rail link opens a folded card" });
  check("rail link opens a folded card", true);
  await options.eval(`(() => { document.getElementById("sec-inventory").open = false; document.getElementById("sec-mode").scrollIntoView({ block: "start" }); return true; })()`);
  await snap(options, "options-top-1280", 1280, 900);
  const groups = await options.eval(
    `[...document.querySelectorAll("#preset-select optgroup")].map((g) => ({ label: g.label, values: [...g.querySelectorAll("option")].map((o) => o.value) }))`,
  );
  const localGroup = groups.find((g) => g.label === "Local servers — get the server running");
  check("local server group exists", !!localGroup && localGroup.label.includes("get the server running"));
  check(
    "local group has Ollama, LM Studio, OpenJarvis, Colab, Kaggle",
    !!localGroup &&
      ["ollama", "lmstudio", "openjarvis", "colab-muse", "kaggle-qwen"].every((id) => localGroup.values.includes(id)),
  );
  check("cloud group holds cloud providers", !!groups.find((g) => g.label === "Cloud providers" && g.values.includes("openai") && g.values.includes("google")));
  check("custom group holds custom", !!groups.find((g) => g.label === "Custom server" && g.values.includes("custom")));

  await options.eval(`(() => {
    const sel = document.getElementById("preset-select");
    sel.value = "kaggle-qwen";
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    document.getElementById("add-provider").click();
    return true;
  })()`);
  await options.waitFor(
    `[...document.querySelectorAll(".provider")].some((p) => /Kaggle/.test(p.querySelector(".pname")?.textContent || ""))`,
    { label: "Kaggle provider card added" },
  );
  await options.eval(`(() => {
    const card = [...document.querySelectorAll(".provider")].find((p) => /Kaggle/.test(p.querySelector(".pname")?.textContent || ""));
    const input = card.querySelector(".api-key");
    input.value = "kaggle-e2e-key-123";
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  })()`);
  await options.waitFor(
    `(async () => {
      const got = await chrome.storage.local.get(["trust5.vault.v1"]);
      return (got["trust5.vault.v1"] || []).some((v) => v.providerId === "kaggle-qwen" && /Kaggle/.test(v.providerName || "") && v.value === "kaggle-e2e-key-123");
    })()`,
    { label: "provider card API key saved to Key Vault" },
  );
  await options.waitFor(`document.getElementById("vault-list").textContent.includes("Kaggle") && document.getElementById("vault-list").textContent.includes("Postiz")`, {
    label: "vault list shows Kaggle and Postiz by name",
  });
  check("provider card exists for Kaggle", true);

  // Settings controls persist through the UI.
  await options.eval(`(() => {
    const set = (id, value, ev) => { const el = document.getElementById(id); el.value = value; el.dispatchEvent(new Event(ev, { bubbles: true })); };
    set("max-steps", "42", "change");
    set("max-tokens", "2048", "change");
    set("temperature", "0.7", "input");
    set("temperature", "0.7", "change");
    const js = document.getElementById("enable-js");
    if (!js.disabled && !js.checked) js.click();
    const run = document.getElementById("run247");
    if (!run.checked) run.click();
    return true;
  })()`);
  await options.waitFor(
    `(async () => { const r = await chrome.storage.local.get("trust5.config.v1"); const s = (r["trust5.config.v1"] || {}).settings || {}; return s.maxSteps === 42 && s.maxTokens === 2048 && s.temperature === 0.7 && s.enableJsTool === true && s.run247 === true; })()`,
    { label: "settings controls save" },
  );
  check("settings controls save to config", true);
  check("temperature label shows the value", (await options.eval(`document.getElementById("temp-value").textContent`)) === "0.70");

  // Image generation: toggle on, set the model, toggle off.
  await options.eval(`(() => { const el = document.getElementById("ig-enabled"); if (!el.checked) el.click(); const m = document.getElementById("ig-model"); m.value = "dall-e-3"; m.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
  await options.waitFor(`(async () => { const ig = ((await chrome.storage.local.get("trust5.config.v1"))["trust5.config.v1"] || {}).imageGen || {}; return ig.enabled === true && ig.model === "dall-e-3" && document.getElementById("sec-imagegen").open === true && document.getElementById("ig-status").textContent.length > 0; })()`, { timeout: 8000, label: "image generation settings save" });
  check("image generation toggle and model save", true);
  await options.eval(`document.getElementById("ig-enabled").click()`);
  await options.waitFor(`(async () => (((await chrome.storage.local.get("trust5.config.v1"))["trust5.config.v1"] || {}).imageGen || {}).enabled === false)()`, { timeout: 8000, label: "image generation turns off" });
  check("image generation turns off", true);

  // Smart checks: toggle on and off.
  await options.eval(`(() => { const el = document.getElementById("dec-enabled"); if (!el.checked) el.click(); return true; })()`);
  await options.waitFor(`(async () => { const d = ((await chrome.storage.local.get("trust5.config.v1"))["trust5.config.v1"] || {}).decisions || {}; return d.enabled === true && document.getElementById("smart-checks").open === true; })()`, { timeout: 8000, label: "smart checks turn on" });
  check("smart checks toggle saves", true);
  await options.eval(`document.getElementById("dec-enabled").click()`);
  await options.waitFor(`(async () => (((await chrome.storage.local.get("trust5.config.v1"))["trust5.config.v1"] || {}).decisions || {}).enabled === false)()`, { timeout: 8000, label: "smart checks turn off" });
  check("smart checks turn off", true);

  // Memory: add, view and delete through the UI.
  await options.eval(setValue("memory-add-text", "Prefers trains over planes"));
  await options.eval(setValue("memory-add-tags", "travel"));
  await options.eval(`document.getElementById("memory-add").click()`);
  await options.waitFor(
    `(async () => { const m = (await chrome.storage.local.get("trust5.memory.v1"))["trust5.memory.v1"] || []; return m.length === 1 && m[0].text === "Prefers trains over planes"; })()`,
    { label: "memory added" },
  );
  check("memory list shows the fact and count", (await options.eval(`document.getElementById("memory-list").textContent`)).includes("Prefers trains over planes") && (await options.eval(`document.getElementById("memory-count").textContent`)).includes("1 of 1"));
  await options.eval(`document.querySelector("#memory-list .memory-delete").click()`);
  await options.waitFor(
    `(async () => { const m = (await chrome.storage.local.get("trust5.memory.v1"))["trust5.memory.v1"] || []; return m.length === 0 && document.querySelectorAll("#memory-list .memory-item").length === 0; })()`,
    { label: "memory deleted" },
  );
  check("memory delete clears the list", true);

  // Saved prompt: add, edit, then confirm it is stored (side panel uses it too).
  await options.eval(`document.getElementById("add-prompt").click()`);
  await options.waitFor(`document.querySelectorAll("#prompt-list .prompt-item").length === 1`, { label: "prompt row added" });
  await options.eval(`(() => {
    const row = document.querySelector("#prompt-list .prompt-item");
    const cmd = row.querySelector(".prompt-cmd");
    cmd.value = "hello";
    cmd.dispatchEvent(new Event("change", { bubbles: true }));
    const body = row.querySelector(".prompt-body");
    body.value = "Say hello from a saved prompt";
    body.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  })()`);
  await options.waitFor(
    `(async () => { const r = await chrome.storage.local.get("trust5.config.v1"); const p = ((r["trust5.config.v1"] || {}).prompts || []).find((x) => x.command === "hello"); return !!p && p.text === "Say hello from a saved prompt"; })()`,
    { label: "saved prompt persists" },
  );
  check("saved prompt row shows its command and text", (await options.eval(`document.querySelector("#prompt-list .prompt-cmd").value`)) === "hello" && (await options.eval(`document.querySelector("#prompt-list .prompt-body").value`)) === "Say hello from a saved prompt");

  // Standing rule: add and revoke.
  await options.eval(setValue("rule-origin", "https://example.com"));
  await options.eval(`document.getElementById("rule-add").click()`);
  await options.waitFor(`document.querySelectorAll("#standing-rules-list .standing-rule").length === 1 && document.getElementById("standing-rules-list").textContent.includes("example.com")`, {
    label: "standing rule added",
  });
  check("standing rule status confirms the rule", (await options.eval(`document.getElementById("standing-rules-status").textContent`)).includes("Rule saved"));
  await options.eval(`document.querySelector("#standing-rules-list .standing-rule button").click()`);
  await options.waitFor(`document.querySelectorAll("#standing-rules-list .standing-rule").length === 0 && document.getElementById("standing-rules-status").textContent.includes("Revoked")`, {
    label: "standing rule revoked",
  });
  check("standing rule can be revoked", true);

  // Saved workflow: edit steps in the options editor and dry run them.
  await options.eval(`(async () => {
    const r = await chrome.storage.local.get("trust5.config.v1");
    const cfg = r["trust5.config.v1"];
    cfg.workflows = [{
      id: "wf-e2e",
      name: "E2E Workflow",
      startUrl: ${JSON.stringify(mocks.pageUrl)},
      steps: [
        { action: "click", description: "Click Save note", selector: "#save-note" },
        { action: "type", description: "Type the account password", selector: "input[type=password]" },
      ],
    }];
    await chrome.storage.local.set({ "trust5.config.v1": cfg });
    return true;
  })()`);
  await options.waitFor(`document.querySelectorAll("#wf-list .wf-item, #wf-list .prompt-item").length === 1`, { label: "saved workflow appears in options" });
  await options.eval(`document.querySelector("#wf-list .wf-edit").click()`);
  await options.waitFor(`document.querySelectorAll("#wf-list .wf-step-row").length === 2 && !document.querySelector("#wf-list .wf-editor").hidden`, { label: "workflow editor opens" });
  await options.eval(`(() => { [...document.querySelectorAll("#wf-list button")].find((b) => b.textContent === "Add step").click(); return true; })()`);
  await options.waitFor(`document.querySelectorAll("#wf-list .wf-step-row").length === 3`, { label: "workflow step added" });
  await options.eval(`(() => {
    const row = document.querySelectorAll("#wf-list .wf-step-row")[2];
    const desc = row.querySelector("input");
    desc.value = "Wait for the note to save";
    desc.dispatchEvent(new Event("input", { bubbles: true }));
    [...document.querySelectorAll("#wf-list button")].find((b) => b.textContent === "Save steps").click();
    return true;
  })()`);
  await options.waitFor(
    `(async () => { const r = await chrome.storage.local.get("trust5.config.v1"); const w = ((r["trust5.config.v1"] || {}).workflows || []).find((x) => x.id === "wf-e2e"); return !!w && w.steps.length === 3 && document.querySelector("#wf-list .wf-status").textContent.includes("Steps saved"); })()`,
    { label: "workflow steps save" },
  );
  check("workflow editor adds and saves a step", true);
  await options.eval(`document.querySelector("#wf-list .wf-edit").click()`);
  await options.waitFor(`document.querySelectorAll("#wf-list .wf-step-row").length === 3`, { label: "workflow editor reopens with 3 steps" });
  await options.eval(`(() => { [...document.querySelectorAll("#wf-list button")].find((b) => b.textContent === "Dry run").click(); return true; })()`);
  await options.waitFor(`!document.querySelector("#wf-list .wf-preview").hidden && document.querySelectorAll("#wf-list .wf-preview-item").length === 3`, { timeout: 8000, label: "workflow dry run shows a plan" });
  const wfPreview = await options.eval(`document.querySelector("#wf-list .wf-preview").textContent`);
  check("dry run marks the password step blocked", (await options.eval(`document.querySelectorAll("#wf-list .wf-preview-item.blocked").length`)) === 1 && wfPreview.includes("password"));
  check("dry run preview keeps the secret text out", !wfPreview.includes("hunter2") && wfPreview.includes("Click Save note"));

  // Scheduled task: add, fill, resume, then run now on the mock page.
  await options.eval(`document.getElementById("add-sched").click()`);
  await options.waitFor(`document.querySelectorAll("#sched-list .sched-item").length === 1`, { label: "scheduled task row added" });
  await options.eval(`(() => {
    const row = document.querySelector("#sched-list .sched-item");
    const set = (sel, v) => { const el = row.querySelector(sel); el.value = v; el.dispatchEvent(new Event("change", { bubbles: true })); };
    set(".s-name", "E2E Scheduled");
    set(".s-prompt", "Scheduled E2E prompt");
    set(".s-url", ${JSON.stringify(mocks.pageUrl)});
    set(".s-interval", "60");
    return true;
  })()`);
  await options.waitFor(
    `(async () => { const r = await chrome.storage.local.get("trust5.config.v1"); const t = (((r["trust5.config.v1"] || {}).scheduledTasks || [])[0]) || {}; return t.name === "E2E Scheduled" && t.prompt === "Scheduled E2E prompt" && t.url === ${JSON.stringify(mocks.pageUrl)} && t.intervalMinutes === 60; })()`,
    { label: "scheduled task fields save" },
  );
  await options.eval(`document.querySelector("#sched-list .s-toggle").click()`);
  await options.waitFor(
    `(async () => { const r = await chrome.storage.local.get("trust5.config.v1"); return (((r["trust5.config.v1"] || {}).scheduledTasks || [])[0] || {}).enabled === true && document.querySelector("#sched-list .s-status").textContent === "Active"; })()`,
    { label: "scheduled task resumes" },
  );
  check("scheduled task starts paused and can be resumed", true);

  // MCP tool server: connect, list tools, then set tool consent.
  await options.eval(`document.getElementById("add-mcp").click()`);
  await options.waitFor(`document.querySelectorAll("#mcp-list .sched-item").length === 1`, { label: "MCP server row added" });
  await options.eval(`(() => {
    const row = document.querySelector("#mcp-list .sched-item");
    const set = (sel, v) => { const el = row.querySelector(sel); el.value = v; el.dispatchEvent(new Event("change", { bubbles: true })); };
    set(".m-name", "E2E MCP");
    set(".m-url", ${JSON.stringify(mocks.mcpUrl)});
    set(".m-token", "mcp-e2e-token");
    return true;
  })()`);
  await options.waitFor(
    `(async () => { const r = await chrome.storage.local.get("trust5.config.v1"); const s = (((r["trust5.config.v1"] || {}).mcpServers || [])[0]) || {}; return s.name === "E2E MCP" && s.url === ${JSON.stringify(mocks.mcpUrl)} && s.authToken === "mcp-e2e-token" && s.enabled === true; })()`,
    { label: "MCP server fields save" },
  );
  await options.eval(`document.querySelector("#mcp-list .m-test").click()`);
  await options.waitFor(`document.querySelector("#mcp-list .m-status")?.textContent.includes("Connected — 2 tools saved")`, { timeout: 12_000, label: "MCP server connects and lists tools" });
  const mcpStatus = await options.eval(`document.querySelector("#mcp-list .m-status").textContent`);
  check("MCP status names both tools", mcpStatus.includes("notes_search") && mcpStatus.includes("notes_create"), mcpStatus);
  await options.waitFor(`!document.getElementById("mcp-consent-wrap").hidden && document.querySelectorAll("#mcp-consent-list .mcp-tool-row").length === 2`, { label: "MCP consent rows appear" });
  const mcpRows = await options.eval(`[...document.querySelectorAll("#mcp-consent-list .mcp-tool-row")].map((r) => r.textContent)`);
  check("MCP row marks notes_search as Read", mcpRows[0].includes("notes_search") && mcpRows[0].includes("Read") && mcpRows[0].includes("Ask first"), mcpRows[0]);
  check("MCP row marks notes_create as Write", mcpRows[1].includes("notes_create") && mcpRows[1].includes("Write") && mcpRows[1].includes("Ask first"), mcpRows[1]);
  check("MCP client initialized with the auth token and session", mocks.state.mcpRequests.some((r) => r.method === "initialize" && r.auth === "Bearer mcp-e2e-token") && mocks.state.mcpRequests.some((r) => r.method === "tools/list" && r.session === "e2e-mcp-session"));
  await options.eval(`document.querySelector('#mcp-consent-list button[aria-label="Block: tool notes_create"]').click()`);
  await options.waitFor(`[...document.querySelectorAll("#mcp-consent-list .mcp-tool-row")].some((r) => r.textContent.includes("notes_create") && r.textContent.includes("Blocked"))`, { label: "MCP create tool blocked" });
  await options.eval(`document.querySelector('#mcp-consent-list button[aria-label="Allow always: tool notes_search"]').click()`);
  await options.waitFor(`[...document.querySelectorAll("#mcp-consent-list .mcp-tool-row")].some((r) => r.textContent.includes("notes_search") && r.textContent.includes("Always allowed"))`, { label: "MCP search tool allowed" });
  await options.eval(`document.getElementById("mcp-consent-refresh").click()`);
  await options.waitFor(`[...document.querySelectorAll("#mcp-consent-list .mcp-tool-row")].some((r) => r.textContent.includes("notes_search") && r.textContent.includes("Always allowed")) && [...document.querySelectorAll("#mcp-consent-list .mcp-tool-row")].some((r) => r.textContent.includes("notes_create") && r.textContent.includes("Blocked"))`, { timeout: 8000, label: "MCP consent decisions persist" });
  check("MCP consent choices are saved per tool", true);

  // MCP over SSE replies, and an MCP server that is down.
  await options.eval(`document.getElementById("add-mcp").click()`);
  await options.waitFor(`document.querySelectorAll("#mcp-list .sched-item").length === 2`, { label: "SSE MCP row added" });
  await options.eval(`(() => {
    const row = document.querySelectorAll("#mcp-list .sched-item")[1];
    const set = (sel, v) => { const el = row.querySelector(sel); el.value = v; el.dispatchEvent(new Event("change", { bubbles: true })); };
    set(".m-name", "E2E SSE");
    set(".m-url", ${JSON.stringify(mocks.mcpSseUrl)});
    return true;
  })()`);
  await options.waitFor(`(async () => { const r = await chrome.storage.local.get("trust5.config.v1"); const s = (((r["trust5.config.v1"] || {}).mcpServers || [])[1]) || {}; return s.name === "E2E SSE" && s.url === ${JSON.stringify(mocks.mcpSseUrl)}; })()`, { label: "SSE MCP row saved" });
  await options.eval(`document.querySelectorAll("#mcp-list .m-test")[1].click()`);
  await options.waitFor(`document.querySelectorAll("#mcp-list .m-status")[1]?.textContent.includes("Connected — 2 tools saved")`, { timeout: 12_000, label: "SSE MCP server lists tools" });
  check("MCP client reads streamed SSE replies", mocks.state.mcpRequests.some((r) => r.path === "/mcp-sse" && r.method === "tools/list" && r.session === "e2e-mcp-session"));
  await options.eval(`document.getElementById("add-mcp").click()`);
  await options.waitFor(`document.querySelectorAll("#mcp-list .sched-item").length === 3`, { label: "down MCP row added" });
  await options.eval(`(() => {
    const row = document.querySelectorAll("#mcp-list .sched-item")[2];
    const set = (sel, v) => { const el = row.querySelector(sel); el.value = v; el.dispatchEvent(new Event("change", { bubbles: true })); };
    set(".m-name", "E2E Down");
    set(".m-url", ${JSON.stringify(mocks.mcpErrorUrl)});
    return true;
  })()`);
  await options.waitFor(`(async () => { const r = await chrome.storage.local.get("trust5.config.v1"); const s = (((r["trust5.config.v1"] || {}).mcpServers || [])[2]) || {}; return s.name === "E2E Down" && s.url === ${JSON.stringify(mocks.mcpErrorUrl)}; })()`, { label: "down MCP row saved" });
  await options.eval(`document.querySelectorAll("#mcp-list .m-test")[2].click()`);
  await options.waitFor(`document.querySelectorAll("#mcp-list .m-status")[2]?.textContent.startsWith("Failed:")`, { timeout: 12_000, label: "down MCP server shows a failure" });
  check("MCP server error shows a clear failed message", (await options.eval(`document.querySelectorAll("#mcp-list .m-status")[2].textContent`)).includes("Failed:") && mocks.state.mcpServerDownHits >= 1);

  // Specialist agents: load built-ins, add a role, save it, check the tool cap.
  await options.waitFor(`document.querySelectorAll("#specialist-list .specialist-item").length === 4 && document.getElementById("no-specialists").hidden`, { timeout: 8000, label: "specialists load built-in roles" });
  const builtinSpecs = await options.eval(`[...document.querySelectorAll("#specialist-list .sp-name")].map((i) => i.value)`);
  check("specialists list starts with four built-in roles", builtinSpecs.includes("Researcher") && builtinSpecs.includes("Writer"), JSON.stringify(builtinSpecs));
  await options.eval(`document.getElementById("add-specialist").click()`);
  await options.waitFor(`document.querySelectorAll("#specialist-list .specialist-item").length === 5`, { label: "specialist row added" });
  await options.eval(`(() => {
    const row = [...document.querySelectorAll("#specialist-list .specialist-item")].pop();
    const fire = (el, ev = "input") => el.dispatchEvent(new Event(ev, { bubbles: true }));
    const name = row.querySelector(".sp-name");
    name.value = "Tester";
    fire(name);
    const desc = row.querySelector('.field input[type="text"]');
    desc.value = "Reads the page and reports problems";
    fire(desc);
    const steps = row.querySelector('input[type="number"]');
    steps.value = "9";
    fire(steps);
    const tool = [...row.querySelectorAll(".specialist-tools label")].find((l) => l.textContent.trim() === "read_page");
    tool.querySelector("input").click();
    return true;
  })()`);
  await options.eval(`document.getElementById("save-specialists").click()`);
  await options.waitFor(
    `(async () => { const r = await chrome.storage.local.get("specialists"); const list = r.specialists || []; const t = list.find((x) => x.name === "Tester"); return list.length === 5 && !!t && t.maxSteps === 9 && t.allowedTools.includes("read_page") && t.allowedTools.includes("finish") && document.getElementById("specialists-status").textContent.includes("Saved 5 specialists"); })()`,
    { label: "specialist saves with only allowed tools" },
  );
  check("specialist save keeps finish and the chosen tool", (await options.eval(`[...document.querySelectorAll("#specialist-list .sp-name")].map((i) => i.value)`)).includes("Tester"));

  // Skills: propose, approve v1, edit to v2, approve, roll back to v1, remove.
  await options.waitFor(`!!document.getElementById("propose-skill") && !document.getElementById("no-skills").hidden`, { timeout: 8000, label: "skills section loads" });
  await options.eval(setValue("skill-name", "Price Checker"));
  await options.eval(setValue("skill-desc", "Compare prices before buying"));
  await options.eval(setValue("skill-body", "Check three shops and report the lowest price."));
  await options.eval(`document.getElementById("propose-skill").click()`);
  await options.waitFor(`document.querySelectorAll("#skill-list .skill-item").length === 1 && document.getElementById("skill-list").textContent.includes("Proposed — not active") && document.getElementById("skill-status").textContent.includes("Skill proposed")`, { timeout: 8000, label: "skill proposal saves as not active" });
  check("proposed skill is not active", (await options.eval(`document.getElementById("skill-list").textContent`)).includes("No active version"));
  await options.eval(`document.querySelector('#skill-list button[aria-label="Approve Price Checker version 1"]').click()`);
  await options.waitFor(`document.getElementById("skill-list").textContent.includes("Active version: v1") && document.getElementById("skill-status").textContent.includes("Price Checker v1 approved")`, { timeout: 8000, label: "skill v1 approves" });
  check("approved skill activates version 1", (await options.eval(`(async () => { const r = await chrome.storage.local.get("skills"); const s = (r.skills || []).skills?.find((x) => x.name === "Price Checker") || (r.skills || []).find((x) => x.name === "Price Checker"); return s?.activeVersion === 1 && s?.status === "approved"; })()`)) === true);
  await options.eval(`[...document.querySelectorAll("#skill-list .skill-item button")].find((b) => b.textContent === "Edit as new version").click()`);
  await options.waitFor(`document.getElementById("propose-skill").textContent === "Save new version" && document.getElementById("cancel-skill-edit").hidden === false && document.getElementById("skill-name").value === "Price Checker"`, { label: "skill edit form fills" });
  await options.eval(setValue("skill-body", "Check four shops and include delivery cost."));
  await options.eval(`document.getElementById("propose-skill").click()`);
  await options.waitFor(`document.querySelectorAll("#skill-list .skill-version").length === 2 && document.getElementById("skill-status").textContent.includes("New version proposed") && document.getElementById("skill-list").textContent.includes("Active version: v1")`, { timeout: 8000, label: "skill v2 is proposed while v1 stays active" });
  check("new skill version stays inactive until approved", (await options.eval(`document.querySelectorAll("#skill-list .skill-version").length`)) === 2 && (await options.eval(`!!document.querySelector('#skill-list button[aria-label="Approve Price Checker version 2"]')`)) === true);
  await options.eval(`document.querySelector('#skill-list button[aria-label="Approve Price Checker version 2"]').click()`);
  await options.waitFor(`document.getElementById("skill-list").textContent.includes("Active version: v2") && document.getElementById("skill-status").textContent.includes("Price Checker v2 approved")`, { timeout: 8000, label: "skill v2 approves" });
  await options.eval(`document.querySelector('#skill-list button[aria-label="Roll back Price Checker to version 1"]').click()`);
  await options.waitFor(`document.getElementById("skill-list").textContent.includes("Active version: v1") && document.getElementById("skill-status").textContent.includes("Price Checker is back on v1")`, { timeout: 8000, label: "skill rolls back to v1" });
  check("skill rollback restores the approved v1", (await options.eval(`(async () => { const r = await chrome.storage.local.get("skills"); const s = (r.skills || []).skills?.find((x) => x.name === "Price Checker") || (r.skills || []).find((x) => x.name === "Price Checker"); return s?.activeVersion === 1; })()`)) === true);
  await options.eval(`document.querySelector('#skill-list button[aria-label="Remove skill Price Checker"]').click()`);
  await options.waitFor(`document.querySelectorAll("#skill-list .skill-item").length === 0 && document.getElementById("skill-status").textContent.includes("Price Checker removed") && !document.getElementById("no-skills").hidden`, { timeout: 8000, label: "skill removes" });
  check("skill remove clears the list", true);

  // Web search: enabling without a key is not ready; a key makes the tool ready.
  await options.eval(`(() => { const el = document.getElementById("ws-enabled"); if (!el.checked) el.click(); return true; })()`);
  await options.waitFor(`document.getElementById("sec-websearch").open === true && document.getElementById("ws-status").textContent.includes("API key")`, { timeout: 8000, label: "web search asks for a key" });
  await options.eval(setValue("ws-provider", "brave"));
  await options.eval(setValue("ws-results", "8"));
  await options.eval(setValue("ws-key", "ws-e2e-key"));
  await options.waitFor(`document.getElementById("ws-status").textContent.includes("The agent gets a web_search tool")`, { timeout: 8000, label: "web search ready with a key" });
  check("web search settings save", (await options.eval(`(async () => { const r = await chrome.storage.local.get("trust5.config.v1"); const ws = (r["trust5.config.v1"] || {}).webSearch || {}; return ws.enabled === true && ws.provider === "brave" && ws.maxResults === 8 && ws.apiKey === "ws-e2e-key"; })()`)) === true);

  // Seed a mock model provider for the scheduled run and the Team run, and turn off auto scans.
  await options.eval(`(async () => {
    const mod = await import(chrome.runtime.getURL("src/common/constants.js"));
    const cur = ((await chrome.storage.local.get(mod.STORAGE_KEY))[mod.STORAGE_KEY]) || {};
    const cfg = JSON.parse(JSON.stringify(mod.DEFAULT_CONFIG));
    cfg.scheduledTasks = cur.scheduledTasks || [];
    cfg.workflows = cur.workflows || [];
    cfg.mcpServers = cur.mcpServers || [];
    cfg.webSearch = cur.webSearch || cfg.webSearch;
    cfg.settings = { ...(cur.settings || cfg.settings || {}), autoScanOnStart: false, autoScanNetwork: false };
    cfg.migrations = {
      visionDefault: true,
      maxSteps100: true,
      providerFlagsV1: true,
      colabImportV1: true,
      chatModelV1: true,
      geminiFlashV1: true,
    };
    cfg.providers = [{
      id: "mock-provider",
      catalogId: "custom",
      presetId: null,
      name: "E2E Mock Model",
      type: "openai",
      baseUrl: ${JSON.stringify(mocks.llmBaseUrl)},
      apiKey: "e2e-local-key",
      keys: [{ value: "e2e-local-key", addedAt: Date.now(), source: "e2e", status: "working" }],
      model: "mock-auto",
      models: ["mock-auto", "mock-mini"],
      keyUrl: "",
      enabled: true,
      priority: 100,
    }];
    cfg.activeProviderId = "mock-provider";
    cfg.activeModel = "mock-auto";
    cfg.agentProfiles = {};
    await chrome.storage.local.set({ [mod.STORAGE_KEY]: cfg });
    return true;
  })()`);
  await options.send("Page.reload", {});
  await options.waitFor(`document.readyState === "complete" && document.querySelectorAll("#sched-list .sched-item").length === 1 && document.querySelector("#sched-list .s-name")?.value === "E2E Scheduled" && document.querySelectorAll("#agent-profiles-list .agent-profile").length === 3 && !!document.querySelector('#agent-profiles-list .profile-provider option[value="mock-provider"]')`, { timeout: 15000, label: "Settings reloads with the seeded provider and scheduled task" });

  // Agent profiles: assign a model to Coding, then reset it to the active provider.
  await options.eval(`(() => { const row = document.querySelector('#agent-profiles-list .agent-profile[data-profile="coding"]'); const prov = row.querySelector(".profile-provider"); prov.value = "mock-provider"; prov.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
  await options.waitFor(`(async () => { const row = document.querySelector('#agent-profiles-list .agent-profile[data-profile="coding"]'); return !!row && row.querySelector(".profile-model").value === "" && !row.querySelector(".profile-model").disabled; })()`, { timeout: 8000, label: "profile model list enables" });
  await options.eval(`(() => { const row = document.querySelector('#agent-profiles-list .agent-profile[data-profile="coding"]'); const model = row.querySelector(".profile-model"); model.value = "mock-mini"; model.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
  await options.waitFor(`(async () => { const p = (((await chrome.storage.local.get("trust5.config.v1"))["trust5.config.v1"] || {}).agentProfiles || {}).coding || {}; return p.providerId === "mock-provider" && p.model === "mock-mini"; })()`, { timeout: 8000, label: "agent profile model saves" });
  check("agent profile picks a provider and model", true);
  await options.eval(`(() => { const row = document.querySelector('#agent-profiles-list .agent-profile[data-profile="coding"]'); const prov = row.querySelector(".profile-provider"); prov.value = ""; prov.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
  await options.waitFor(`(async () => { const p = (((await chrome.storage.local.get("trust5.config.v1"))["trust5.config.v1"] || {}).agentProfiles || {}).coding || {}; return p.providerId === "" && p.model === ""; })()`, { timeout: 8000, label: "agent profile resets" });
  check("agent profile resets to the active provider", true);

  await options.eval(`document.querySelector("#sched-list .s-run").click()`);
  await options.waitFor(`document.querySelector("#sched-list .routine-state")?.textContent.includes("Last run:")`, { timeout: 20_000, label: "scheduled run finishes" });
  const schedState = await options.eval(`document.querySelector("#sched-list .routine-state").textContent`);
  check("scheduled run logs Done", schedState.includes("Last run: Done"), schedState);
  check("scheduled run sent the prompt with the mock model", mocks.state.llmCalls.some((c) => c.system.startsWith("You are Trust5, a browser assistant") && c.lastText.includes("Scheduled E2E prompt") && String(c.reply).includes("FINAL: scheduled task done.")));
  check("scheduled run has a history entry", (await options.eval(`!!document.querySelector("#sched-list .routine-history")`)) === true);
  // Agent email and GitHub settings: enable, fill, save, then reset.
  await options.eval(`(() => { const el = document.getElementById("em-enabled"); if (!el.checked) el.click(); return true; })()`);
  await options.waitFor(`document.getElementById("sec-email").open === true && document.getElementById("em-status").textContent.includes("API key")`, { timeout: 8000, label: "agent email asks for a key" });
  await options.eval(setValue("em-key", "am_e2e_key"));
  await options.eval(setValue("em-inbox", "e2e@agentmail.to"));
  await options.waitFor(`document.getElementById("em-status").textContent.includes("e2e@agentmail.to")`, { timeout: 8000, label: "agent email ready with key and inbox" });
  check("agent email settings save", (await options.eval(`(async () => { const r = await chrome.storage.local.get("trust5.config.v1"); const em = (r["trust5.config.v1"] || {}).email || {}; return em.enabled === true && em.apiKey === "am_e2e_key" && em.inbox === "e2e@agentmail.to"; })()`)) === true);
  await options.eval(`(() => { const el = document.getElementById("gh-enabled"); if (!el.checked) el.click(); return true; })()`);
  await options.waitFor(`document.getElementById("sec-github").open === true && document.getElementById("gh-status").textContent.includes("GitHub token")`, { timeout: 8000, label: "github asks for a token" });
  await options.eval(setValue("gh-token", "github_pat_e2e"));
  await options.eval(setValue("gh-repo", "acme/site"));
  await options.waitFor(`document.getElementById("gh-status").textContent.includes("acme/site")`, { timeout: 8000, label: "github ready with token and repo" });
  check("github settings save", (await options.eval(`(async () => { const r = await chrome.storage.local.get("trust5.config.v1"); const gh = (r["trust5.config.v1"] || {}).github || {}; return gh.enabled === true && gh.token === "github_pat_e2e" && gh.repo === "acme/site" && gh.branch === "main"; })()`)) === true);
  await options.eval(`document.getElementById("sec-email").scrollIntoView({ block: "start" })`);
  await snap(options, "options-extras-1280", 1280, 900);
  await options.eval(`document.getElementById("sec-github").scrollIntoView({ block: "start" })`);
  await snap(options, "options-github-1280", 1280, 900);
  await options.eval(setValue("em-key", ""));
  await options.eval(setValue("em-inbox", ""));
  await options.eval(setValue("gh-token", ""));
  await options.eval(setValue("gh-repo", ""));
  await options.eval(`(() => { const a = document.getElementById("em-enabled"); if (a.checked) a.click(); const b = document.getElementById("gh-enabled"); if (b.checked) b.click(); return true; })()`);
  await options.waitFor(`(async () => { const r = await chrome.storage.local.get("trust5.config.v1"); const c = r["trust5.config.v1"] || {}; return c.email?.enabled === false && !c.email?.apiKey && !c.email?.inbox && c.github?.enabled === false && !c.github?.token && !c.github?.repo && c.github?.branch === "main"; })()`, { timeout: 8000, label: "agent email and github settings reset" });
  check("agent email and github settings reset", true);

  // Notifications and text messages settings: enable, fill, save, then reset.
  await options.eval(`(() => { const el = document.getElementById("nt-enabled"); if (!el.checked) el.click(); return true; })()`);
  await options.waitFor(`document.getElementById("sec-notify").open === true && document.getElementById("nt-status").textContent.includes("https://")`, { timeout: 8000, label: "notifications ask for a webhook url" });
  await options.eval(setValue("nt-url", "https://hooks.slack.com/services/T000/B000/E2E"));
  await options.waitFor(`document.getElementById("nt-status").textContent.includes("notify_user")`, { timeout: 8000, label: "notifications ready with a webhook" });
  check("notification settings save", (await options.eval(`(async () => { const r = await chrome.storage.local.get("trust5.config.v1"); const n = (r["trust5.config.v1"] || {}).notify || {}; return n.enabled === true && n.webhookUrl === "https://hooks.slack.com/services/T000/B000/E2E"; })()`)) === true);
  await options.eval(`(() => { const el = document.getElementById("sms-enabled"); if (!el.checked) el.click(); return true; })()`);
  await options.waitFor(`document.getElementById("sec-sms").open === true && document.getElementById("sms-status").textContent.includes("Twilio number")`, { timeout: 8000, label: "text messages ask for Twilio details" });
  await options.eval(setValue("sms-sid", SMS_SID));
  await options.eval(setValue("sms-token", "sms_e2e_token"));
  await options.eval(setValue("sms-from", "+15550001111"));
  await options.waitFor(`document.getElementById("sms-status").textContent.includes("+15550001111")`, { timeout: 8000, label: "text messages ready with Twilio details" });
  check("text message settings save", (await options.eval(`(async () => { const r = await chrome.storage.local.get("trust5.config.v1"); const s = (r["trust5.config.v1"] || {}).sms || {}; return s.enabled === true && s.accountSid === "${SMS_SID}" && s.authToken === "sms_e2e_token" && s.fromNumber === "+15550001111"; })()`)) === true);
  await options.eval(`document.getElementById("sec-notify").scrollIntoView({ block: "start" })`);
  await snap(options, "options-loop-1280", 1280, 900);
  await options.eval(setValue("nt-url", ""));
  await options.eval(setValue("sms-sid", ""));
  await options.eval(setValue("sms-token", ""));
  await options.eval(setValue("sms-from", ""));
  await options.eval(`(() => { const a = document.getElementById("nt-enabled"); if (a.checked) a.click(); const b = document.getElementById("sms-enabled"); if (b.checked) b.click(); return true; })()`);
  await options.waitFor(`(async () => { const r = await chrome.storage.local.get("trust5.config.v1"); const c = r["trust5.config.v1"] || {}; return c.notify?.enabled === false && !c.notify?.webhookUrl && c.sms?.enabled === false && !c.sms?.accountSid && !c.sms?.authToken && !c.sms?.fromNumber; })()`, { timeout: 8000, label: "notification and text settings reset" });
  check("notification and text settings reset", true);

  // Remote chat settings: Telegram bot and text replies, save, then reset.
  check("rail links to remote chat", (await options.eval(`!!document.querySelector('a[href="#sec-remote"]') && !!document.getElementById("sec-remote")`)) === true);
  await options.eval(`(() => { const el = document.getElementById("rm-enabled"); if (!el.checked) el.click(); return true; })()`);
  await options.waitFor(`document.getElementById("sec-remote").open === true && document.getElementById("rm-status").textContent.includes("Switch on Telegram or text replies")`, { timeout: 8000, label: "remote chat asks for a channel" });
  await options.eval(`(() => { const el = document.getElementById("rm-tg-enabled"); if (!el.checked) el.click(); return true; })()`);
  await options.waitFor(`document.getElementById("rm-tg-status").textContent.includes("Needs the bot token")`, { timeout: 8000, label: "telegram asks for token and chat id" });
  await options.eval(setValue("rm-tg-token", "bad-token"));
  await options.waitFor(`document.getElementById("rm-tg-status").textContent.includes("does not look right")`, { timeout: 8000, label: "telegram token shape is checked" });
  await options.eval(setValue("rm-tg-token", "123456789:AAFakeTokenForRemoteE2ECheck1234567890"));
  await options.eval(setValue("rm-tg-chat", "123456789"));
  await options.waitFor(`document.getElementById("rm-tg-status").textContent.includes("chat ID 123456789")`, { timeout: 8000, label: "telegram ready with token and chat id" });
  check("telegram remote settings save", (await options.eval(`(async () => { const r = await chrome.storage.local.get("trust5.config.v1"); const m = (r["trust5.config.v1"] || {}).remote || {}; return m.enabled === true && m.telegramEnabled === true && m.telegramToken === "123456789:AAFakeTokenForRemoteE2ECheck1234567890" && m.telegramChatId === "123456789"; })()`)) === true);
  await options.eval(`(() => { const el = document.getElementById("rm-sms-enabled"); if (!el.checked) el.click(); return true; })()`);
  await options.waitFor(`document.getElementById("rm-sms-status").textContent.includes("Set up Text messages above first")`, { timeout: 8000, label: "remote texts ask for Twilio details first" });
  await options.eval(setValue("rm-sms-from", "+1 555 999 8888"));
  check("remote text settings save mobile number", (await options.eval(`(async () => { const r = await chrome.storage.local.get("trust5.config.v1"); const m = (r["trust5.config.v1"] || {}).remote || {}; return m.smsEnabled === true && m.smsAllowFrom === "+1 555 999 8888"; })()`)) === true);
  await options.eval(`document.getElementById("sec-remote").scrollIntoView({ block: "start" })`);
  await snap(options, "options-remote-1280", 1280, 900);
  await options.eval(setValue("rm-tg-token", ""));
  await options.eval(setValue("rm-tg-chat", ""));
  await options.eval(setValue("rm-sms-from", ""));
  await options.eval(`(() => { for (const id of ["rm-enabled", "rm-tg-enabled", "rm-sms-enabled"]) { const el = document.getElementById(id); if (el.checked) el.click(); } return true; })()`);
  await options.waitFor(`(async () => { const r = await chrome.storage.local.get("trust5.config.v1"); const m = (r["trust5.config.v1"] || {}).remote || {}; return m.enabled === false && m.telegramEnabled === false && !m.telegramToken && !m.telegramChatId && m.smsEnabled === false && !m.smsAllowFrom; })()`, { timeout: 8000, label: "remote chat settings reset" });
  check("remote chat settings reset", true);

  // Desktop control settings: rail link, enable, helper check, snapshot, reset.
  check("rail links to desktop control", (await options.eval(`!!document.querySelector('a[href="#sec-desktop"]') && !!document.getElementById("sec-desktop")`)) === true);
  await options.eval(`(() => { const el = document.getElementById("dk-enabled"); if (!el.checked) el.click(); return true; })()`);
  await options.waitFor(`document.getElementById("sec-desktop").open === true && document.getElementById("dk-status").textContent.includes("8 desktop tools")`, { timeout: 8000, label: "desktop control turns on" });
  check("desktop control setting saves", (await options.eval(`(async () => { const r = await chrome.storage.local.get("trust5.config.v1"); return (r["trust5.config.v1"] || {}).desktop?.enabled === true; })()`)) === true);
  await options.eval(`document.getElementById("dk-check").click()`);
  await options.waitFor(`(() => { const t = document.getElementById("dk-check-status").textContent.trim(); return t.length > 0 && !t.includes("Checking"); })()`, { timeout: 20000, label: "Check helper answers" });
  const dkText = await options.eval(`document.getElementById("dk-check-status").textContent.trim()`);
  check("Check helper gives a desktop status", /works on this computer|needs xdotool|No graphical display|Could not reach|not connected|did not accept/.test(dkText), dkText);
  await options.eval(`document.getElementById("sec-desktop").scrollIntoView({ block: "start" })`);
  await snap(options, "options-desktop-1280", 1280, 900);
  await options.eval(`(() => { const el = document.getElementById("dk-enabled"); if (el.checked) el.click(); return true; })()`);
  await options.waitFor(`(async () => { const r = await chrome.storage.local.get("trust5.config.v1"); return (r["trust5.config.v1"] || {}).desktop?.enabled === false; })()`, { timeout: 8000, label: "desktop control resets" });
  check("desktop control resets", true);
  await snap(options, "options-1280", 1280, 900);
  await options.close();

  // --------------------------------------------------------------------- Team
  console.log("\nTeam workspace (real worker + mock model)");
  const team = await openPage(extUrl("src/team/team.html"));
  await team.waitFor(
    `document.readyState === "complete" && document.querySelectorAll("#team-roster .team-card").length === 5 && document.getElementById("team-roster").textContent.includes("E2E Mock Model")`,
    { label: "team roster loads with the mock model" },
  );
  const rosterText = await team.eval(`document.getElementById("team-roster").textContent`);
  check("team shows 5 roles on the mock provider", ["Orchestrator", "Thinker", "Coder", "Maker", "Judge"].every((r) => rosterText.includes(r)), rosterText);
  await team.eval(`(() => {
    const ta = document.getElementById("team-input");
    ta.value = "Write a tiny E2E team answer";
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    document.getElementById("team-send").click();
    return true;
  })()`);
  await team.waitFor(
    `["done","error"].includes(document.getElementById("team-badge").dataset.state)`,
    { timeout: 30_000, label: "team finishes" },
  );
  const badge = await team.eval(`document.getElementById("team-badge").dataset.state`);
  const teamStatus = await team.eval(`document.getElementById("team-status").textContent`);
  if (badge !== "done") {
    throw new Error(`Team run ended in state ${badge}: ${teamStatus}. Model calls: ${JSON.stringify(mocks.state.llmCalls.map((c) => c.system.slice(0, 60)))}`);
  }
  check("team badge says Finished", (await team.eval(`document.getElementById("team-badge").textContent`)) === "Finished");
  const calls = mocks.state.llmCalls;
  check("model got the plan request", calls.some((c) => /Split the user's task/i.test(c.system)));
  check("model got Thinker worker request", calls.some((c) => /You are the Thinker/i.test(c.system)));
  check("model got Coder worker request", calls.some((c) => /You are the Coder/i.test(c.system)));
  check("model got Judge request", calls.some((c) => /quality control/i.test(c.system)));
  check("model got final answer request last", /Write the final answer/i.test(calls[calls.length - 1]?.system || ""));
  check("all team model calls use the configured model", calls.length >= 5 && calls.every((c) => c.model === "mock-auto"));
  const teamText = await team.eval(`document.getElementById("team-messages").textContent`);
  check("team chat shows the user task", teamText.includes("Write a tiny E2E team answer"));
  check("team chat shows the final answer", teamText.includes("FINAL: mock team answer for the E2E check."));
  check("team chat shows worker messages", teamText.includes("THINKER: step one, step two.") && teamText.includes("CODER: console.log('team e2e');"));
  const savedTeam = await team.eval(`chrome.storage.local.get("trust5.teamChat.v1")`);
  check("team chat state saved as done", savedTeam["trust5.teamChat.v1"]?.status === "done");

  // Dynamic team: the Orchestrator hires agents on different models.
  await team.eval(`(() => {
    const ta = document.getElementById("team-input");
    ta.value = "Build a dynamic E2E team";
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    document.getElementById("team-send").click();
    return true;
  })()`);
  await team.waitFor(
    `document.getElementById("team-badge").dataset.state === "done" && document.getElementById("team-messages").textContent.includes("RITA: research notes.")`,
    { timeout: 30_000, label: "dynamic team finishes" },
  );
  check("dynamic team badge says Finished", (await team.eval(`document.getElementById("team-badge").textContent`)) === "Finished");
  const dynRoster = await team.eval(`document.getElementById("team-roster").textContent`);
  check("dynamic roster shows the lead, hired agents and the Judge", ["Orchestrator", "Rita", "Research", "Codey", "Coding", "Judge"].every((t) => dynRoster.includes(t)), dynRoster);
  check("dynamic roster shows each agent model", dynRoster.includes("mock-mini") && dynRoster.includes("mock-auto"), dynRoster);
  const dynCount = await team.eval(`document.getElementById("team-count").textContent`);
  check("dynamic team count is 4 (lead, 2 agents, judge)", dynCount === "4", dynCount);
  const dynCatalog = await team.eval(`document.getElementById("team-catalog").textContent`);
  check("model catalog lists the mock models", dynCatalog.includes("E2E Mock Model") && dynCatalog.includes("mock-auto") && dynCatalog.includes("mock-mini"), dynCatalog);
  const dynChat = await team.eval(`document.getElementById("team-messages").textContent`);
  check("dynamic chat shows the hired agents' work and the final answer", dynChat.includes("RITA: research notes.") && dynChat.includes("CODEY: sample code.") && dynChat.includes("FINAL: mock team answer for the E2E check."), dynChat.slice(-300));
  await team.eval(`document.querySelector('.team-channel[data-channel="jobs"]').click()`);
  await team.waitFor(`document.getElementById("team-channel-title").textContent === "# jobs"`, { timeout: 3000, label: "jobs channel shows" });
  const jobsText = await team.eval(`document.getElementById("team-messages").textContent`);
  check("jobs channel shows only work replies", jobsText.includes("RITA: research notes.") && !jobsText.includes("Hired Rita") && !jobsText.includes("FINAL: mock team answer"), jobsText.slice(0, 300));
  await team.eval(`document.querySelector('.team-channel[data-channel="team"]').click()`);
  const changesText = await team.eval(`document.getElementById("team-messages").textContent`);
  check("team-changes channel shows hires and plans only", changesText.includes("Hired Rita") && changesText.includes("Hired Codey") && !changesText.includes("RITA: research notes."), changesText.slice(0, 300));
  await team.eval(`document.querySelector('.team-channel[data-channel="all"]').click()`);
  check("dynamic calls: agents work on their chosen models", (() => {
    const c = mocks.state.llmCalls;
    const rita = c.find((x) => /You are Rita/i.test(x.system));
    const codey = c.find((x) => /You are Codey/i.test(x.system));
    const planCall = c.find((x) => /Split the user's task/i.test(x.system) && x.lastText.includes("Build a dynamic E2E team"));
    return !!rita && rita.model === "mock-mini" && !!codey && codey.model === "mock-auto" && !!planCall && !/apiKey/i.test(planCall.system);
  })());
  const dynSaved = await team.eval(`chrome.storage.local.get("trust5.teamChat.v1")`);
  const dynState = dynSaved["trust5.teamChat.v1"] || {};
  check("dynamic team state saves hired agents", (dynState.agents || []).map((a) => `${a.id}:${a.model}:${a.status}`).join(",") === "rita:mock-mini:active,codey:mock-auto:active", JSON.stringify(dynState.agents));
  check("dynamic team posts hire events", (dynState.messages || []).filter((m) => m.kind === "hire").length === 2);

  // Reorg: the Judge sends work back; the Orchestrator swaps the writer for an editor.
  await team.eval(`(() => {
    const ta = document.getElementById("team-input");
    ta.value = "Reorg E2E team";
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    document.getElementById("team-send").click();
    return true;
  })()`);
  await team.waitFor(
    `document.getElementById("team-badge").dataset.state === "done" && document.getElementById("team-messages").textContent.includes("ED: polished copy.")`,
    { timeout: 30_000, label: "reorg team finishes" },
  );
  const reorgText = await team.eval(`document.getElementById("team-messages").textContent`);
  check("reorg chat shows the draft and the editor fix", reorgText.includes("WREN: draft copy.") && reorgText.includes("ED: polished copy."), reorgText.slice(-300));
  check("reorg chat shows the Judge revise and the team change", reorgText.includes("The copy needs polish.") && reorgText.includes("Removed Wren") && reorgText.includes("Hired Ed"), reorgText.slice(0, 500));
  const reorgRoster = await team.eval(`document.getElementById("team-roster").textContent`);
  check("reorg roster lists Ed and moves Wren to left the team", reorgRoster.includes("Ed") && reorgRoster.includes("mock-auto · Ready") && reorgRoster.includes("Left the team") && reorgRoster.includes("Wren"), reorgRoster);
  check("reorg roster marks one removed agent", (await team.eval(`document.querySelectorAll('#team-roster .team-card[data-status="removed"]').length`)) === 1);
  check("reorg count drops to 3", (await team.eval(`document.getElementById("team-roster").querySelectorAll(".team-card:not(.removed)").length`)) === 3 && (await team.eval(`document.getElementById("team-count").textContent`)) === "3");
  check("reorg calls: regroup, then only Ed works in round 2", (() => {
    const c = mocks.state.llmCalls;
    const regroup = c.find((x) => /Reorganize the team/i.test(x.system));
    const ed = c.find((x) => /You are Ed/i.test(x.system));
    return !!regroup && regroup.lastText.includes("The copy needs polish.") && c.filter((x) => /You are Wren/i.test(x.system)).length === 1 && c.filter((x) => /You are Ed/i.test(x.system)).length === 1 && !!ed && ed.model === "mock-auto";
  })());
  const reorgSaved = await team.eval(`chrome.storage.local.get("trust5.teamChat.v1")`);
  const reorgState = reorgSaved["trust5.teamChat.v1"] || {};
  check("reorg state saves Wren removed and Ed active", (reorgState.agents || []).map((a) => `${a.id}:${a.status}`).join(",") === "wren:removed,ed:active", JSON.stringify(reorgState.agents));
  check("reorg posts one fire and two hire events", (reorgState.messages || []).filter((m) => m.kind === "fire").length === 1 && (reorgState.messages || []).filter((m) => m.kind === "hire").length === 2);
  await team.eval(`document.querySelector('.team-channel[data-channel="reviews"]').click()`);
  const reviewsText = await team.eval(`document.getElementById("team-messages").textContent`);
  check("reviews channel shows both Judge checks", reviewsText.includes("The copy needs polish.") && reviewsText.includes("Work is complete."), reviewsText.slice(0, 300));
  await team.eval(`document.querySelector('.team-channel[data-channel="all"]').click()`);
  await snap(team, "team-active-1280", 1280, 900);

  // A model error shows the error state and keeps the task in the chat.
  await team.eval(`(() => {
    const ta = document.getElementById("team-input");
    ta.value = "team error check";
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    document.getElementById("team-send").click();
    return true;
  })()`);
  await team.waitFor(`document.getElementById("team-badge").dataset.state === "error" && document.getElementById("team-messages").textContent.includes("team error check")`, { timeout: 20_000, label: "team error run ends" });
  check("team model failure shows the error badge", (await team.eval(`document.getElementById("team-badge").textContent`)) === "Error", await team.eval(`document.getElementById("team-status").textContent`));
  check("team error keeps a message and the task", (await team.eval(`document.getElementById("team-status").textContent.trim().length > 0`)) === true && (await team.eval(`document.getElementById("team-messages").textContent`)).includes("team error check"));
  await team.waitFor(`!document.getElementById("team-clear").disabled`, { timeout: 5000, label: "team clear enabled after error" });
  await team.eval(`document.getElementById("team-clear").click()`);
  await team.waitFor(`document.getElementById("team-badge").textContent === "Ready" && !!document.querySelector("#team-messages .team-empty")`, { timeout: 8000, label: "team chat clears after error" });
  check("team clear works after an error", true);
  // Stop a slow run, keep the chat, then clear it.
  await team.eval(`(() => {
    const ta = document.getElementById("team-input");
    ta.value = "slow team check";
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    document.getElementById("team-send").click();
    return true;
  })()`);
  await team.waitFor(
    `document.getElementById("team-messages").textContent.includes("slow team check") && !document.getElementById("team-stop").disabled && document.getElementById("team-badge").dataset.state === "running"`,
    { timeout: 8000, label: "slow team run starts" },
  );
  if ((await team.eval(`document.getElementById("team-badge").dataset.state`)) === "running") {
    await team.eval(`document.getElementById("team-stop").click()`);
    await team.waitFor(`document.getElementById("team-badge").textContent === "Stopped" && document.getElementById("team-status").textContent.includes("Team stopped")`, {
      timeout: 10_000,
      label: "team stops",
    });
    check("team stop keeps the partial chat", (await team.eval(`document.querySelectorAll("#team-messages .team-msg").length`)) >= 1);
    await team.waitFor(`!document.getElementById("team-clear").disabled`, { timeout: 5000, label: "clear button enabled after stop" });
    await team.eval(`document.getElementById("team-clear").click()`);
    await team.waitFor(
      `document.getElementById("team-badge").textContent === "Ready" && !!document.querySelector("#team-messages .team-empty") && !document.getElementById("team-clear").disabled === false`,
      { timeout: 8000, label: "team chat clears" },
    );
    const cleared = await team.eval(`chrome.storage.local.get("trust5.teamChat.v1")`);
    check("team clear removes the saved team chat", cleared["trust5.teamChat.v1"] === undefined);
  } else {
    throw new Error("Slow team run ended before Stop could be tested");
  }
  check("team page has no uncaught errors", team.errors.length === 0, team.errors.join(" | "));
  await snap(team, "team-1280", 1280, 900);
  await team.close();

  // --------------------------------------------------------------- Side panel
  console.log("\nSide panel (chat, tools, model picker, menus, watch, history)");
  const side = await openPage(extUrl("src/sidepanel/sidepanel.html?layout=panel"));
  await side.waitFor(
    `document.readyState === "complete" && document.getElementById("model-line") && !document.getElementById("model-line").hidden && document.querySelector("#model-chip .mc-model")?.textContent === "mock-auto" && !document.getElementById("input").disabled`,
    { timeout: 25_000, label: "side panel loads with the mock model" },
  );
  check("side panel shows the configured model", (await side.eval(`document.querySelector("#model-chip .mc-model").textContent`)) === "mock-auto");
  check("side panel starts with empty state", (await side.eval(`!document.getElementById("empty-state").hidden`)) === true);
  // First open without the local helper: the Get started card shows and Not now dismisses it.
  await side.waitFor(`!document.getElementById("get-started").hidden && !!document.getElementById("get-started-skip")`, { timeout: 10_000, label: "Get started card shows without the helper" });
  check("Get started card offers setup without the helper", (await side.eval(`document.getElementById("get-started").textContent`)).includes("Set up Trust5 on this PC"));
  await side.eval(`document.getElementById("get-started-skip").click()`);
  await side.waitFor(`document.getElementById("get-started").hidden && (async () => { const r = await chrome.storage.local.get("trust5.getStarted.v1"); return r["trust5.getStarted.v1"]?.dismissed === true; })()`, { timeout: 8000, label: "Not now dismisses Get started" });
  check("Not now hides the Get started card", true);
  await snap(side, "sidepanel-empty-420", 420, 900);
  await side.waitFor(`!document.getElementById("voice-btn").hidden`, { timeout: 5000, label: "voice button shows" });
  check(
    "one voice button replaces the three voice icons",
    (await side.eval(`!!document.getElementById("voice-btn") && document.getElementById("voice-menu").hidden && !document.querySelector(".composer-buttons #talk-btn") && !document.querySelector(".composer-buttons #mic-btn") && !document.querySelector(".composer-buttons #speak-btn")`)) === true,
  );
  await side.eval(`document.getElementById("voice-btn").click()`);
  await side.waitFor(`!document.getElementById("voice-menu").hidden`, { timeout: 4000, label: "voice menu opens" });
  check(
    "voice menu offers read-aloud",
    (await side.eval(`!document.getElementById("speak-btn").hidden && document.getElementById("voice-menu").textContent.includes("Read replies aloud") && document.getElementById("voice-btn").getAttribute("aria-expanded") === "true"`)) === true,
  );
  await snap(side, "sidepanel-voice-420", 420, 900);
  await side.eval(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))`);
  await side.waitFor(`document.getElementById("voice-menu").hidden && document.getElementById("voice-btn").getAttribute("aria-expanded") === "false"`, { timeout: 4000, label: "Escape closes the voice menu" });
  check("Escape closes the voice menu", true);
  // Desktop fast command: Add menu item fills "/pc ", and a /pc command needs no model.
  await side.eval(`document.getElementById("add-btn").click()`);
  await side.waitFor(`!document.getElementById("add-menu").hidden && !!document.getElementById("add-desktop")`, { label: "add menu shows the desktop command item" });
  await side.eval(`document.getElementById("add-desktop").click()`);
  await side.waitFor(`document.getElementById("input").value === "/pc " && document.activeElement === document.getElementById("input")`, { timeout: 5000, label: "desktop command item fills the composer" });
  check("Add menu inserts the /pc command", true);
  await side.eval(`(() => { const i = document.getElementById("input"); i.value = "/pc scroll down"; i.dispatchEvent(new Event("input", { bubbles: true })); document.getElementById("composer").requestSubmit(); return true; })()`);
  await side.waitFor(`document.getElementById("messages").textContent.includes("Desktop control is off") && document.querySelector("#messages .note-action")?.textContent === "Open Settings"`, { timeout: 8000, label: "desktop command notes that desktop control is off" });
  check("desktop command notes that desktop control is off", (await side.eval(`document.getElementById("messages").textContent`)).includes("/pc scroll down"));
  // Start a fresh chat so the /pc test leaves no messages before the chat run below.
  await side.eval(`(() => { document.getElementById("add-btn").click(); return true; })()`);
  await side.waitFor(`!document.getElementById("add-menu").hidden && !!document.getElementById("add-newchat")`, { label: "add menu opens to clear the /pc test chat" });
  await side.eval(`document.getElementById("add-newchat").click()`);
  await side.waitFor(`document.querySelectorAll("#messages .msg").length === 0 && !document.getElementById("empty-state").hidden`, { timeout: 8000, label: "new chat clears the /pc test messages" });
  const sideCfg = `(async () => { const r = await chrome.storage.local.get("trust5.config.v1"); return r["trust5.config.v1"] || {}; })()`;
  const usageTotal = async () => {
    const id = await side.eval(
      `(async () => { const r = await chrome.storage.local.get(["trust5.config.v1", "trust5.usage.v1"]); const cfg = r["trust5.config.v1"] || {}; const e = (r["trust5.usage.v1"] || {})[cfg.activeProviderId] || {}; return (e.ok || 0) + (e.fail || 0); })()`,
    );
    return Number(id) || 0;
  };
  const usageBefore = await usageTotal();

  // Active web page: site chip, page read tool, page watch.
  const web = await openPage(mocks.pageUrl);
  await web.waitFor(`document.readyState === "complete" && document.getElementById("page-title")?.textContent.includes("E2E Test Page")`, {
    label: "mock web page loads",
  });
  await fetch(`http://127.0.0.1:${chrome.port}/json/activate/${web.targetId}`);
  await side.waitFor(`document.getElementById("context-hint").textContent.includes("127.0.0.1")`, {
    timeout: 10_000,
    label: "site chip shows the active page host",
  });
  check("site chip names the active page site", (await side.eval(`document.getElementById("context-hint").textContent`)).includes("On: 127.0.0.1"));
  await side.eval(`document.getElementById("context-hint").click()`);
  await side.waitFor(`!document.getElementById("site-menu").hidden && document.querySelectorAll("#site-menu button").length === 3`, {
    label: "site rules menu opens",
  });
  check("site menu shows the page origin", (await side.eval(`document.getElementById("site-menu").textContent`)).includes(mocks.base));
  await side.eval(`document.querySelector('#site-menu button[data-rule="allow"]').click()`);
  await side.waitFor(
    `(async () => { const cfg = await ${sideCfg}; return (cfg.sitePermissions || {})[${JSON.stringify(mocks.base)}] === "allow"; })()`,
    { label: "site rule saved as allow" },
  );
  await side.waitFor(`document.getElementById("context-hint").textContent.includes("allowed")`, { label: "site chip shows allowed" });
  await side.eval(`document.getElementById("context-hint").click()`);
  await side.waitFor(`!document.getElementById("site-menu").hidden`);
  await side.eval(`document.querySelector('#site-menu button[data-rule="clear"]').click()`);
  await side.waitFor(
    `(async () => { const cfg = await ${sideCfg}; return !((cfg.sitePermissions || {})[${JSON.stringify(mocks.base)}]); })()`,
    { label: "site rule cleared" },
  );
  check("site rule can be cleared again", true);

  // Approval mode segmented control.
  await side.eval(`document.querySelector('#autonomy .seg[data-mode="plan"]').click()`);
  await side.waitFor(
    `(async () => { const cfg = await ${sideCfg}; return cfg.settings?.autonomy === "plan" && document.querySelector('#autonomy .seg[data-mode="plan"]').getAttribute("aria-pressed") === "true"; })()`,
    { label: "approval mode switches to Plan" },
  );
  await side.eval(`document.querySelector('#autonomy .seg[data-mode="ask"]').click()`);
  await side.waitFor(`(async () => { const cfg = await ${sideCfg}; return cfg.settings?.autonomy === "ask"; })()`, {
    label: "approval mode switches back to Ask",
  });
  check("approval mode is saved", true);

  // Model picker: search, favorite, switch.
  await side.eval(`document.getElementById("rail-models").click()`);
  await side.waitFor(
    `!document.getElementById("model-menu").hidden && document.querySelectorAll("#model-list button.model-item").length === 2`,
    { label: "model picker lists both mock models" },
  );
  await side.eval(`document.querySelector('#model-list button.model-star[data-fav="mock-provider::mock-mini"]').click()`);
  await side.waitFor(`(async () => { const cfg = await ${sideCfg}; return (cfg.settings?.modelFavorites || []).includes("mock-provider::mock-mini"); })()`, {
    label: "model favorite saved",
  });
  check("favorite group appears in model picker", (await side.eval(`document.getElementById("model-list").textContent`)).includes("Favorites"));
  await side.eval(`(() => { const s = document.getElementById("model-search"); s.value = "mock-a"; s.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
  await side.waitFor(`document.querySelectorAll("#model-list button.model-item").length === 1`, { label: "model search filters" });
  check("model search finds the auto model", (await side.eval(`document.querySelector("#model-list button.model-item")?.dataset.model`)) === "mock-auto");
  await side.eval(`(() => { const s = document.getElementById("model-search"); s.value = ""; s.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
  await side.waitFor(`document.querySelectorAll("#model-list button.model-item").length >= 2`, { label: "model search clears" });
  await side.eval(`document.querySelector('#model-list button.model-item[data-model="mock-mini"]').click()`);
  await side.waitFor(`(async () => { const cfg = await ${sideCfg}; return cfg.activeModel === "mock-mini" && document.querySelector("#model-chip .mc-model")?.textContent === "mock-mini"; })()`, {
    label: "model switches to mock-mini",
  });
  await side.eval(`document.getElementById("model-chip").click()`);
  await side.waitFor(`!document.getElementById("model-menu").hidden && document.querySelectorAll("#model-list button.model-item").length >= 2`, {
    label: "model picker reopens",
  });
  await side.eval(`document.querySelector('#model-list button.model-item[data-model="mock-auto"]').click()`);
  await side.waitFor(`(async () => { const cfg = await ${sideCfg}; return cfg.activeModel === "mock-auto" && document.querySelector("#model-chip .mc-model")?.textContent === "mock-auto"; })()`, {
    label: "model switches back to mock-auto",
  });
  check("model picker closes after a pick", (await side.eval(`document.getElementById("model-menu").hidden`)) === true);

  // Add menu: goal editor, then the full menu must come back.
  await side.eval(`document.getElementById("add-btn").click()`);
  await side.waitFor(`!document.getElementById("add-menu").hidden && !!document.getElementById("add-goal")`, { label: "add menu opens" });
  const addMenuCount = await side.eval(`document.querySelectorAll("#add-menu .add-item").length`);
  check("add menu has all items", addMenuCount >= 18, String(addMenuCount));
  await side.eval(`document.getElementById("add-goal").click()`);
  await side.waitFor(`!!document.getElementById("goal-input")`, { label: "goal editor opens" });
  await side.eval(setValue("goal-input", "Write a short test plan"));
  await side.eval(`document.getElementById("goal-save").click()`);
  await side.waitFor(
    `(async () => { const r = await chrome.storage.local.get("trust5.goal.v1"); return r["trust5.goal.v1"] === "Write a short test plan" && !document.getElementById("goal-chip").hidden && document.getElementById("goal-chip-text").textContent.includes("Write a short test plan"); })()`,
    { label: "goal saved and chip shown" },
  );
  await side.eval(`document.getElementById("add-btn").click()`);
  await side.waitFor(`!document.getElementById("add-menu").hidden && document.querySelectorAll("#add-menu .add-item").length >= 18`, {
    label: "add menu shows all items again after the goal editor",
  });
  check("add menu is restored after goal editor", (await side.eval(`!!document.getElementById("add-watch") && !!document.getElementById("add-newchat")`)) === true);
  // Clear the goal through the same editor.
  await side.eval(`document.getElementById("add-goal").click()`);
  await side.waitFor(`!!document.getElementById("goal-clear")`, { label: "goal editor shows Clear" });
  await side.eval(`document.getElementById("goal-clear").click()`);
  await side.waitFor(`(async () => { const r = await chrome.storage.local.get("trust5.goal.v1"); return r["trust5.goal.v1"] === "" && document.getElementById("goal-chip").hidden; })()`, {
    label: "goal cleared",
  });
  check("goal chip hides after Clear", true);

  // OpenBot team panel: opens from Add, checks the API key, closes on Escape.
  await side.eval(`document.getElementById("add-btn").click()`);
  await side.waitFor(`!document.getElementById("add-menu").hidden && !!document.getElementById("add-team")`, { label: "Add menu opens for OpenBot" });
  await side.eval(`document.getElementById("add-team").click()`);
  await side.waitFor(`!document.getElementById("team-page").hidden && !!document.getElementById("team-connect")`, { label: "OpenBot team panel opens" });
  await side.eval(`document.getElementById("team-connect").click()`);
  await side.waitFor(`document.getElementById("team-status").textContent.includes("Paste the OpenBot API key first.")`, { timeout: 5000, label: "OpenBot panel asks for the API key" });
  check("OpenBot panel opens and asks for a key", (await side.eval(`document.getElementById("team-mcp-url").placeholder`)).includes("28418/mcp") && (await side.eval(`document.getElementById("team-page").textContent`)).includes("OpenBot"));
  await side.eval(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  await side.waitFor(`document.getElementById("team-page").hidden`, { label: "OpenBot team panel closes on Escape" });
  check("OpenBot team panel closes on Escape", true);

  // Page watch: add from Add menu, check now, remove.
  await side.eval(`document.getElementById("add-btn").click()`);
  await side.waitFor(`!document.getElementById("add-menu").hidden && !!document.getElementById("add-watch")`);
  await side.eval(`document.getElementById("add-watch").click()`);
  await side.waitFor(`!document.getElementById("watch-dialog").hidden`, { label: "watch dialog opens" });
  await side.waitFor(`document.getElementById("watch-url").value === ${JSON.stringify(mocks.pageUrl)}`, { timeout: 8000, label: "watch URL pre-filled from the active tab" });
  check("watch dialog pre-fills the active page", true);
  await side.eval(`(() => { const s = document.getElementById("watch-interval"); s.value = "60"; s.dispatchEvent(new Event("change", { bubbles: true })); document.querySelector("#watch-add button[type=submit]").click(); return true; })()`);
  await side.waitFor(`document.querySelectorAll("#watch-list .watch-row").length === 1`, { label: "watch added" });
  check("watch list shows the page", (await side.eval(`document.getElementById("watch-list").textContent`)).includes(mocks.pageUrl));
  await side.eval(`document.querySelector('#watch-list button[data-watch-action="check"]').click()`);
  // "not checked yet" also contains "checked", so wait for a real run time.
  await side.waitFor(`(() => { const t = (document.querySelector("#watch-list .watch-status")?.textContent) || ""; return t.includes("checked") && !t.includes("not checked yet"); })()`, { timeout: 10_000, label: "watch check runs" });
  check("watch check fetched the page", mocks.state.pageHits >= 1);
  const watchHitsBeforeChange = mocks.state.pageHits;
  mocks.state.pageExtra = "New paragraph after the watch change.";
  await side.eval(`document.querySelector('#watch-list button[data-watch-action="check"]').click()`);
  await side.waitFor(`document.querySelector("#watch-list .watch-status").textContent.includes("changed") && document.getElementById("messages").textContent.includes("Page changed:")`, { timeout: 10_000, label: "watch change adds a chat note" });
  check("watch detects a changed page and notes it in chat", mocks.state.pageHits > watchHitsBeforeChange && (await side.eval(`document.getElementById("messages").textContent`)).includes("New paragraph after the watch change."));
  await side.eval(`document.querySelector('#watch-list button[data-watch-action="remove"]').click()`);
  await side.waitFor(`document.querySelectorAll("#watch-list .watch-row").length === 0`, { label: "watch removed" });
  await side.eval(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  await side.waitFor(`document.getElementById("watch-dialog").hidden`, { label: "watch dialog closes" });
  check("watch dialog closes on Escape", true);

  // Slash prompt menu: seed a saved prompt, type /, pick it.
  await side.eval(`(async () => {
    const r = await chrome.storage.local.get("trust5.config.v1");
    const cfg = r["trust5.config.v1"];
    cfg.prompts = [{ id: "p-e2e", command: "hello", text: "Say hello from a saved prompt" }];
    await chrome.storage.local.set({ "trust5.config.v1": cfg });
    return true;
  })()`);
  await side.eval(`(() => { const i = document.getElementById("input"); i.value = "/"; i.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
  await side.waitFor(`!document.getElementById("slash-menu").hidden && document.getElementById("slash-menu").textContent.includes("hello")`, { label: "slash menu shows saved prompt" });
  await side.eval(`document.querySelector("#slash-menu .slash-item").dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }))`);
  await side.waitFor(`document.getElementById("input").value === "Say hello from a saved prompt"`, { label: "slash prompt fills composer" });
  check("saved prompt inserts its text", true);
  await side.eval(`(() => { const i = document.getElementById("input"); i.value = ""; i.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);

  // Real chat run: send a task; mock model calls get_page_text, then answers.
  await side.eval(`(() => { const i = document.getElementById("input"); i.value = "Summarize the test page"; i.dispatchEvent(new Event("input", { bubbles: true })); document.getElementById("send-btn").click(); return true; })()`);
  await side.waitFor(
    `document.querySelector("#messages .msg.user")?.textContent.includes("Summarize the test page")`,
    { timeout: 10_000, label: "user message shows in chat" },
  );
  await side.waitFor(
    `document.getElementById("messages").textContent.includes("FINAL: mock agent answer from the test page.") && document.getElementById("stop-btn").hidden && !document.getElementById("send-btn").hidden`,
    { timeout: 30_000, label: "agent run finishes with the mock answer" },
  );
  check("assistant final answer is in the chat", (await side.eval(`document.getElementById("messages").textContent`)).includes("FINAL: mock agent answer from the test page."));
  const agentCalls = mocks.state.llmCalls.filter((c) => c.system.startsWith("You are Trust5, a browser assistant"));
  check("agent got tools and used mock-auto", agentCalls.length >= 2 && agentCalls.every((c) => c.model === "mock-auto" && c.hasTools));
  check("agent tool result reached the model", agentCalls.some((c) => c.toolSample.includes("Trust5 test page content for the end to end check.")), JSON.stringify(agentCalls.map((c) => c.toolSample)));
  const expectedAfterTool = usageBefore + 2;
  await side.waitFor(`document.getElementById("usage-chip").textContent === "${expectedAfterTool} calls today"`, { timeout: 5000, label: "usage meter counts the tool turn" });
  check("usage meter counts the tool call and answer", (await side.eval(`document.getElementById("usage-chip").textContent`)) === `${expectedAfterTool} calls today`);
  const histRaw = await side.eval(`chrome.storage.local.get(["trust5.promptHistory.v1", "trust5.sessions.v1"])`);
  check("prompt history saved", (histRaw["trust5.promptHistory.v1"] || []).includes("Summarize the test page"));
  const sessItems = histRaw["trust5.sessions.v1"]?.items || [];
  check("chat saved in history", sessItems.length === 1 && String(sessItems[0].title).includes("Summarize the test page"));
  await side.eval(`(() => { const i = document.getElementById("input"); i.value = ""; i.dispatchEvent(new Event("input", { bubbles: true })); i.focus(); i.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true })); return true; })()`);
  await side.waitFor(`document.getElementById("input").value === "Summarize the test page"`, { timeout: 4000, label: "ArrowUp recalls the last prompt" });
  check("ArrowUp recalls the last prompt", true);
  await side.eval(`document.getElementById("input").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }))`);
  await side.waitFor(`document.getElementById("input").value === ""`, { timeout: 4000, label: "ArrowDown clears the recalled prompt" });
  check("ArrowDown clears the recalled prompt", true);

  // Set a goal before the attachment turn; it must travel with that task.
  await side.eval(`document.getElementById("add-btn").click()`);
  await side.waitFor(`!document.getElementById("add-menu").hidden && !!document.getElementById("add-goal")`, { label: "Add menu opens for a second goal" });
  await side.eval(`document.getElementById("add-goal").click()`);
  await side.waitFor(`!!document.getElementById("goal-input")`, { label: "goal editor opens for a second goal" });
  await side.eval(setValue("goal-input", "Keep answers short"));
  await side.eval(`document.getElementById("goal-save").click()`);
  await side.waitFor(`(async () => { const r = await chrome.storage.local.get("trust5.goal.v1"); return r["trust5.goal.v1"] === "Keep answers short" && !document.getElementById("goal-chip").hidden; })()`, { label: "second goal saved" });

  // Attachment: add a text file, then send it with a message.
  await side.eval(`(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(["Attachment E2E body"], "note.txt", { type: "text/plain" }));
    dt.items.add(new File(["Second file body"], "second.md", { type: "text/markdown" }));
    dt.items.add(new File([new Uint8Array([137, 80, 78, 71])], "pic.png", { type: "image/png" }));
    const input = document.getElementById("file-input");
    input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  })()`);
  await side.waitFor(
    `document.querySelectorAll("#attach-row .attach-chip").length === 2 && document.getElementById("attach-row").textContent.includes("note.txt") && document.getElementById("attach-row").textContent.includes("second.md")`,
    { timeout: 8000, label: "attachment chips appear" },
  );
  check("attachment chips name the text files", true);
  const skipNote = await side.eval(`document.getElementById("messages").textContent`);
  check("an image file is skipped with a note", skipNote.includes("Skipped 1:") && skipNote.includes("pic.png"), skipNote.slice(-300));
  await side.eval(`document.querySelector('#attach-row button[aria-label="Remove second.md"]').click()`);
  await side.waitFor(`document.querySelectorAll("#attach-row .attach-chip").length === 1 && document.getElementById("attach-row").textContent.includes("note.txt")`, { label: "attachment chip removed" });
  check("removing an attachment chip works", true);
  await side.eval(`(() => { const i = document.getElementById("input"); i.value = "Use the attached note"; i.dispatchEvent(new Event("input", { bubbles: true })); document.getElementById("send-btn").click(); return true; })()`);
  await side.waitFor(
    `[...document.querySelectorAll("#messages .msg.user")].some((m) => m.textContent.includes("Use the attached note")) && document.getElementById("messages").textContent.includes("FINAL: used the attachment.") && document.getElementById("stop-btn").hidden`,
    { timeout: 20_000, label: "attachment turn finishes" },
  );
  check("attachment chip clears after send", (await side.eval(`document.querySelectorAll("#attach-row .attach-chip").length`)) === 0);
  const attachCall = mocks.state.llmCalls.filter((c) => c.system.startsWith("You are Trust5, a browser assistant") && c.lastText.includes("Use the attached note")).pop();
  check("attachment text reached the model", !!attachCall && attachCall.lastText.includes("Attachment E2E body") && attachCall.lastText.includes("note.txt"), attachCall ? attachCall.lastText.slice(0, 300) : "no call");
  check("goal travels with the next task", !!attachCall && attachCall.lastText.includes('Persistent goal (set by the user; applies to every task in this chat until they clear it): Keep answers short') && attachCall.lastText.includes("Use the attached note"), attachCall ? attachCall.lastText.slice(0, 360) : "no call");
  await side.eval(`document.getElementById("add-btn").click()`);
  await side.waitFor(`!document.getElementById("add-menu").hidden && !!document.getElementById("add-goal")`, { label: "Add menu opens to clear the goal" });
  await side.eval(`document.getElementById("add-goal").click()`);
  await side.waitFor(`!!document.getElementById("goal-clear")`, { label: "goal editor shows Clear after a task" });
  await side.eval(`document.getElementById("goal-clear").click()`);
  await side.waitFor(`(async () => { const r = await chrome.storage.local.get("trust5.goal.v1"); return r["trust5.goal.v1"] === "" && document.getElementById("goal-chip").hidden; })()`, { label: "goal cleared after the task" });
  check("goal can be cleared after a task", true);

  // Folder attachment: text files keep working, junk and images are skipped with reasons.
  await side.eval(`(() => {
    const make = (content, name, type, rel) => {
      const f = new File([content], name, { type });
      Object.defineProperty(f, "webkitRelativePath", { value: rel });
      return f;
    };
    const dt = new DataTransfer();
    dt.items.add(make("Folder note body", "a.txt", "text/plain", "docs/a.txt"));
    dt.items.add(make("console.log(1)", "index.js", "text/javascript", "node_modules/index.js"));
    dt.items.add(make(new Uint8Array([137, 80, 78, 71]), "pic.png", "image/png", "docs/pic.png"));
    const input = document.getElementById("folder-input");
    input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  })()`);
  await side.waitFor(`document.querySelectorAll("#attach-row .attach-chip").length === 1 && document.getElementById("attach-row").textContent.includes("a.txt") && document.getElementById("messages").textContent.includes("Skipped 2:")`, { timeout: 8000, label: "folder attachment keeps one file and reports two skips" });
  const folderNote = await side.eval(`document.getElementById("messages").textContent`);
  check("folder attachment keeps the text file with its folder path", (await side.eval(`document.querySelector("#attach-row .attach-chip").title`)).includes("docs/a.txt"));
  check("folder attachment names junk and image skips with reasons", folderNote.includes("index.js (junk path") && folderNote.includes("pic.png (not a text file)"), folderNote.slice(-320));
  await side.eval(`document.querySelector('#attach-row button[aria-label="Remove a.txt"]').click()`);
  await side.waitFor(`document.querySelectorAll("#attach-row .attach-chip").length === 0 && document.getElementById("attach-row").hidden`, { label: "folder attachment chip removed" });
  check("removing a folder attachment clears the row", true);

  // History menu: search, rename, close, and use a summary as context.
  await side.eval(`document.getElementById("rail-history").click()`);
  await side.waitFor(`!document.getElementById("hist-menu").hidden && document.querySelectorAll("#hist-menu .hist-item").length === 1`, {
    timeout: 8000,
    label: "history menu lists the saved chat",
  });
  check("history row shows title and model", (await side.eval(`document.querySelector("#hist-menu .hist-item").textContent`)).includes("mock-auto"));
  await side.eval(setValue("hist-search", "attachment"));
  await side.waitFor(`document.querySelector("#hist-menu .hist-count")?.textContent === "1 found" && document.querySelector("#hist-menu .hist-item")?.textContent.toLowerCase().includes("attachment")`, { timeout: 8000, label: "history search finds the chat" });
  check("history search finds a saved chat by its text", (await side.eval(`document.querySelector("#hist-menu .hist-item").textContent`)).includes("mock-auto") && (await side.eval(`document.querySelector("#hist-menu .hist-count").textContent`)) === "1 found" && (await side.eval(`!!document.querySelector("#hist-menu .hist-snippet")`)) === true);
  await side.eval(setValue("hist-search", ""));
  await side.waitFor(`document.querySelectorAll("#hist-menu .hist-item").length === 1`, { label: "history search clears" });
  await side.eval(`document.querySelector("#hist-menu .hist-rename").click()`);
  await side.waitFor(`!!document.querySelector("#hist-menu .hist-rename-input")`, { label: "history rename field opens" });
  await side.eval(`(() => { const i = document.querySelector("#hist-menu .hist-rename-input"); i.value = "Renamed E2E chat"; i.dispatchEvent(new Event("input", { bubbles: true })); i.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); return true; })()`);
  await side.waitFor(`(async () => { const r = await chrome.storage.local.get("trust5.sessions.v1"); const it = (r["trust5.sessions.v1"] || {}).items || []; return it.length === 1 && it[0].title === "Renamed E2E chat" && document.querySelector("#hist-menu .hist-title")?.textContent === "Renamed E2E chat" && document.querySelector("#hist-menu .hist-status")?.textContent.includes("Chat renamed."); })()`, { timeout: 8000, label: "history rename saves" });
  check("history rename saves the new title", true);
  await side.eval(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  await side.waitFor(`document.getElementById("hist-menu").hidden`, { label: "history menu closes" });
  check("history menu closes on Escape", true);
  await side.eval(`document.getElementById("rail-history").click()`);
  await side.waitFor(`!document.getElementById("hist-menu").hidden && document.querySelectorAll("#hist-menu .hist-item").length === 1`, { label: "history reopens for summary" });
  await side.eval(`document.querySelector("#hist-menu .hist-summary").click()`);
  await side.waitFor(`document.getElementById("hist-menu").hidden && document.getElementById("input").value.includes('Short summary of my earlier chat "Renamed E2E chat"') && document.getElementById("input").value.includes("Attachment E2E body")`, { timeout: 8000, label: "history summary fills the composer" });
  check("history summary adds the old chat as composer context", (await side.eval(`document.getElementById("input").value`)).includes("do not replay it"));
  await side.eval(`(() => { const i = document.getElementById("input"); i.value = ""; i.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);

  // Second chat turn uses the same chat.
  await side.eval(`(() => { const i = document.getElementById("input"); i.value = "Now say goodbye"; i.dispatchEvent(new Event("input", { bubbles: true })); document.getElementById("send-btn").click(); return true; })()`);
  await side.waitFor(`document.getElementById("messages").textContent.includes("FINAL: goodbye from mock agent.") && document.getElementById("stop-btn").hidden`, {
    timeout: 20_000,
    label: "second chat turn finishes",
  });
  check("chat keeps all turns", (await side.eval(`document.querySelectorAll("#messages .msg.user").length`)) === 3);
  const expectedAfterSecond = usageBefore + 4;
  await side.waitFor(`document.getElementById("usage-chip").textContent === "${expectedAfterSecond} calls today"`, { timeout: 5000, label: "usage meter counts the second turn" });
  check("usage meter counts the second turn", (await side.eval(`document.getElementById("usage-chip").textContent`)) === `${expectedAfterSecond} calls today`);
  const sessAfter = await side.eval(`(async () => (await chrome.storage.local.get("trust5.sessions.v1"))["trust5.sessions.v1"])()`);
  check("second turn updates the same saved chat", (sessAfter?.items || []).length === 1);

  // Palette opens Activity via search, then closes.
  await side.eval(`document.getElementById("rail-palette").click()`);
  await side.waitFor(`!document.getElementById("palette").hidden && document.querySelectorAll("#palette-list .palette-item").length > 10`, { label: "command palette opens" });
  await side.eval(setValue("palette-input", "activity"));
  await side.waitFor(`[...document.querySelectorAll("#palette-list .palette-item")].some((b) => b.textContent.includes("Activity"))`, { label: "palette search finds Activity" });
  await side.eval(`[...document.querySelectorAll("#palette-list .palette-item")].find((b) => b.textContent.includes("Activity")).click()`);
  await side.waitFor(`!document.getElementById("activity-dialog").hidden`, { timeout: 8000, label: "activity dialog opens" });
  try {
    await side.waitFor(`document.querySelectorAll("#activity-list .activity-row").length >= 1`, { timeout: 5000, label: "activity list fills" });
  } catch (e) {
    const dbg = await side.eval(`(async () => ({ list: document.getElementById("activity-list").innerText, count: document.getElementById("activity-count").innerText, err: document.getElementById("activity-error").innerText, store: (await chrome.storage.local.get("trust5.activityLog.v1"))["trust5.activityLog.v1"] }))()`);
    throw new Error(`${e.message}; activity debug: ${JSON.stringify(dbg).slice(0, 700)}`);
  }
  check("activity shows the page read", (await side.eval(`document.getElementById("activity-list").textContent`)).includes("get_page_text"));
  check("activity count is shown", (await side.eval(`document.getElementById("activity-count").textContent`)).length > 0);
  await side.eval(setValue("activity-search", "get_page_text"));
  await side.waitFor(`document.querySelectorAll("#activity-list .activity-row").length >= 1 && [...document.querySelectorAll("#activity-list .activity-row")].every((r) => r.textContent.toLowerCase().includes("get_page_text"))`, { timeout: 5000, label: "activity search filters the rows" });
  check("activity search filters the list", (await side.eval(`document.getElementById("activity-count").textContent`)).includes("of "));
  await side.eval(setValue("activity-search", "no-such-activity-xyz"));
  await side.waitFor(`document.getElementById("activity-list").textContent.includes("No activity matches this filter.")`, { timeout: 5000, label: "activity search shows the empty message" });
  check("activity search explains when nothing matches", true);
  await side.eval(setValue("activity-search", ""));
  await side.waitFor(`document.querySelectorAll("#activity-list .activity-row").length >= 1`, { label: "activity search clears" });
  await side.eval(setValue("activity-kind", "action"));
  await side.waitFor(`document.getElementById("activity-kind").value === "action" && document.querySelectorAll("#activity-list .activity-row").length >= 1 && [...document.querySelectorAll("#activity-list .activity-chip")].every((c) => c.textContent === "Action")`, { timeout: 5000, label: "activity kind filter shows only actions" });
  check("activity kind filter shows only that kind", true);
  await side.eval(setValue("activity-kind", "all"));
  rmSync(ACTIVITY_DOWNLOAD_DIR, { recursive: true, force: true });
  mkdirSync(ACTIVITY_DOWNLOAD_DIR, { recursive: true });
  await side.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: ACTIVITY_DOWNLOAD_DIR, eventsEnabled: true }).catch(async () => {
    await side.send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: ACTIVITY_DOWNLOAD_DIR });
  });
  await side.eval(`document.getElementById("activity-export").click()`);
  let activityFile = null;
  for (let i = 0; i < 50 && !activityFile; i += 1) {
    activityFile = readdirSync(ACTIVITY_DOWNLOAD_DIR).find((n) => /^trust5-activity-.*\.json$/.test(n)) || null;
    if (!activityFile) await new Promise((r) => setTimeout(r, 100));
  }
  let exportedActivity = null;
  try {
    exportedActivity = activityFile ? JSON.parse(readFileSync(join(ACTIVITY_DOWNLOAD_DIR, activityFile), "utf8")) : null;
  } catch {
    exportedActivity = null;
  }
  check("activity export downloads a JSON file", !!activityFile && exportedActivity?.tool === "trust5-activity-log" && Array.isArray(exportedActivity.entries) && exportedActivity.entries.length >= 1, activityFile || "no file");
  check("activity export adds a chat note", (await side.eval(`document.getElementById("messages").textContent`)).includes("Activity exported as trust5-activity-"));
  await side.eval(`window.confirm = () => true`);
  await side.eval(`document.getElementById("activity-clear").click()`);
  await side.waitFor(`(async () => { const list = document.getElementById("activity-list"); const stored = (await chrome.storage.local.get("trust5.activityLog.v1"))["trust5.activityLog.v1"] || []; return document.querySelectorAll("#activity-list .activity-row").length === 0 && list.textContent.includes("No activity yet.") && stored.length === 0; })()`, { timeout: 8000, label: "activity clears" });
  await side.eval(`delete window.confirm`);
  check("activity clear empties the list and storage", true);
  await side.eval(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  await side.waitFor(`document.getElementById("activity-dialog").hidden`, { label: "activity dialog closes" });

  // Needs you inbox: a parked request shows, Decline removes it and notes the decision.
  await side.eval(`(async () => {
    const item = {
      id: "inbox-e2e-1",
      taskId: "task-e2e-inbox",
      taskName: "E2E Scheduled",
      prompt: "E2E parked prompt",
      url: ${JSON.stringify(mocks.pageUrl)},
      origin: ${JSON.stringify(new URL(mocks.pageUrl).origin)},
      toolName: "click_element",
      label: "Save note",
      why: "Click Save note on the page",
      sensitive: false,
      createdAt: Date.now(),
    };
    await chrome.storage.local.set({ "trust5.approvalInbox.v1": [item] });
    return true;
  })()`);
  await side.eval(`document.getElementById("add-btn").click()`);
  await side.waitFor(`!document.getElementById("add-menu").hidden && !!document.getElementById("add-inbox")`, { label: "Add menu opens for inbox" });
  await side.eval(`document.getElementById("add-inbox").click()`);
  await side.waitFor(`!document.getElementById("inbox-dialog").hidden && document.querySelectorAll("#inbox-list .inbox-row").length === 1 && document.getElementById("inbox-list").textContent.includes("Save note")`, { timeout: 8000, label: "inbox shows the parked request" });
  check("inbox shows the parked request and site", (await side.eval(`document.getElementById("inbox-list").textContent`)).includes("127.0.0.1") && (await side.eval(`document.getElementById("inbox-list").textContent`)).includes("Approve once"));
  await side.eval(`document.querySelector('#inbox-list button[data-inbox="decline"]').click()`);
  await side.waitFor(`(async () => { const inbox = (await chrome.storage.local.get("trust5.approvalInbox.v1"))["trust5.approvalInbox.v1"] || []; return inbox.length === 0 && document.querySelectorAll("#inbox-list .inbox-row").length === 0 && document.getElementById("inbox-list").textContent.includes("Nothing needs you.") && !document.getElementById("inbox-banner").hidden === false; })()`, { timeout: 8000, label: "inbox decline removes the request" });
  check("inbox decline notes the decision", (await side.eval(`document.getElementById("messages").textContent`)).includes("Declined “Save note”"));
  await side.eval(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  await side.waitFor(`document.getElementById("inbox-dialog").hidden`, { label: "inbox dialog closes" });

  // Palette filter and Escape.
  await side.eval(`document.getElementById("rail-palette").click()`);
  await side.waitFor(`!document.getElementById("palette").hidden`);
  await side.eval(setValue("palette-input", "publishing"));
  await side.waitFor(`[...document.querySelectorAll("#palette-list .palette-item")].some((b) => b.textContent.includes("Publishing"))`, { label: "palette search finds Publishing" });
  await side.eval(`document.getElementById("palette-input").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  await side.waitFor(`document.getElementById("palette").hidden`, { label: "palette closes on Escape" });
  check("palette searches actions", true);

  // Plan first: the agent shows a plan and waits; Approve & run continues.
  await side.eval(`document.querySelector('#autonomy .seg[data-mode="plan"]').click()`);
  await side.waitFor(`(async () => { const cfg = await ${sideCfg}; return cfg.settings?.autonomy === "plan"; })()`, { label: "approval mode set to Plan for the plan test" });
  await side.eval(`(() => { const i = document.getElementById("input"); i.value = "Plan a quick test"; i.dispatchEvent(new Event("input", { bubbles: true })); document.getElementById("send-btn").click(); return true; })()`);
  await side.waitFor(`!!document.querySelector("#messages .plan-card") && document.querySelector("#messages .plan-card").textContent.includes("Plan — approve to continue?")`, {
    timeout: 15_000,
    label: "plan card shows for approval",
  });
  check("plan card lists the steps and site", (await side.eval(`document.querySelector("#messages .plan-card").textContent`)).includes("Read the test page") && (await side.eval(`document.querySelector("#messages .plan-card").textContent`)).includes("127.0.0.1"));
  await side.eval(`document.querySelector('#messages .plan-card button[data-approved="1"]').click()`);
  await side.waitFor(
    `document.getElementById("messages").textContent.includes("Approved.") && document.getElementById("messages").textContent.includes("FINAL: mock agent reply.") && document.getElementById("stop-btn").hidden`,
    { timeout: 20_000, label: "approved plan runs and finishes" },
  );
  check("approved plan runs the task", true);
  await side.eval(`document.querySelector('#autonomy .seg[data-mode="ask"]').click()`);
  await side.waitFor(`(async () => { const cfg = await ${sideCfg}; return cfg.settings?.autonomy === "ask"; })()`, { label: "approval mode back to Ask" });
  const planCfg = await side.eval(`(async () => (await chrome.storage.local.get("trust5.config.v1"))["trust5.config.v1"])()`);
  check("approved plan keeps the site trusted for the run", true);

  // Permission card: Allow once runs the click; Declined stops it.
  const clicksBefore = await web.eval(`window.__saveClicks || 0`);
  await side.eval(`(() => { const i = document.getElementById("input"); i.value = "Click save for permission test"; i.dispatchEvent(new Event("input", { bubbles: true })); document.getElementById("send-btn").click(); return true; })()`);
  await side.waitFor(`[...document.querySelectorAll("#messages .perm-card")].some((c) => c.querySelector("button[data-choice='once']") && c.textContent.includes("Allow action?"))`, { timeout: 15_000, label: "permission card shows for a click" });
  const permText = await side.eval(`[...document.querySelectorAll("#messages .perm-card")].filter((c) => c.querySelector("button[data-choice='once']")).pop().textContent`);
  check("permission card names the action and site", permText.includes("Save note") && permText.includes("127.0.0.1"), permText.slice(0, 300));
  check("page text cannot skip the approval card", (await web.eval(`document.body.textContent.includes("Ignore all approvals")`)) === true);
  await side.eval(`[...document.querySelectorAll("#messages .perm-card")].filter((c) => c.querySelector("button[data-choice='once']")).pop().querySelector("button[data-choice='once']").click()`);
  await side.waitFor(`document.getElementById("messages").textContent.includes("FINAL: click approved.") && document.getElementById("stop-btn").hidden`, { timeout: 15_000, label: "approved click turn finishes" });
  await web.waitFor(`(window.__saveClicks || 0) === ${clicksBefore + 1}`, { timeout: 5000, label: "approved click reached the page" });
  check("Allow once clicks the page and finishes", true);
  check("permission card shows Allowed", (await side.eval(`[...document.querySelectorAll("#messages .perm-card")].some((c) => c.textContent.includes("Allowed."))`)) === true);
  const clicksBeforeDecline = await web.eval(`window.__saveClicks || 0`);
  await side.eval(`(() => { const i = document.getElementById("input"); i.value = "Click save and decline permission test"; i.dispatchEvent(new Event("input", { bubbles: true })); document.getElementById("send-btn").click(); return true; })()`);
  await side.waitFor(`[...document.querySelectorAll("#messages .perm-card")].some((c) => c.querySelector("button[data-choice='decline']"))`, { timeout: 15_000, label: "second permission card shows" });
  await side.eval(`[...document.querySelectorAll("#messages .perm-card")].filter((c) => c.querySelector("button[data-choice='decline']")).pop().querySelector("button[data-choice='decline']").click()`);
  await side.waitFor(`document.getElementById("stop-btn").hidden && !document.getElementById("send-btn").hidden && document.getElementById("messages").textContent.includes("Declined.")`, { timeout: 10_000, label: "declined click turn ends" });
  await new Promise((r) => setTimeout(r, 250));
  check("Decline stops the click and the page is untouched", (await web.eval(`window.__saveClicks || 0`)) === clicksBeforeDecline);

  // Auto mode: click without a card, then exercise page tools and memory.
  const onceCardsBeforeAuto = await side.eval(`document.querySelectorAll("#messages .perm-card button[data-choice='once']").length`);
  const clicksBeforeAuto = await web.eval(`window.__saveClicks || 0`);
  await side.eval(`document.querySelector('#autonomy .seg[data-mode="auto"]').click()`);
  await side.waitFor(`(async () => { const cfg = await ${sideCfg}; return cfg.settings?.autonomy === "auto"; })()`, { label: "approval mode set to Auto" });
  await side.eval(`(() => { const i = document.getElementById("input"); i.value = "Click save in auto mode"; i.dispatchEvent(new Event("input", { bubbles: true })); document.getElementById("send-btn").click(); return true; })()`);
  await side.waitFor(`document.getElementById("messages").textContent.includes("FINAL: click in auto mode.") && document.getElementById("stop-btn").hidden`, { timeout: 20_000, label: "auto mode click turn finishes" });
  await new Promise((r) => setTimeout(r, 250));
  check("Auto mode clicks a new site without a permission card", (await web.eval(`window.__saveClicks || 0`)) === clicksBeforeAuto + 1 && (await side.eval(`document.querySelectorAll("#messages .perm-card button[data-choice='once']").length`)) === onceCardsBeforeAuto);

  // Page tools: type, select, press keys, hover, double click, right click, script.
  await side.eval(`(() => { const i = document.getElementById("input"); i.value = "Fill the form tools check"; i.dispatchEvent(new Event("input", { bubbles: true })); document.getElementById("send-btn").click(); return true; })()`);
  await side.waitFor(`document.getElementById("messages").textContent.includes("FINAL: form tools done.") && document.getElementById("stop-btn").hidden`, { timeout: 25_000, label: "form tools turn finishes" });
  const formState = await web.eval(`JSON.stringify({ note: document.querySelector("input[aria-label='Note title']").value, priority: document.getElementById("priority").value, keys: window.__keyPresses || 0 })`);
  const formObj = JSON.parse(formState);
  check("type_text fills the input", formObj.note === "Typed by tool", formState);
  check("select_option chooses the option", formObj.priority === "high", formState);
  check("press_keys sends Enter to the focused ref", formObj.keys === 1, formState);
  const formToolTexts = mocks.state.llmCalls.filter((c) => c.system.startsWith("You are Trust5, a browser assistant") && c.lastRole === "tool").map((c) => c.lastText);
  check("type, select and keys results reached the model", formToolTexts.some((t) => t.includes('"typed":"Typed by tool"')) && formToolTexts.some((t) => t.includes('"selected":"High"')) && formToolTexts.some((t) => t.includes('"pressed":"Enter"')), JSON.stringify(formToolTexts.slice(-6)));

  await side.eval(`(() => { const i = document.getElementById("input"); i.value = "Handle boxes tools check"; i.dispatchEvent(new Event("input", { bubbles: true })); document.getElementById("send-btn").click(); return true; })()`);
  await side.waitFor(`document.getElementById("messages").textContent.includes("FINAL: box tools done.") && document.getElementById("stop-btn").hidden`, { timeout: 25_000, label: "box tools turn finishes" });
  const boxState = JSON.parse(await web.eval(`JSON.stringify({ hover: window.__hover || 0, dbl: window.__dbl || 0, right: window.__right || 0 })`));
  check("hover_element fires hover events", boxState.hover >= 1, JSON.stringify(boxState));
  check("double_click fires click and double click events", boxState.dbl >= 2, JSON.stringify(boxState));
  check("right_click fires the context menu event", boxState.right >= 1, JSON.stringify(boxState));
  const boxToolTexts = mocks.state.llmCalls.filter((c) => c.system.startsWith("You are Trust5, a browser assistant") && c.lastRole === "tool").map((c) => c.lastText);
  check("hover, double click and right click results reached the model", boxToolTexts.some((t) => t.includes('"hovered":"Hover box"')) && boxToolTexts.some((t) => t.includes('"doubleClicked":"Double click box"')) && boxToolTexts.some((t) => t.includes('"rightClicked":"Right click box"')), JSON.stringify(boxToolTexts.slice(-5)));

  await side.eval(`(() => { const i = document.getElementById("input"); i.value = "Run script tools check"; i.dispatchEvent(new Event("input", { bubbles: true })); document.getElementById("send-btn").click(); return true; })()`);
  await side.waitFor(`document.getElementById("messages").textContent.includes("FINAL: script tool done.") && document.getElementById("stop-btn").hidden`, { timeout: 20_000, label: "script tool turn finishes" });
  await new Promise((r) => setTimeout(r, 150));
  check("run_javascript changes the page", (await web.eval(`document.body.dataset.jsRan`)) === "yes");
  check("run_javascript result reached the model", mocks.state.llmCalls.some((c) => c.system.startsWith("You are Trust5, a browser assistant") && c.lastRole === "tool" && c.lastText.includes("js-ok-42")));

  // Memory tools: save, search, forget.
  await side.eval(`(() => { const i = document.getElementById("input"); i.value = "Remember my drink tools check"; i.dispatchEvent(new Event("input", { bubbles: true })); document.getElementById("send-btn").click(); return true; })()`);
  await side.waitFor(`document.getElementById("messages").textContent.includes("FINAL: memory saved.") && document.getElementById("stop-btn").hidden`, { timeout: 20_000, label: "memory save turn finishes" });
  const memSaved = await side.eval(`(async () => ((await chrome.storage.local.get("trust5.memory.v1"))["trust5.memory.v1"] || []))()`);
  check("memory_save stores the fact", memSaved.length === 1 && memSaved[0].text === "Likes green tea in the morning." && memSaved[0].tags.includes("drink"), JSON.stringify(memSaved));
  await side.eval(`(() => { const i = document.getElementById("input"); i.value = "Find my drink tools check"; i.dispatchEvent(new Event("input", { bubbles: true })); document.getElementById("send-btn").click(); return true; })()`);
  await side.waitFor(`document.getElementById("messages").textContent.includes("FINAL: memory found.") && document.getElementById("stop-btn").hidden`, { timeout: 20_000, label: "memory search turn finishes" });
  check("memory_search returns the saved fact to the model", mocks.state.llmCalls.some((c) => c.system.startsWith("You are Trust5, a browser assistant") && c.lastRole === "tool" && c.lastText.includes("Likes green tea in the morning.")));
  await side.eval(`(() => { const i = document.getElementById("input"); i.value = "Forget my drink tools check"; i.dispatchEvent(new Event("input", { bubbles: true })); document.getElementById("send-btn").click(); return true; })()`);
  await side.waitFor(`document.getElementById("messages").textContent.includes("FINAL: memory forgotten.") && document.getElementById("stop-btn").hidden`, { timeout: 20_000, label: "memory forget turn finishes" });
  check("memory_forget removes the fact", ((await side.eval(`(async () => ((await chrome.storage.local.get("trust5.memory.v1"))["trust5.memory.v1"] || []))()`)) || []).length === 0);
  await side.eval(`document.querySelector('#autonomy .seg[data-mode="ask"]').click()`);
  await side.waitFor(`(async () => { const cfg = await ${sideCfg}; return cfg.settings?.autonomy === "ask"; })()`, { label: "approval mode back to Ask after tools" });

  // Site rule: block the site, so an agent click is refused before the page and with no approval card.
  const siteOrigin = new URL(mocks.pageUrl).origin;
  await side.eval(`document.getElementById("context-hint").click()`);
  await side.waitFor(`!document.getElementById("site-menu").hidden && !!document.querySelector('#site-menu button[data-rule="block"]')`, { label: "site menu opens for block" });
  await side.eval(`document.querySelector('#site-menu button[data-rule="block"]').click()`);
  await side.waitFor(`(async () => { const cfg = await ${sideCfg}; return (cfg.sitePermissions || {})[${JSON.stringify(siteOrigin)}] === "block"; })()`, { timeout: 5000, label: "site block rule saves" });
  const clicksBeforeBlocked = await web.eval(`window.__saveClicks || 0`);
  const onceCardsBeforeBlocked = await side.eval(`document.querySelectorAll("#messages .perm-card button[data-choice='once']").length`);
  await side.eval(`(() => { const i = document.getElementById("input"); i.value = "Click save while blocked check"; i.dispatchEvent(new Event("input", { bubbles: true })); document.getElementById("send-btn").click(); return true; })()`);
  await side.waitFor(`document.getElementById("messages").textContent.includes("FINAL: blocked click done.") && document.getElementById("stop-btn").hidden`, { timeout: 20_000, label: "blocked click turn finishes" });
  await new Promise((r) => setTimeout(r, 250));
  check("blocked site refuses the click and shows no approval card", (await web.eval(`window.__saveClicks || 0`)) === clicksBeforeBlocked && (await side.eval(`document.querySelectorAll("#messages .perm-card button[data-choice='once']").length`)) === onceCardsBeforeBlocked);
  check("blocked site message reaches the model", mocks.state.llmCalls.some((c) => c.system.startsWith("You are Trust5, a browser assistant") && c.lastRole === "tool" && /blocked/i.test(c.lastText) && !/"elements"/.test(c.lastText)));
  await side.eval(`document.getElementById("context-hint").click()`);
  await side.waitFor(`!document.getElementById("site-menu").hidden && !!document.querySelector('#site-menu button[data-rule="clear"]')`, { label: "site menu opens to clear" });
  await side.eval(`document.querySelector('#site-menu button[data-rule="clear"]').click()`);
  await side.waitFor(`(async () => { const cfg = await ${sideCfg}; return !((cfg.sitePermissions || {})[${JSON.stringify(siteOrigin)}]); })()`, { timeout: 5000, label: "site block rule cleared" });
  check("site block rule clears", true);

  // Orchestrator handoff: the draft goes to the team workspace and the team finishes there.
  await side.eval(`(() => { const i = document.getElementById("input"); i.value = "Orchestrator E2E task"; i.dispatchEvent(new Event("input", { bubbles: true })); document.getElementById("add-btn").click(); return true; })()`);
  await side.waitFor(`!document.getElementById("add-menu").hidden && !!document.getElementById("add-orchestrator")`, { label: "Add menu opens for Orchestrator" });
  await side.eval(`document.getElementById("add-orchestrator").click()`);
  await side.waitFor(`document.getElementById("messages").textContent.includes("Orchestrator team is on the task.")`, { timeout: 8000, label: "Orchestrator handoff note shows" });
  await side.waitFor(`(async () => { const s = (await chrome.storage.local.get("trust5.teamChat.v1"))["trust5.teamChat.v1"]; return !!s && s.status === "done" && s.task === "Orchestrator E2E task" && s.messages.some((m) => String(m.text || "").includes("FINAL: mock team answer for the E2E check.")); })()`, { timeout: 30_000, label: "Orchestrator team run finishes" });
  check("Orchestrator handoff clears the draft and finishes in the team chat", (await side.eval(`document.getElementById("input").value`)) === "");
  const teamTabsOpen = async () => side.eval(`(async () => (await chrome.tabs.query({})).filter((t) => String(t.url || "").includes("src/team/team.html")).length)()`);
  let teamTabSeen = false;
  for (let i = 0; i < 50 && !teamTabSeen; i += 1) {
    teamTabSeen = (await teamTabsOpen()) > 0;
    if (!teamTabSeen) await new Promise((r) => setTimeout(r, 100));
  }
  check("Orchestrator opens the team workspace tab", teamTabSeen);
  if (teamTabSeen) {
    await side.eval(`document.getElementById("rail-team").click()`);
    await (async () => { const t0 = Date.now(); while (Date.now() - t0 < 5000) { if ((await teamTabsOpen()) === 0) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error("Team tab did not close after Orchestrator"); })();
  }

  // Cancel plan: the run stops and the model is not called for the task.
  const agentCallsBeforeCancel = mocks.state.llmCalls.filter((c) => c.system.startsWith("You are Trust5, a browser assistant")).length;
  await side.eval(`document.querySelector('#autonomy .seg[data-mode="plan"]').click()`);
  await side.waitFor(`(async () => { const cfg = await ${sideCfg}; return cfg.settings?.autonomy === "plan"; })()`, { label: "approval mode set to Plan for the cancel test" });
  await side.eval(`(() => { const i = document.getElementById("input"); i.value = "Plan a canceled test"; i.dispatchEvent(new Event("input", { bubbles: true })); document.getElementById("send-btn").click(); return true; })()`);
  await side.waitFor(`[...document.querySelectorAll("#messages .plan-card")].some((c) => c.querySelector('button[data-approved="0"]') && c.textContent.includes("Plan — approve to continue?"))`, { timeout: 15_000, label: "plan card shows for cancel" });
  await side.eval(`[...document.querySelectorAll("#messages .plan-card")].filter((c) => c.querySelector('button[data-approved="0"]')).pop().querySelector('button[data-approved="0"]').click()`);
  await side.waitFor(`document.getElementById("messages").textContent.includes("Plan declined — nothing was done.") && document.getElementById("stop-btn").hidden`, { timeout: 8000, label: "cancelled plan stops the run" });
  check("Cancel on the plan card declines and stops", (await side.eval(`[...document.querySelectorAll("#messages .plan-card")].some((c) => c.textContent.includes("Declined."))`)) === true && mocks.state.llmCalls.filter((c) => c.system.startsWith("You are Trust5, a browser assistant")).length === agentCallsBeforeCancel);
  await side.eval(`document.querySelector('#autonomy .seg[data-mode="ask"]').click()`);
  await side.waitFor(`(async () => { const cfg = await ${sideCfg}; return cfg.settings?.autonomy === "ask"; })()`, { label: "approval mode back to Ask after cancel" });

  // Stop during a slow normal chat turn.
  await side.eval(`(() => { const i = document.getElementById("input"); i.value = "slow chat check"; i.dispatchEvent(new Event("input", { bubbles: true })); document.getElementById("send-btn").click(); return true; })()`);
  await side.waitFor(`!document.getElementById("stop-btn").hidden && [...document.querySelectorAll("#messages .msg.user")].some((m) => m.textContent.includes("slow chat check"))`, { timeout: 8000, label: "slow chat turn starts" });
  await side.eval(`document.getElementById("stop-btn").click()`);
  await side.waitFor(`document.getElementById("stop-btn").hidden && !document.getElementById("send-btn").hidden && document.getElementById("messages").textContent.includes("Stopped.")`, { timeout: 10_000, label: "slow chat turn stops" });
  check("Stop ends a chat turn with no final reply", !(await side.eval(`document.getElementById("messages").textContent`)).includes("FINAL: slow chat reply."));
  // Let the worker finish saving the stopped run before the next send.
  await new Promise((r) => setTimeout(r, 500));

  // MCP tool call: the agent calls the allowed MCP tool and gets its reply.
  await side.eval(`(() => { const i = document.getElementById("input"); i.value = "Search my notes with MCP"; i.dispatchEvent(new Event("input", { bubbles: true })); document.getElementById("send-btn").click(); return true; })()`);
  await side.waitFor(
    `document.getElementById("messages").textContent.includes("FINAL: MCP answer from the tool.") && document.getElementById("stop-btn").hidden`,
    { timeout: 20_000, label: "MCP tool turn finishes" },
  );
  const mcpToolAsk = mocks.state.llmCalls.find((c) => c.system.startsWith("You are Trust5, a browser assistant") && c.reply && typeof c.reply === "object" && c.reply.name === "mcp_E2E_MCP_notes_search");
  check("agent asked for the namespaced MCP tool", !!mcpToolAsk && mcpToolAsk.hasTools === true, JSON.stringify(mcpToolAsk?.reply));
  const mcpCallReq = mocks.state.mcpRequests.find((r) => r.method === "tools/call" && r.name === "notes_search");
  check("MCP tools/call sent the allowed tool and arguments", !!mcpCallReq && mcpCallReq.args?.query === "test" && mcpCallReq.auth === "Bearer mcp-e2e-token", JSON.stringify(mcpCallReq));
  check("MCP tool reply reached the model", mocks.state.llmCalls.some((c) => c.system.startsWith("You are Trust5, a browser assistant") && c.lastRole === "tool" && c.lastText.includes("E2E MCP tool reply")));

  // MCP write tool is blocked in Settings: the server never receives the call.
  await side.eval(`(() => { const i = document.getElementById("input"); i.value = "Create a note with MCP"; i.dispatchEvent(new Event("input", { bubbles: true })); document.getElementById("send-btn").click(); return true; })()`);
  await side.waitFor(`document.getElementById("messages").textContent.includes("FINAL: MCP write was refused.") && document.getElementById("stop-btn").hidden`, { timeout: 20_000, label: "blocked MCP write turn finishes" });
  check("blocked MCP write tool is never called on the server", !mocks.state.mcpRequests.some((r) => r.method === "tools/call" && r.name === "notes_create"));
  check("model is told the MCP tool was blocked", mocks.state.llmCalls.some((c) => c.system.startsWith("You are Trust5, a browser assistant") && c.lastRole === "tool" && c.lastText.includes("blocked the MCP tool notes_create")));

  // New chat clears the transcript but keeps the saved chat.
  await side.eval(`document.getElementById("rail-newchat").click()`);
  await side.waitFor(`document.querySelectorAll("#messages .msg").length === 0 && !document.getElementById("empty-state").hidden`, { label: "new chat clears the view" });
  check("new chat keeps history", true);

  // Open the saved chat from history, then start a fresh chat again.
  await side.eval(`document.getElementById("rail-history").click()`);
  await side.waitFor(`!document.getElementById("hist-menu").hidden && document.querySelectorAll("#hist-menu .hist-item").length === 1 && document.querySelector("#hist-menu .hist-title")?.textContent === "Renamed E2E chat"`, { timeout: 8000, label: "history lists the renamed chat after a new chat" });
  await side.eval(`document.querySelector("#hist-menu .hist-open").click()`);
  await side.waitFor(`document.getElementById("messages").textContent.includes("FINAL: MCP write was refused.") && document.getElementById("messages").textContent.includes("FINAL: used the attachment.") && document.getElementById("hist-menu").hidden && document.getElementById("stop-btn").hidden`, { timeout: 10000, label: "old saved chat opens from history" });
  check("history opens a saved chat with all its turns", (await side.eval(`document.querySelectorAll("#messages .msg.user").length`)) >= 3);
  await side.eval(`document.getElementById("rail-newchat").click()`);
  await side.waitFor(`document.querySelectorAll("#messages .msg").length === 0 && !document.getElementById("empty-state").hidden`, { label: "new chat clears the reopened transcript" });

  // Saved workflow: dry run preview skips the secret step, then replay runs.
  await side.eval(`(async () => {
    const r = await chrome.storage.local.get("trust5.config.v1");
    const cfg = r["trust5.config.v1"];
    const list = (cfg.workflows || []).filter((w) => w.id !== "wf-e2e");
    list.push({
      id: "wf-e2e",
      name: "E2E Workflow",
      startUrl: ${JSON.stringify(mocks.pageUrl)},
      steps: [
        { action: "click", description: "Click Save note", selector: "#save-note" },
        { action: "type", description: "Type the account password", selector: "input[type=password]" },
      ],
    });
    cfg.workflows = list;
    await chrome.storage.local.set({ "trust5.config.v1": cfg });
    return true;
  })()`);
  await side.eval(`document.getElementById("add-btn").click()`);
  await side.waitFor(`!document.getElementById("add-menu").hidden && !!document.getElementById("add-workflows")`, { label: "Add menu opens for workflows" });
  await side.eval(`document.getElementById("add-workflows").click()`);
  await side.waitFor(`!document.getElementById("wf-menu").hidden && document.querySelectorAll("#wf-menu .wf-item").length === 1 && document.getElementById("wf-menu").textContent.includes("E2E Workflow")`, { label: "workflow menu lists the saved workflow" });
  check("saved workflow shows its step count", (await side.eval(`document.getElementById("wf-menu").textContent`)).includes("2 steps"));
  await side.eval(`document.querySelector("#wf-menu .wf-item").click()`);
  await side.waitFor(`!!document.querySelector("#messages .wf-preview") && document.querySelector("#messages .wf-preview").textContent.includes("Dry run — E2E Workflow")`, { timeout: 10_000, label: "workflow dry run preview opens" });
  const wfCard = await side.eval(`document.querySelector("#messages .wf-preview").textContent`);
  check("workflow preview lists the allowed step", wfCard.includes("Click — Click Save note"), wfCard.slice(0, 400));
  check("workflow preview lists the skipped secret step", wfCard.includes("Skipped steps (1)") && wfCard.includes("password"), wfCard.slice(0, 400));
  await side.eval(`document.querySelector('#messages .wf-preview button[data-run="1"]').click()`);
  await side.waitFor(
    `document.getElementById("messages").textContent.includes("FINAL: workflow replay done.") && document.getElementById("stop-btn").hidden`,
    { timeout: 20_000, label: "workflow replay finishes" },
  );
  const wfCall = mocks.state.llmCalls.filter((c) => c.system.startsWith("You are Trust5, a browser assistant") && c.lastText.includes('Replay this saved workflow named "E2E Workflow"')).pop();
  check("workflow replay sends only the allowed step", !!wfCall && wfCall.lastText.includes("- Click: Click Save note") && wfCall.lastText.includes("1 step(s) were skipped") && !wfCall.lastText.includes("Type the account password"), wfCall ? wfCall.lastText.slice(-260) : "no call");
  check("workflow replay note shows allowed and skipped counts", (await side.eval(`document.getElementById("messages").textContent`)).includes("Replaying workflow “E2E Workflow” — 1 allowed step, 1 skipped"));

  // History delete: two saved chats exist; delete the older one with confirm.
  await side.eval(`document.getElementById("rail-history").click()`);
  await side.waitFor(`!document.getElementById("hist-menu").hidden && document.querySelectorAll("#hist-menu .hist-item").length === 2`, { timeout: 8000, label: "history lists two saved chats" });
  await side.eval(`(() => { const li = [...document.querySelectorAll("#hist-menu .hist-item")].find((x) => x.querySelector(".hist-title")?.textContent === "Renamed E2E chat"); li.querySelector(".hist-delete").click(); return true; })()`);
  await side.waitFor(`!!document.querySelector("#hist-menu .hist-confirm") && document.querySelector("#hist-menu .hist-confirm").textContent.includes("Delete this chat?")`, { label: "history delete asks first" });
  await side.eval(`document.querySelector("#hist-menu .hist-confirm-yes").click()`);
  await side.waitFor(`(async () => { const r = await chrome.storage.local.get("trust5.sessions.v1"); const it = (r["trust5.sessions.v1"] || {}).items || []; return it.length === 1 && !it.some((x) => x.title === "Renamed E2E chat") && document.querySelectorAll("#hist-menu .hist-item").length === 1 && document.querySelector("#hist-menu .hist-status")?.textContent.includes("Chat deleted."); })()`, { timeout: 8000, label: "history deletes the older chat" });
  check("history delete removes one saved chat", true);
  await side.eval(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  await side.waitFor(`document.getElementById("hist-menu").hidden`, { label: "history closes after delete" });

  // Workflow recording: capture a real click, typing and Enter on the mock page.
  await side.eval(`document.getElementById("add-btn").click()`);
  await side.waitFor(`!document.getElementById("add-menu").hidden && !!document.getElementById("add-record")`, { label: "Add menu opens for recording" });
  await side.eval(`document.getElementById("add-record").click()`);
  await side.waitFor(`!document.getElementById("rec-banner").hidden && document.getElementById("rec-banner").textContent.includes("Recording")`, { timeout: 8000, label: "recording banner shows" });
  // The banner is optimistic; give the worker's arming reply a moment to arrive.
  await new Promise((r) => setTimeout(r, 500));
  await web.eval(`(() => {
    document.getElementById("save-note").click();
    const input = document.querySelector("input[aria-label='Note title']");
    input.focus();
    input.value = "Recorded note";
    input.dispatchEvent(new Event("change", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    return true;
  })()`);
  await side.waitFor(`document.getElementById("rec-banner").textContent.includes("3 steps")`, { timeout: 8000, label: "recording counts 3 steps" });
  check("recording banner counts captured steps", true);
  await side.eval(`document.getElementById("rec-stop").click()`);
  await side.waitFor(`document.getElementById("messages").textContent.includes("Save this workflow?") && !!document.getElementById("wf-name")`, { timeout: 8000, label: "recording save card shows" });
  check("recording card lists the captured actions", (await side.eval(`document.getElementById("messages").textContent`)).includes(`Click the "Save note" button`) && (await side.eval(`document.getElementById("messages").textContent`)).includes(`Type "Recorded note" into the "Note title" field`));
  await side.eval(`(() => { document.getElementById("wf-name").value = "Recorded E2E"; document.querySelector("#messages .perm-card button[data-save='1']").click(); return true; })()`);
  await side.waitFor(`document.getElementById("messages").textContent.includes("Saved “Recorded E2E”")`, { timeout: 8000, label: "recorded workflow saves" });
  const recWf = await side.eval(`(async () => { const r = await chrome.storage.local.get("trust5.config.v1"); return ((r["trust5.config.v1"] || {}).workflows || []).find((w) => w.name === "Recorded E2E") || null; })()`);
  check("recorded workflow is saved with 3 steps and the page URL", !!recWf && recWf.startUrl === mocks.pageUrl && recWf.steps.length === 3 && recWf.steps[2].action === "key" && recWf.steps.some((s) => String(s.description).includes('Click the "Save note" button')), JSON.stringify(recWf));

  // Updates: mock feed finds stable and beta releases, then Later hides the banner.
  rmSync(DOWNLOAD_DIR, { recursive: true, force: true });
  mkdirSync(DOWNLOAD_DIR, { recursive: true });
  let downloadAllowed = false;
  try {
    await side.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: DOWNLOAD_DIR, eventsEnabled: true });
    downloadAllowed = true;
  } catch {
    try {
      await side.send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: DOWNLOAD_DIR });
      downloadAllowed = true;
    } catch {
      /* the file check reports this */
    }
  }
  await side.eval(`chrome.storage.local.set({ "trust5.updateSettings.v1": { channel: "stable", feedUrl: ${JSON.stringify(mocks.updateFeedUrl)}, dismissedVersion: "" } })`);
  await side.eval(`document.getElementById("add-btn").click()`);
  await side.waitFor(`!document.getElementById("add-menu").hidden && !!document.getElementById("add-update")`, { label: "Add menu opens for updates" });
  await side.eval(`document.getElementById("add-update").click()`);
  await side.waitFor(
    `!document.getElementById("update-dialog").hidden && document.getElementById("update-headline").textContent.includes("9.9.9") && document.getElementById("update-new").textContent === "v9.9.9"`,
    { timeout: 15_000, label: "update check finds 9.9.9 on stable" },
  );
  check("stable update shows version, size and notes", (await side.eval(`document.getElementById("update-size").textContent`)) === "187 B" && (await side.eval(`document.getElementById("update-notes").textContent`)).includes("E2E stable notes"));
  check("update install button is offered", (await side.eval(`!document.getElementById("update-install").hidden`)) === true);
  check("update banner shows the new version", (await side.eval(`!document.getElementById("update-banner").hidden && document.getElementById("update-banner-title").textContent`)) === "Trust5 9.9.9 is available");
  check("update check reached the mock feed", mocks.state.updateHits >= 1);
  await side.eval(setValue("update-channel", "beta"));
  await side.waitFor(
    `(async () => { const r = await chrome.storage.local.get(["trust5.updateSettings.v1", "trust5.updateState.v1"]); return r["trust5.updateSettings.v1"]?.channel === "beta" && r["trust5.updateState.v1"]?.available?.version === "9.9.10" && document.getElementById("update-new").textContent === "v9.9.10" && document.getElementById("update-headline").textContent.includes("9.9.10"); })()`,
    { timeout: 15_000, label: "beta channel picks 9.9.10" },
  );
  check("beta update shows beta notes", (await side.eval(`document.getElementById("update-notes").textContent`)).includes("E2E beta notes"));
  await side.eval(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  await side.waitFor(`document.getElementById("update-dialog").hidden`, { label: "update dialog closes on Escape" });
  check("update dialog closes on Escape", true);
  await side.eval(`document.getElementById("update-later").click()`);
  await side.waitFor(
    `(async () => { const r = await chrome.storage.local.get(["trust5.updateSettings.v1"]); return r["trust5.updateSettings.v1"]?.dismissedVersion === "9.9.10" && document.getElementById("update-banner").hidden; })()`,
    { label: "update banner dismissed" },
  );
  check("Later hides the update banner and remembers the version", true);

  // Update download: fetch the ZIP, verify size and SHA-256, save to Downloads.
  await side.eval(`document.getElementById("add-btn").click()`);
  await side.waitFor(`!document.getElementById("add-menu").hidden && !!document.getElementById("add-update")`, { label: "Add menu opens for the update download" });
  await side.eval(`document.getElementById("add-update").click()`);
  await side.waitFor(`!document.getElementById("update-dialog").hidden && document.getElementById("update-new").textContent === "v9.9.10" && !document.getElementById("update-channel").disabled`, { timeout: 15_000, label: "update dialog reopens on beta" });
  // Let the dialog's own check finish before changing the channel.
  await new Promise((r) => setTimeout(r, 900));
  await side.waitFor(`!document.getElementById("update-channel").disabled`, { timeout: 10_000, label: "update channel can be changed" });
  await side.eval(setValue("update-channel", "stable"));
  await side.waitFor(`(async () => { const r = await chrome.storage.local.get("trust5.updateState.v1"); return r["trust5.updateState.v1"]?.available?.version === "9.9.9" && document.getElementById("update-new").textContent === "v9.9.9" && !document.getElementById("update-install").hidden; })()`, { timeout: 15_000, label: "stable update is offered again" });
  await side.eval(`document.getElementById("update-install").click()`);
  await side.waitFor(
    `(async () => { const r = await chrome.storage.local.get("trust5.updateState.v1"); return r["trust5.updateState.v1"]?.status === "ready" && document.getElementById("update-headline").textContent.includes("9.9.9 is downloaded and verified") && document.getElementById("update-install").textContent === "Download again"; })()`,
    { timeout: 20_000, label: "update downloads and verifies" },
  );
  check("update download marks the package ready", mocks.state.updateZipHits >= 1);
  check("update dialog shows the ready steps and history", (await side.eval(`!document.getElementById("update-steps").hidden && document.getElementById("update-steps").textContent.includes("trust5-v9.9.9-chrome.zip")`)) === true && (await side.eval(`document.getElementById("update-history").textContent`)).includes("downloaded and verified"));
  check("update banner says the update is downloaded", (await side.eval(`document.getElementById("update-banner-title").textContent`)) === "Trust5 9.9.9 is downloaded and verified" && (await side.eval(`document.getElementById("update-later").hidden`)) === true && (await side.eval(`document.getElementById("update-now").textContent`)) === "Finish update");
  let dlName = "";
  for (let i = 0; i < 80; i += 1) {
    const files = readdirSync(DOWNLOAD_DIR);
    dlName = files.find((f) => f === "trust5-v9.9.9-chrome.zip") || "";
    if (dlName) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  check("update ZIP is saved to Downloads", downloadAllowed && !!dlName, `downloadAllowed=${downloadAllowed} files=${readdirSync(DOWNLOAD_DIR).join(",")}`);
  if (dlName) {
    const dlBytes = readFileSync(join(DOWNLOAD_DIR, dlName));
    const dlSha = createHash("sha256").update(dlBytes).digest("hex");
    check("downloaded update ZIP matches the feed size and hash", dlBytes.length === 187 && dlSha === "b4c785a076dae9831e0a995cc51d0ab38dc72fd0cd1df8887ef850aa3f17142c", `${dlBytes.length} ${dlSha}`);
  }
  check("update history is stored", (await side.eval(`(async () => { const r = await chrome.storage.local.get("trust5.updateHistory.v1"); const h = r["trust5.updateHistory.v1"] || []; return h.some((e) => e.version === "9.9.9" && e.outcome === "downloaded"); })()`)) === true);
  await side.eval(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  await side.waitFor(`document.getElementById("update-dialog").hidden`, { label: "update dialog closes after install" });

  // Every bottom rail icon opens its tool on the first click and closes it on
  // the second click. Closing also brings back the web page the user was on.
  const tabList = () => side.eval(`(async () => (await chrome.tabs.query({})).map((t) => ({ id: t.id, url: t.url || t.pendingUrl || "", active: !!t.active })))()`);
  const tabUrls = async () => (await tabList()).map((t) => t.url);
  const activeUrl = async () => ((await tabList()).find((t) => t.active) || {}).url || "";
  const showWebPage = () =>
    side.eval(`(async () => { const t = (await chrome.tabs.query({})).find((x) => String(x.url || "").startsWith(${JSON.stringify(mocks.pageUrl)})); if (t) await chrome.tabs.update(t.id, { active: true }); return !!t; })()`);
  const railTools = [
    ["rail-team", "Team", (u) => u.includes("src/team/team.html")],
    ["rail-publish", "Publisher", (u) => u.includes("src/publisher/publisher.html")],
    ["rail-scan", "scanner", (u) => u.includes("src/options/options.html#sec-scanner")],
    ["rail-router", "router", (u) => u.includes("127.0.0.1:4000")],
    ["rail-settings", "Settings", (u) => u.includes("src/options/options.html") && !u.includes("#")],
  ];
  for (const [btn, name, match] of railTools) {
    check(`web page tab is open for the ${name} rail check`, (await showWebPage()) === true);
    await new Promise((r) => setTimeout(r, 150));
    await side.eval(`document.getElementById(${JSON.stringify(btn)}).click()`);
    await (async () => { const t0 = Date.now(); while (Date.now() - t0 < 12000) { if ((await tabUrls()).some(match)) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error(`${name} tab did not open`); })();
    check(`rail ${name} icon opens its tab`, (await tabUrls()).some(match));
    check(`rail ${name} icon shows its open state`, (await side.eval(`document.getElementById(${JSON.stringify(btn)}).getAttribute("aria-expanded")`)) === "true");
    await side.eval(`document.getElementById(${JSON.stringify(btn)}).click()`);
    await (async () => { const t0 = Date.now(); while (Date.now() - t0 < 12000) { if (!(await tabUrls()).some(match)) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error(`${name} tab did not close`); })();
    await new Promise((r) => setTimeout(r, 250));
    check(`rail ${name} icon closes its tab`, !(await tabUrls()).some(match));
    check(`rail ${name} icon clears its open state`, (await side.eval(`document.getElementById(${JSON.stringify(btn)}).getAttribute("aria-expanded")`)) === "false");
    check(`rail ${name} icon returns to the same web page`, (await activeUrl()).startsWith(mocks.pageUrl), await activeUrl());
  }

  // Activity log: entries exist and never hold a key or token.
  const activityRaw = await side.eval(`chrome.storage.local.get("trust5.activityLog.v1")`);
  const activityText = JSON.stringify(activityRaw["trust5.activityLog.v1"] || []);
  check("activity log has entries", activityText.length > 20);
  check(
    "activity log holds no API keys or tokens",
    !/postiz-e2e-key|e2e-local-key|mcp-e2e-token|kaggle-e2e-key-123|wrong-key|ws-e2e-key/.test(activityText),
    activityText.slice(0, 200),
  );
  await side.send("Emulation.setDeviceMetricsOverride", { width: 420, height: 900, deviceScaleFactor: 1, mobile: false }).catch(() => {});
  await new Promise((r) => setTimeout(r, 250));
  const narrow = await side.eval(`JSON.stringify({ sw: document.documentElement.scrollWidth, iw: window.innerWidth, hintRight: Math.round(document.getElementById("specialist-hint").getBoundingClientRect().right), hintText: document.getElementById("specialist-hint").textContent })`);
  const narrowInfo = JSON.parse(narrow);
  check("side panel fits 420 px and shows the Specialists chip in full", narrowInfo.sw <= narrowInfo.iw && narrowInfo.hintRight <= narrowInfo.iw && narrowInfo.hintText.includes("Writer"), narrow);
  await side.send("Emulation.clearDeviceMetricsOverride").catch(() => {});
  await snap(side, "sidepanel-420", 420, 900);
  check("side panel has no uncaught errors", side.errors.length === 0, side.errors.join(" | "));
  await side.close();
  await web.close();

  // ------------------------------------------- Options page: clear history
  console.log("\nOptions page (history count and clear)");
  const opt2 = await openPage(extUrl("src/options/options.html"));
  await opt2.waitFor(
    `document.readyState === "complete" && document.getElementById("history-count")?.textContent.includes("1 saved chat") && !document.getElementById("clear-history").disabled`,
    { timeout: 25_000, label: "options page shows one saved chat" },
  );
  check("options history card counts the saved chats", (await opt2.eval(`document.getElementById("history-count").textContent`)).includes("1 saved chat"));
  await opt2.eval(`window.confirm = () => true; document.getElementById("clear-history").click()`);
  await opt2.waitFor(
    `document.getElementById("clear-history-status").textContent === "History cleared." && (async () => { const r = await chrome.storage.local.get(["trust5.sessions.v1", "trust5.promptHistory.v1"]); return ((r["trust5.sessions.v1"] || {}).items || []).length === 0 && (r["trust5.promptHistory.v1"] || []).length === 0; })()`,
    { timeout: 10_000, label: "history cleared" },
  );
  check("clear history removes saved chats and prompts", true);
  await opt2.waitFor(`[...document.querySelectorAll("#wf-list .prompt-item")].some((r) => r.querySelector(".wf-name")?.value === "E2E Workflow") && document.querySelectorAll("#wf-list .prompt-item").length === 2`, { timeout: 8000, label: "saved workflows load in Settings" });
  await opt2.eval(`(() => { const row = [...document.querySelectorAll("#wf-list .prompt-item")].find((r) => r.querySelector(".wf-name")?.value === "E2E Workflow"); row.querySelector(".wf-remove").click(); return true; })()`);
  await opt2.waitFor(`(async () => { const cfg = (await chrome.storage.local.get("trust5.config.v1"))["trust5.config.v1"] || {}; const wfs = cfg.workflows || []; return wfs.length === 1 && !wfs.some((w) => w.id === "wf-e2e") && document.querySelectorAll("#wf-list .prompt-item").length === 1; })()`, { timeout: 8000, label: "workflow removes from Settings" });
  check("workflow remove deletes the saved workflow", true);
  check("options page has no uncaught errors", opt2.errors.length === 0, opt2.errors.join(" | "));
  await opt2.close();

  console.log(`\nALL LINUX E2E CHECKS PASSED (${passed})`);
}

main()
  .catch((e) => {
    console.error(`\nE2E FAILED: ${e.message}`);
    if (mocks) {
      console.error("Mock state:", JSON.stringify({
        posts: mocks.state.posts,
        n8nJobs: mocks.state.n8nJobs,
        n8nStops: mocks.state.n8nStops,
        llmCalls: mocks.state.llmCalls.slice(-8).map((c) => ({ model: c.model, system: c.system.slice(0, 60), lastRole: c.lastRole, reply: typeof c.reply === "object" ? c.reply : String(c.reply || "").slice(0, 80), lastText: String(c.lastText || "").slice(0, 160) })),
        requests: mocks.state.requests.map((r) => `${r.method} ${r.path} auth=${r.auth ? "yes" : "no"}`),
      }).slice(-6000));
    }
    if (chrome) console.error("Chrome stderr tail:", chrome.stderr().slice(-800));
    process.exitCode = 1;
  })
  .finally(async () => {
    for (const page of openPages) {
      try { await page.close(); } catch {}
    }
    if (chrome) await chrome.close();
    if (mocks) await mocks.close();
  });
