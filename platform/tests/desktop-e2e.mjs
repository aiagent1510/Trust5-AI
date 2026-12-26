// Real Chromium test of the Trust5 Desktop UI against the real local server,
// a real fake llama-server process and a temp data folder.
// Run: LD_LIBRARY_PATH=/tmp/chrome-libs/usr/lib/x86_64-linux-gnu \
//      FONTCONFIG_FILE=/tmp/chrome-libs/fonts.conf node platform/tests/desktop-e2e.mjs
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { startPlatformServer } from "../src/server.mjs";
import { createRegistry } from "../src/registry.mjs";
import { createCredentialStore } from "../src/credentials.mjs";
import { createLlamaRuntime } from "../src/llama.mjs";
import { createWizard, WIZARD_STEPS } from "../src/installer.mjs";
import { SetupError } from "../src/recovery.mjs";
import { createUpdateCentre } from "../src/update-centre.mjs";
import { buildZip, fakeZipWithServer, writeFakeLlamaServer } from "./helpers/fixtures.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "trust5-desktop-e2e-"));
const dataDir = join(dir, "data");
mkdirSync(dataDir, { recursive: true });
const sha = (b) => createHash("sha256").update(b).digest("hex");
const fake = writeFakeLlamaServer(join(dir, "fake"));
const zip = fakeZipWithServer(fake.scriptPath);
const modelFile = join(dir, "tiny.gguf");
writeFileSync(modelFile, "GGUF fixture");
const PORT = 47965;
const runtime = createLlamaRuntime({ installDir: join(dir, "runtime"), modelsDir: join(dir, "models"), dataDir: join(dir, "rtdata"), platform: "linux", resolveModel: () => ({ modelPath: modelFile, mmprojPath: "" }), port: PORT });
await runtime.installRuntime({ version: "b1", name: "llama-b1.zip", url: "https://example.com/llama.zip", sha256: sha(zip), size: zip.length, backend: "cpu" }, { zipBuffer: zip });
runtime.configure({ modelId: "qwen3.5-4b-q4_k_m", contextSize: 4096, gpuLayers: 0 });
const registry = createRegistry({ filePath: join(dataDir, "registry.json") });
const credentials = createCredentialStore({ dataDir, platform: "linux" });
const handlers = {};
for (const step of WIZARD_STEPS) handlers[step.id] = async () => ({ ok: true });
const okDownload = handlers.download;
let downloadFailuresLeft = 1;
handlers.download = async (ctx) => {
  if (downloadFailuresLeft > 0) {
    downloadFailuresLeft--;
    throw new SetupError("network_dropped", "The download stopped before it finished (120 MB of 2.8 GB).", { hint: "Check your connection and click Retry. The partial file is kept and the download resumes from where it stopped.", details: { keptPartial: true } });
  }
  return okDownload(ctx);
};
const wizard = createWizard({ statePath: join(dataDir, "setup.json"), handlers });
const updates = createUpdateCentre({ dataDir, installed: { desktop: "0.32.0", companion: "1.0.2" }, manifestUrl: "", extensionInfo: { installed: false } });
const app = await startPlatformServer({
  dataDir, port: 0, registry, credentials, runtime, updates, wizard, version: "0.32.0", uiDir: join(root, "desktop"),
  hardware: () => ({ platform: "linux", osName: "Linux", osVersion: "1", hostname: "pc", architecture: "x64", cpu: { model: "Test CPU", cores: 4, logical: 8 }, ramBytes: 16 * 1024 ** 3, gpus: [], gpu: { name: "", vramBytes: 0, vendor: "none" }, cuda: false, amd: false, cpuOnly: true, diskFreeBytes: 100 * 1024 ** 3, diskTotalBytes: 200 * 1024 ** 3 }),
  fetchImpl: async (url, opts) => {
    if (String(url).includes("/v1/health") || String(url).includes("/health")) return { ok: false, status: 0 };
    return fetch(url, opts);
  },
});
const notes = [];
let browser;
try {
  browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const page = await browser.newPage({ viewport: { width: 1320, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(app.entryUrl, { waitUntil: "networkidle" });
  await page.waitForSelector("#status-chips");
  assert.match(await page.textContent("#chip-version"), /Desktop v0\.32\.0/);
  notes.push("signed-in desktop UI loaded");
  assert.match(await page.textContent("#sidebar-foot"), /Test CPU/);
  assert.match(await page.textContent("#chip-local"), /Local AI (ready|stopped)/);

  // Local AI panel: start runtime, run the real verification tests.
  await page.click('#nav button[data-panel="local"]');
  await page.waitForFunction(() => /b1/.test(document.getElementById("local-status").textContent), null, { timeout: 8000 });
  await page.click("#local-start");
  await page.waitForFunction(() => /Healthy/.test(document.getElementById("local-status").textContent), null, { timeout: 20000 });
  await page.click("#local-verify");
  await page.waitForFunction(() => document.querySelectorAll("#local-verify-result .result-row").length === 4, null, { timeout: 20000 });
  const verifyText = await page.textContent("#local-verify-result");
  assert.equal(verifyText.includes("Fail"), false, "all runtime tests pass in the UI");
  notes.push("Local AI start + verify passed in the UI");

  // Chat panel: real streaming answer from the fake llama-server.
  await page.click('#nav button[data-panel="chat"]');
  await page.fill("#chat-input", "hello");
  await page.click("#chat-send");
  await page.waitForFunction(() => document.querySelectorAll("#chat-log .msg.assistant").length === 1 && /Hello from Trust5 local/.test(document.querySelector("#chat-log .msg.assistant").textContent), null, { timeout: 20000 });
  assert.match(await page.textContent("#chat-log .msg.assistant .meta"), /Used trust5-local \/ trust5-local/);
  notes.push("streaming chat reply shown with the selected local model");

  // Setup wizard runs all 15 steps in the UI.
  await page.click('#nav button[data-panel="setup"]');
  await page.waitForFunction(() => document.querySelectorAll("#setup-steps li").length === 15, null, { timeout: 8000 });
  // First run stops at the model download with a clear recovery hint; Retry resumes and finishes.
  await page.click("#setup-run");
  await page.waitForFunction(() => /The partial file is kept/.test(document.getElementById("setup-error").textContent) && document.getElementById("setup-error").dataset.code === "network_dropped", null, { timeout: 15000 });
  assert.match(await page.textContent("#setup-error"), /Retry/);
  assert.equal(await page.locator("#setup-steps li.done").count(), 6);
  await page.click("#setup-run");
  await page.waitForFunction(() => document.getElementById("setup-run").textContent.includes("Setup complete"), null, { timeout: 15000 });
  assert.equal(await page.locator("#setup-steps li.done").count(), 15);
  notes.push("setup wizard showed a recovery hint after a dropped download and completed all 15 steps on retry");

  // Providers panel shows the local provider; credentials stay masked.
  await page.click('#nav button[data-panel="providers"]');
  await page.waitForFunction(() => /Trust5 Local AI/.test(document.getElementById("providers-list").textContent), null, { timeout: 8000 });
  assert.match(await page.textContent("#credentials-list"), /No saved credentials/);
  notes.push("providers panel lists the local provider");

  // Hugging Face form rejects a bad repository with a real error message.
  await page.click('#nav button[data-panel="local"]');
  await page.fill("#hf-repo", "not a repository");
  await page.click('#hf-form button[type="submit"]');
  await page.waitForFunction(() => /owner\/repo|Hugging Face/.test(document.getElementById("hf-note").textContent), null, { timeout: 8000 });
  notes.push("Hugging Face model form shows a real validation error");

  // Optional local AI app detection reports a clear result.
  await page.click('#nav button[data-panel="providers"]');
  await page.click("#integrations-detect");
  await page.waitForFunction(() => /Found:|No optional local AI app/.test(document.getElementById("integrations-note").textContent), null, { timeout: 15000 });
  notes.push("optional local AI app detection ran");

  // Update centre: no manifest configured gives a clear message, Chrome stays with the store.
  await page.click('#nav button[data-panel="updates"]');
  await page.click("#updates-check");
  await page.waitForFunction(() => /No release manifest URL/.test(document.getElementById("updates-summary").textContent), null, { timeout: 8000 });
  assert.match(await page.textContent("#updates-chrome"), /Chrome installs and updates the extension/);
  notes.push("update centre shows manifest error and Chrome Web Store state");

  // Diagnostics panel.
  await page.click('#nav button[data-panel="diagnostics"]');
  await page.click("#diag-run");
  await page.waitForFunction(() => /\d+\/\d+ checks pass/.test(document.getElementById("diag-summary").textContent), null, { timeout: 8000 });
  assert.match(await page.textContent("#diag-list"), /Pass/);
  notes.push("diagnostics panel ran checks");

  // Settings and Logs panels.
  await page.click('#nav button[data-panel="settings"]');
  await page.selectOption("#set-mode", "hybrid");
  await page.click('#settings-form button[type="submit"]');
  await page.waitForFunction(() => !document.getElementById("toast").hidden && /Settings saved/.test(document.getElementById("toast").textContent), null, { timeout: 8000 });
  await page.click('#nav button[data-panel="logs"]');
  await page.waitForFunction(() => document.getElementById("log-view").textContent.length > 0, null, { timeout: 8000 });
  notes.push("settings saved and logs panel loaded");

  // Narrow viewport smoke check.
  await page.setViewportSize({ width: 820, height: 900 });
  assert.equal(await page.isVisible("#nav"), true);
  assert.deepEqual(errors, [], "no page errors");
  console.log(notes.map((n) => "  ok  " + n).join("\n"));
  console.log(`  ok  no page errors (${errors.length})`);
  console.log(`Desktop E2E: ${notes.length + 1} checks passed`);
} finally {
  if (browser) await browser.close().catch(() => {});
  await app.close().catch(() => {});
  await runtime.stop().catch(() => {});
  rmSync(dir, { recursive: true, force: true });
}
