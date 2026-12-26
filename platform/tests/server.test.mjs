import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, sign as cryptoSign } from "node:crypto";
import { startPlatformServer } from "../src/server.mjs";
import { createRegistry } from "../src/registry.mjs";
import { createCredentialStore } from "../src/credentials.mjs";
import { createLlamaRuntime } from "../src/llama.mjs";
import { createUpdateCentre } from "../src/update-centre.mjs";
import { createWizard, WIZARD_STEPS } from "../src/installer.mjs";
import { buildManifest, generateSigningKeyPair, signManifest } from "../src/release-manifest.mjs";
import { buildZip, fakeZipWithServer, writeFakeLlamaServer } from "./helpers/fixtures.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startMockLlama(dir, port) {
  const fake = writeFakeLlamaServer(join(dir, "fake"));
  const { spawn } = await import("node:child_process");
  const child = spawn(process.execPath, [fake.scriptPath, "--port", String(port), "--alias", "trust5-local"], { stdio: "ignore" });
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch { /* wait */ }
    await sleep(80);
  }
  return child;
}

test("desktop server requires auth, blocks foreign origins and serves the UI", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t5srv-"));
  const app = await startPlatformServer({
    dataDir: join(dir, "data"), port: 0, token: "a".repeat(48), version: "0.32.0",
    hardware: () => ({ platform: "linux", osName: "Linux", osVersion: "1", hostname: "t", architecture: "x64", cpu: { model: "Test CPU", cores: 4, logical: 8 }, ramBytes: 16 * 1024 ** 3, gpus: [], gpu: { name: "", vramBytes: 0, vendor: "none" }, cuda: false, amd: false, cpuOnly: true, diskFreeBytes: 100 * 1024 ** 3, diskTotalBytes: 200 * 1024 ** 3 }),
    fetchImpl: async () => ({ ok: false, status: 0 }),
  });
  try {
    assert.equal((await fetch(`${app.url}/api/status`)).status, 401);
    assert.equal((await fetch(`${app.url}/api/status`, { headers: { "x-trust5-token": app.token, origin: "https://evil.example" } })).status, 403);
    const ui = await fetch(`${app.url}/`);
    assert.equal(ui.status, 200);
    const html = await ui.text();
    assert.match(html, /Trust5 Desktop/);
    assert.match(await (await fetch(`${app.url}/app.js`)).text(), /\/api\/status/);
    // Opening the token link sets a cookie and redirects.
    const login = await fetch(`${app.url}/?token=${app.token}`, { redirect: "manual" });
    assert.equal(login.status, 302);
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const status = await fetch(`${app.url}/api/status`, { headers: { cookie } });
    assert.equal(status.status, 200);
    const body = await status.json();
    assert.equal(body.service, "trust5-desktop");
    assert.equal(body.version, "0.32.0");
    assert.equal(body.credentialsScheme, "none");
    // Path traversal is blocked.
    assert.equal((await fetch(`${app.url}/..%2f..%2fpackage.json`)).status, 403);
    assert.equal((await fetch(`${app.url}/?token=wrong`, { redirect: "manual" })).status, 403);
  } finally { await app.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("desktop server: providers, masked credentials, discovery, chat routing and streaming", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t5srv-"));
  const dataDir = join(dir, "data");
  const registry = createRegistry({ filePath: join(dataDir, "registry.json") });
  const credentials = createCredentialStore({ dataDir, platform: "linux" });
  const token = "b".repeat(48);
  const fakeFetch = async (url, opts) => {
    if (String(url).includes("/chat/completions")) {
      const body = JSON.parse(opts.body);
      if (body.stream) {
        const chunks = ["Cloud ", "answer"];
        const enc = new TextEncoder();
        let i = 0;
        return { ok: true, status: 200, body: new ReadableStream({ pull(controller) { if (i < chunks.length) controller.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: chunks[i++] } }] })}\n\n`)); else { controller.enqueue(enc.encode("data: [DONE]\n\n")); controller.close(); } } }) };
      }
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: "Cloud answer" } }] }) };
    }
    if (String(url).includes("/models")) {
      if (opts.headers.authorization === "Bearer sk-test-secret-123456789") return { ok: true, status: 200, json: async () => ({ data: [{ id: "discovered-model" }] }) };
      return { ok: false, status: 401, json: async () => ({}) };
    }
    if (String(url).startsWith("http://127.0.0.1:9/")) {
      return { ok: true, status: 200, json: async () => ({ data: [{ id: "cloud-model" }] }) };
    }
    if (String(url).includes("/health")) return { ok: false, status: 0 };
    return { ok: false, status: 0 };
  };
  const app = await startPlatformServer({
    dataDir, port: 0, token, registry, credentials, fetchImpl: fakeFetch, version: "0.32.0",
    hardware: () => ({ platform: "linux", osName: "Linux", osVersion: "1", hostname: "t", architecture: "x64", cpu: { model: "Test CPU", cores: 4, logical: 8 }, ramBytes: 16 * 1024 ** 3, gpus: [], gpu: { name: "", vramBytes: 0, vendor: "none" }, cuda: false, amd: false, cpuOnly: true, diskFreeBytes: 100 * 1024 ** 3, diskTotalBytes: 200 * 1024 ** 3 }),
  });
  const H = { headers: { "x-trust5-token": token, "content-type": "application/json" } };
  const post = (path, body) => fetch(app.url + path, { method: "POST", headers: H.headers, body: JSON.stringify(body || {}) }).then(async (r) => ({ status: r.status, body: await r.json() }));
  try {
    // Add provider with a key: response and registry never include the key.
    const add = await post("/api/providers", { id: "cloudy", name: "Cloudy", baseUrl: "http://127.0.0.1:9/v1", apiKey: "sk-test-secret-123456789", models: [{ id: "cloud-model", tools: true, vision: true }] });
    assert.equal(add.status, 200);
    assert.equal(add.body.ok, true);
    const raw = JSON.stringify(add.body);
    assert.equal(raw.includes("sk-test-secret-123456789"), false);
    assert.equal(readFileSync(join(dataDir, "credentials.json"), "utf8").includes("sk-test-secret-123456789"), false);
    assert.match(await (await fetch(`${app.url}/api/credentials`, H)).text(), /••••6789/);
    // Empty key rejected? Key only accepted for https or localhost (used here).
    const bad = await post("/api/providers", { id: "x", name: "X", baseUrl: "http://remote.example/v1", apiKey: "sk-test-secret-123456789" });
    assert.equal(bad.status, 400);

    // Test connection discovers models.
    const tested = await post("/api/providers/cloudy/test", {});
    assert.equal(tested.body.result.ok, true);
    assert.equal(registry.getProvider("cloudy").models.some((m) => m.id === "cloud-model"), true);

    // Select and chat (non-streaming and streaming).
    const sel = await post("/api/providers/cloudy/select", { modelId: "cloud-model" });
    assert.equal(sel.body.ok, true);
    const chat = await post("/api/chat", { messages: [{ role: "user", content: "hi" }], stream: false });
    assert.equal(chat.status, 200);
    assert.equal(chat.body.text, "Cloud answer");
    assert.equal(chat.body.providerId, "cloudy");
    const streamRes = await fetch(app.url + "/api/chat", { method: "POST", headers: H.headers, body: JSON.stringify({ messages: [{ role: "user", content: "hi" }], stream: true }) });
    const sse = await streamRes.text();
    assert.match(sse, /"type":"delta","text":"Cloud "/);
    assert.match(sse, /"type":"done".*"text":"Cloud answer"/);

    // Discovery stores only valid keys, masks secrets and deduplicates.
    const discovered = await post("/api/discovery/api/run", { env: { OPENAI_API_KEY: "sk-test-secret-123456789" }, folders: [] });
    assert.equal(discovered.body.ok, true);
    assert.equal(discovered.body.results[0].status, "valid");
    assert.equal(JSON.stringify(discovered.body).includes("sk-test-secret-123456789"), false);
    assert.equal(discovered.body.results[0].saved, false, "already stored key is a duplicate");
    assert.equal(discovered.body.results[0].duplicate, true);
    const invalid = await post("/api/discovery/api/run", { env: { GROQ_API_KEY: "gsk_invalid_key_123456" }, folders: [] });
    assert.equal(invalid.body.results[0].status, "invalid");
    assert.equal(invalid.body.results[0].active, false);
    assert.equal(credentials.has("groq"), false);

    // Network discovery with an injected probe; authorisation then SSH test.
    const netApp = await startPlatformServer({
      dataDir, port: 0, token, registry, credentials, fetchImpl: fakeFetch, version: "0.32.0",
      hardware: () => ({ platform: "linux", osName: "Linux", osVersion: "1", hostname: "t", architecture: "x64", cpu: { model: "Test CPU", cores: 4, logical: 8 }, ramBytes: 16 * 1024 ** 3, gpus: [], gpu: { name: "", vramBytes: 0, vendor: "none" }, cuda: false, amd: false, cpuOnly: true, diskFreeBytes: 100 * 1024 ** 3, diskTotalBytes: 200 * 1024 ** 3 }),
      discoverNetworkImpl: async () => ({ scannedAt: new Date().toISOString(), networks: ["192.168.1.0/24"], hostsScanned: 254, devices: [{ ip: "192.168.1.10", services: [{ port: 22, id: "ssh", label: "SSH" }], device: { type: "Server or NAS", confidence: "likely" }, authorised: false }], note: "test" }),
      sshRunner: async () => ({ code: 0, stdout: "nas\n", stderr: "" }),
    });
    const nH = { headers: { "x-trust5-token": token, "content-type": "application/json" } };
    const scan = await (await fetch(netApp.url + "/api/discovery/network/run", { method: "POST", headers: nH.headers, body: "{}" })).json();
    assert.equal(scan.devices.length, 1);
    const sshBefore = await (await fetch(netApp.url + "/api/discovery/network/ssh-test", { method: "POST", headers: nH.headers, body: JSON.stringify({ ip: "192.168.1.10", user: "u" }) })).json();
    assert.equal(sshBefore.ok, false);
    await fetch(netApp.url + "/api/discovery/network/authorise", { method: "POST", headers: nH.headers, body: JSON.stringify({ ip: "192.168.1.10" }) });
    const sshAfter = await (await fetch(netApp.url + "/api/discovery/network/ssh-test", { method: "POST", headers: nH.headers, body: JSON.stringify({ ip: "192.168.1.10", user: "u" }) })).json();
    assert.equal(sshAfter.ok, true);
    assert.equal(sshAfter.result.ok, true);
    await netApp.close();
  } finally { await app.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("desktop server: runtime start, verify, config and logs; wizard and updates routes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t5srv-"));
  const dataDir = join(dir, "data");
  const fake = writeFakeLlamaServer(join(dir, "fake"));
  const zip = fakeZipWithServer(fake.scriptPath);
  const modelFile = join(dir, "tiny.gguf");
  writeFileSync(modelFile, "GGUF fixture");
  const runtime = createLlamaRuntime({
    installDir: join(dir, "runtime"), modelsDir: join(dir, "models"), dataDir: join(dir, "rtdata"), platform: "linux",
    resolveModel: () => ({ modelPath: modelFile, mmprojPath: "" }), port: 47971,
  });
  await runtime.installRuntime({ version: "b1", name: "llama-b1.zip", url: "https://example.com/llama.zip", sha256: sha(zip), size: zip.length, backend: "cpu" }, { zipBuffer: zip });
  runtime.configure({ modelId: "qwen3.5-4b-q4_k_m", contextSize: 4096, gpuLayers: 0 });
  const registry = createRegistry({ filePath: join(dataDir, "registry.json") });
  const credentials = createCredentialStore({ dataDir, platform: "linux" });
  const token = "c".repeat(48);
  const keys = generateSigningKeyPair();
  const manifest = signManifest(buildManifest({ releases: [{ component: "desktop", version: "0.33.0", channel: "stable", minVersion: "0.0.0", releaseNotes: "Test release notes", url: "https://example.com/desktop.zip", size: 100, sha256: sha(Buffer.from("x")), signature: "sig", publishedAt: "2026-12-21T10:00:00.000Z" }] }), keys.privateKey);
  const updates = createUpdateCentre({
    dataDir, installed: { desktop: "0.32.0", companion: "1.0.2" }, manifestUrl: "https://example.com/manifest.json", publicKey: keys.publicKey,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => manifest }),
    extensionInfo: { installed: true, version: "0.31.1", pendingUpdate: true },
  });
  const handlers = {};
  for (const step of WIZARD_STEPS) handlers[step.id] = async () => ({ ok: true });
  const wizard = createWizard({ statePath: join(dataDir, "setup.json"), handlers });
  const statusPort = 47800;
  // A mock companion health endpoint.
  const healthServer = (await import("node:http")).createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(req.url.includes("v1/health") ? { ok: true, service: "trust5-companion", version: "1.0.2", scanner: { connected: true } } : { ok: true, service: "trust5-service", scanner: true }));
  });
  await new Promise((r) => healthServer.listen(statusPort, "127.0.0.1", r));
  const app = await startPlatformServer({
    dataDir, port: 0, token, registry, credentials, runtime, updates, wizard, version: "0.32.0",
    companionUrl: `http://127.0.0.1:${statusPort}`, helperUrl: `http://127.0.0.1:${statusPort}`,
    hardware: () => ({ platform: "linux", osName: "Linux", osVersion: "1", hostname: "t", architecture: "x64", cpu: { model: "Test CPU", cores: 4, logical: 8 }, ramBytes: 16 * 1024 ** 3, gpus: [], gpu: { name: "", vramBytes: 0, vendor: "none" }, cuda: false, amd: false, cpuOnly: true, diskFreeBytes: 100 * 1024 ** 3, diskTotalBytes: 200 * 1024 ** 3 }),
  });
  const H = { "x-trust5-token": token, "content-type": "application/json" };
  const call = (path, method, body) => fetch(app.url + path, { method: method || "GET", headers: H, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json() }));
  try {
    const status = await call("/api/status");
    assert.equal(status.body.companion.connected, true);
    assert.equal(status.body.helper.connected, true);
    assert.equal(status.body.extension.state === undefined, true);
    const started = await call("/api/runtime/start", "POST", {});
    assert.equal(started.body.ok, true);
    assert.equal(started.body.runtime.healthy, true);
    const verify = await call("/api/runtime/verify", "POST", {});
    assert.equal(verify.body.ok, true);
    assert.deepEqual(verify.body.tests.map((t) => t.id), ["chat", "streaming", "json", "tools"]);
    // Local provider is now routable and chat streams from llama-server.
    const chat = await fetch(app.url + "/api/chat", { method: "POST", headers: H, body: JSON.stringify({ messages: [{ role: "user", content: "hello" }], prefer: "local", stream: true }) });
    const sse = await chat.text();
    assert.match(sse, /"type":"done"/);
    assert.match(sse, /Hello/);
    const logs = await call("/api/runtime/logs");
    assert.equal(logs.body.ok, true);
    const cfg = await call("/api/runtime/config", "PUT", { port: 47972 });
    assert.equal(cfg.body.ok, true);
    assert.equal(cfg.body.restarted, true);
    assert.equal(cfg.body.runtime.port, 47972);
    await call("/api/runtime/stop", "POST", {});

    // Setup wizard: run, cancel idempotence, status persisted.
    const setup = await call("/api/setup/run", "POST", {});
    assert.equal(setup.body.ok, true);
    assert.equal(setup.body.status.status, "done");
    const mode = await call("/api/setup/mode", "POST", { mode: "cloud" });
    assert.equal(mode.body.mode, "cloud");

    // Updates: check shows signed manifest, Chrome is never managed, update-all reports no adapter.
    const checked = await call("/api/updates/check", "POST", {});
    assert.equal(checked.body.ok, true);
    const desktopComp = checked.body.status.components.find((c) => c.component === "desktop");
    assert.equal(desktopComp.hasUpdate, true);
    assert.equal(desktopComp.releaseNotes, "Test release notes");
    const chrome = checked.body.status.chrome;
    assert.equal(chrome.manageable, false);
    assert.match(chrome.message, /Chrome is waiting to update/);
    const all = await call("/api/updates/update-all", "POST", {});
    assert.equal(all.body.ok, false);
    assert.equal(all.body.failed[0].component, "desktop");
    assert.equal(all.body.chrome.manageable, false);
    const store = await call("/api/open-webstore", "POST", {});
    assert.match(store.body.webStoreUrl, /chromewebstore/);

    const diag = await call("/api/diagnostics");
    assert.equal(diag.body.ok, true);
    assert.ok(diag.body.checks.some((c) => c.id === "desktop" && c.ok));
    assert.ok(diag.body.checks.some((c) => c.id === "credentials" && c.ok));
    const settings = await call("/api/settings", "PUT", { mode: "hybrid", autoStart: false });
    assert.equal(settings.body.settings.mode, "hybrid");
    const models = await call("/api/models");
    assert.equal(models.body.models.length, 2);
    assert.equal(models.body.recommendation.mode, "local");
  } finally { await app.close(); await new Promise((r) => healthServer.close(r)); rmSync(dir, { recursive: true, force: true }); }
});
