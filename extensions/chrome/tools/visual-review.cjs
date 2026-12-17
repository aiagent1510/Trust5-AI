const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const { chromium } = require("playwright");

(async () => {
  const extensionDir = path.resolve(process.env.VISUAL_EXTENSION_DIR || path.resolve(__dirname, "../dist"));
  const outputDir = path.resolve(process.env.VISUAL_OUT_DIR || path.join(__dirname, "../../../visual-review"));
  fs.mkdirSync(outputDir, { recursive: true });

  if (!fs.existsSync(path.join(extensionDir, "manifest.json"))) {
    throw new Error("Built extension manifest not found at " + extensionDir);
  }

  // Local Ollama-compatible test server: first request fails, second succeeds.
  let chatCalls = 0;
  const mockOllama = http.createServer((req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }
    if (req.url === "/api/tags" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ models: [{ name: "gemma4:e4b" }] }));
      return;
    }
    if (req.url !== "/api/chat" || req.method !== "POST") {
      res.writeHead(404); res.end("Not found"); return;
    }
    chatCalls += 1;
    if (chatCalls === 1) {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Simulated temporary provider outage" }));
      return;
    }
    res.writeHead(200, { "Content-Type": "application/x-ndjson" });
    res.end(JSON.stringify({ message: { content: "Trust5 response smoke test" }, done: false }) + "\n" + JSON.stringify({ done: true }) + "\n");
  });
  await new Promise((resolve, reject) => {
    mockOllama.once("error", reject);
    mockOllama.listen(11434, "::", resolve);
  });

  const context = await chromium.launchPersistentContext("", {
    headless: false,
    viewport: { width: 420, height: 900 },
    args: [
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--disable-extensions-except=" + extensionDir,
      "--load-extension=" + extensionDir
    ]
  });

  try {
    let worker = context.serviceWorkers()[0];
    if (!worker) worker = await context.waitForEvent("serviceworker", { timeout: 20000 });
    const extensionId = new URL(worker.url()).host;
    if (!extensionId) throw new Error("Could not determine the loaded extension ID");

    const sidebar = await context.newPage();
    await sidebar.setViewportSize({ width: 420, height: 900 });
    await sidebar.goto("chrome-extension://" + extensionId + "/sidebar.html");
    await sidebar.waitForLoadState("domcontentloaded");
    if (process.env.VISUAL_INTERACTIVE === "1") {
      const pageErrors = [];
      sidebar.on("pageerror", (error) => pageErrors.push(error.message));
      await sidebar.waitForTimeout(1200);
  
      // Exercise the actual composer instead of treating a screenshot as a functional test.
      const composer = sidebar.locator("textarea").first();
      await composer.waitFor({ state: "visible", timeout: 10000 });
      await sidebar.getByRole("button", { name: /open attachments and tools/i }).click();
      await sidebar.getByRole("menu", { name: "Add to Trust5" }).waitFor({ state: "visible" });
      const modeSelect = sidebar.locator("#trust5-working-mode");
      await modeSelect.selectOption("plan");
      await sidebar.getByRole("menu", { name: "Add to Trust5" }).waitFor({ state: "hidden" });
      await sidebar.getByRole("button", { name: /open attachments and tools/i }).click();
      await sidebar.getByRole("button", { name: /browser agent mode|assistant mode/i }).click();
      await sidebar.getByRole("button", { name: /open attachments and tools/i }).click();
      await sidebar.getByRole("button", { name: /browser agent mode|assistant mode/i }).click();
      await sidebar.getByRole("button", { name: /open attachments and tools/i }).click();
      await sidebar.locator("#trust5-working-mode").selectOption("chat");
      await sidebar.getByRole("menu", { name: "Add to Trust5" }).waitFor({ state: "hidden" });
      await sidebar.locator(".chat-app").waitFor({ state: "visible" });
      await composer.waitFor({ state: "visible" });
  
      // First request simulates a provider outage; chat must remain responsive.
      await composer.fill("Trust5 UI smoke test");
      await composer.press("Enter");
      await sidebar.getByText("Trust5 UI smoke test", { exact: true }).waitFor({ state: "visible", timeout: 10000 });
      await sidebar.getByText(/Trust5 error:.*503/i).waitFor({ state: "visible", timeout: 25000 });
      await sidebar.locator(".chat-app").waitFor({ state: "visible" });
      await composer.waitFor({ state: "visible" });

      // A second request must recover and render a real streamed assistant reply.
      await composer.fill("Trust5 retry smoke test");
      await composer.press("Enter");
      await sidebar.getByText("Trust5 retry smoke test", { exact: true }).waitFor({ state: "visible", timeout: 10000 });
      await sidebar.getByText("Trust5 response smoke test", { exact: true }).waitFor({ state: "visible", timeout: 15000 });
      if (chatCalls !== 2) throw new Error("Expected exactly two mock Ollama chat requests; received " + chatCalls);
      await sidebar.locator(".chat-app").waitFor({ state: "visible" });
      await composer.waitFor({ state: "visible" });
      if (pageErrors.length) throw new Error("Sidebar JavaScript errors: " + pageErrors.join(" | "));
  
  
    }

    await sidebar.screenshot({ path: path.join(outputDir, "sidebar-420x900.png"), fullPage: true });

    const settings = await context.newPage();
    await settings.setViewportSize({ width: 1440, height: 1000 });
    await settings.goto("chrome-extension://" + extensionId + "/options.html");
    await settings.waitForLoadState("domcontentloaded");
    await settings.waitForTimeout(1800);
    await settings.screenshot({ path: path.join(outputDir, "settings-1440x1000.png"), fullPage: true });

    fs.writeFileSync(path.join(outputDir, "capture-info.txt"), [
      "extensionId=" + extensionId,
      "sidebarUrl=chrome-extension://" + extensionId + "/sidebar.html",
      "settingsUrl=chrome-extension://" + extensionId + "/options.html",
      "sidebarViewport=420x900",
      "settingsViewport=1440x1000"
    ].join("\n"));
    console.log("Captured sidebar and settings for extension " + extensionId);
  } finally {
    await context.close();
    await new Promise((resolve) => mockOllama.close(resolve));
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
