#!/usr/bin/env node
// Trust5 CLI. Runs the platform modules without any npm dependencies.
//
//   node platform/bin/trust5.mjs serve
//   node platform/bin/trust5.mjs setup [--mode local|cloud|hybrid]
//   node platform/bin/trust5.mjs hardware
//   node platform/bin/trust5.mjs models
//   node platform/bin/trust5.mjs doctor
//   node platform/bin/trust5.mjs runtime status|install|start|stop|restart|verify
//   node platform/bin/trust5.mjs chat "Hello"
//   node platform/bin/trust5.mjs discover api
//   node platform/bin/trust5.mjs update check|status
//   node platform/bin/trust5.mjs manifest-sign --key <pem> --in <json> --out <json>

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { detectHardware, describeHardware } from "../src/hardware.mjs";
import { listLocalModels, recommendModel, getModel, modelDownloadBytes } from "../src/models.mjs";
import { loadCustomModels, saveCustomModel, removeCustomModel, resolveHuggingFaceModel, HF_TOKEN_CREDENTIAL_ID } from "../src/huggingface.mjs";
import { detectLocalIntegrations } from "../src/local-integrations.mjs";
import { SetupError, checkMemoryForModel, classifyFailure, offlineError, preflightNetwork } from "../src/recovery.mjs";
import { createLlamaRuntime, fetchLlamaRelease } from "../src/llama.mjs";
import { createRegistry } from "../src/registry.mjs";
import { createCredentialStore } from "../src/credentials.mjs";
import { createSharedVaultClient } from "../src/shared-vault.mjs";
import { collectCandidates, validateCandidate } from "../src/api-discovery.mjs";
import { discoverNetwork } from "../src/network-discovery.mjs";
import { verifyRuntime } from "../src/verify-runtime.mjs";
import { createWizard } from "../src/installer.mjs";
import { createUpdateCentre } from "../src/update-centre.mjs";
import { startPlatformServer } from "../src/server.mjs";
import { signManifest, verifyManifest } from "../src/release-manifest.mjs";
import { startTrust5Stack } from "../../service/startup-wrapper.mjs";
import { resolveDataDir } from "../../service/data-dir.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
const VERSION = (() => { try { return JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version || "0.0.0"; } catch { return "0.0.0"; } })();

function dataRoot() {
  if (process.env.TRUST5_DESKTOP_DATA) return resolve(process.env.TRUST5_DESKTOP_DATA);
  if (process.platform === "win32") return join(process.env.LOCALAPPDATA || homedir(), "Trust5", "desktop");
  return join(homedir(), ".trust5", "desktop");
}

export function buildContext(options = {}) {
  const dataDir = options.dataDir || dataRoot();
  mkdirSync(dataDir, { recursive: true });
  const config = (() => { try { return JSON.parse(readFileSync(join(dataDir, "platform.json"), "utf8")); } catch { return {}; } })();
  const runtimeData = join(dataDir, "runtime-data");
  const customModelsPath = join(dataDir, "custom-models.json");
  const runtime = createLlamaRuntime({
    installDir: options.installDir || config.installDir || join(dataDir, "runtime"),
    modelsDir: options.modelsDir || config.modelsDir || join(dataDir, "models"),
    dataDir: runtimeData,
    port: options.port || 47801,
    publicKey: options.publicKey || "",
  });
  runtime.setCustomModels(loadCustomModels(customModelsPath));
  const registry = createRegistry({ filePath: join(dataDir, "registry.json") });
  const credentials = createCredentialStore({ dataDir });
  const sharedVault = options.sharedVault || createSharedVaultClient({
    helperUrl: options.helperUrl || process.env.TRUST5_HELPER_URL || "http://127.0.0.1:47800",
    dataDir,
    rootDir: ROOT,
    fetchImpl: options.fetchImpl || globalThis.fetch,
  });
  const manifestUrl = options.manifestUrl || process.env.TRUST5_MANIFEST_URL || config.manifestUrl || "";
  const publicKey = options.updatePublicKey || process.env.TRUST5_UPDATE_PUBLIC_KEY || (() => { try { return readFileSync(join(ROOT, "platform", "release-public-key.pem"), "utf8"); } catch { return ""; } })();
  const updates = createUpdateCentre({
    dataDir,
    installed: { desktop: VERSION, companion: companionVersion(), llama: runtimeVersion(runtime) },
    manifestUrl, publicKey, channel: options.channel || "stable",
  });
  return { dataDir, config, runtime, registry, credentials, sharedVault, updates, manifestUrl, publicKey, customModelsPath };
}

function companionVersion() {
  try { return JSON.parse(readFileSync(join(ROOT, "tools", "trust5-companion", "package.json"), "utf8")).version || ""; } catch { return ""; }
}
function runtimeVersion(runtime) {
  try { return JSON.parse(readFileSync(runtime.stateFile, "utf8")).version || ""; } catch { return ""; }
}

export function wizardHandlers(ctx, { onLog = () => {} } = {}) {
  const hfToken = () => {
    try { return ctx.credentials.get(HF_TOKEN_CREDENTIAL_ID) || ""; } catch { return ""; }
  };
  const getHw = () => (typeof ctx.hardware === "function" ? ctx.hardware() : detectHardware());
  const checkOnline = async (url, { model = false } = {}) => {
    try {
      if (process.env.TRUST5_OFFLINE === "1" || ctx.offline === true) return { ok: false, offline: true };
      const net = await (ctx.preflight || preflightNetwork)({ url });
      return net && typeof net === "object" ? net : { ok: true };
    } catch { return { ok: false, offline: true }; }
  };
  const run = async (step, context = {}, signal) => {
    const hw = getHw();
    const mode = ctx._mode || "local";
    if (step === "welcome") return { version: VERSION };
    if (step === "installs") return { items: ["Trust5 Desktop", "Trust5 Companion", "Trust5 CLI (trust5 command)", "llama.cpp runtime (local mode)", "Chrome native messaging host", "Automatic Windows startup and tray icon", "Start Menu and desktop shortcuts"] };
    if (step === "privacy") return { consentRecorded: true, description: "Trust5 reads only approved folders, environment variables, private networks on this PC, and local AI services. Nothing is uploaded by the installer." };
    if (step === "hardware") return { hardware: describeHardware(hw) };
    if (step === "recommendation") {
      const recommendation = recommendModel(hw);
      if (process.env.TRUST5_SKIP_RUNTIME === "1") return { recommendation, skippedRuntime: true };
      const st = await ctx.runtime.status();
      if (!st.installed) {
        // Offline: do not fail the wizard here. Cloud mode can finish, and a
        // local run resumes when the user reconnects and clicks Retry.
        const net = await checkOnline("https://api.github.com");
        if (!net.ok) return { recommendation, runtimeDeferred: true, offline: true, note: "You are offline. Choose Cloud mode to finish setup now, or reconnect and click Retry to install the local AI runtime." };
        try {
          const asset = await fetchLlamaRelease({ cuda: hw.cuda, amd: hw.amd });
          onLog(`Installing llama.cpp ${asset.version} (${asset.backend})…`);
          await ctx.runtime.installRuntime(asset);
        } catch (e) {
          const known = classifyFailure(e, { keptPartial: true, what: "the llama.cpp runtime files", offline: net.offline });
          throw known || e;
        }
      }
      return { recommendation, runtimeVersion: (await ctx.runtime.status()).version, runtimeDeferred: false };
    }
    if (step === "mode") {
      const rec = recommendModel(hw);
      ctx.registry.ensureLocalProvider({ baseUrl: `http://127.0.0.1:${ctx.runtime.port()}/v1`, models: [{ id: "trust5-local", name: "Trust5 Local AI", tools: true, vision: true, streaming: true, json: true, local: true }] });
      if (mode === "local" && rec.local) {
        ctx._modelId = rec.modelId;
        ctx.runtime.configure({ modelId: rec.modelId });
      }
      return { mode, modelId: ctx._modelId || null, recommendation: rec };
    }
    if (step === "download") {
      if (mode !== "local" || !ctx._modelId || process.env.TRUST5_SKIP_RUNTIME === "1") return { skipped: true, reason: "Local model mode was not selected." };
      // Already downloaded: no network needed, so setup works offline.
      const downloaded = typeof ctx.runtime.modelStatus === "function" ? ctx.runtime.modelStatus(ctx._modelId) : null;
      if (downloaded && downloaded.downloaded) return { ok: true, modelId: ctx._modelId, alreadyDownloaded: true, verified: true };
      const token = hfToken();
      try {
        const net = await checkOnline("https://huggingface.co", { model: true });
        if (!net.ok) throw offlineError({ keptPartial: true, model: true });
        onLog("Downloading the model with checksum verification. You can pause and resume later.");
        const result = await ctx.runtime.downloadModel({ modelId: ctx._modelId, vision: false, token, signal, onProgress: (ev) => { if (ev.phase === "downloading" && ev.totalBytes) onLog(`Downloaded ${(ev.receivedBytes / 1048576).toFixed(0)} of ${(ev.totalBytes / 1048576).toFixed(0)} MB`); } });
        if (result && result.ok === false) {
          if (result.paused) { const pe = new Error("Setup paused."); pe.code = "cancelled"; throw pe; }
          throw new SetupError("download_failed", result.error || "The model download did not finish.", { hint: "Click Retry. Trust5 keeps any partial file and resumes from where it stopped.", details: { keptPartial: true } });
        }
        return { ok: true, modelId: result.modelId, bytes: result.bytes, verified: true };
      } catch (e) {
        const known = classifyFailure(e, { keptPartial: true, what: "the model file", offline: true });
        throw known || e;
      }
    }
    if (step === "providers") {
      const found = collectCandidates({ env: process.env, approvedFolders: [], homeDir: "" });
      const results = [];
      for (const c of found) {
        let check;
        try { check = await validateCandidate(c); } catch (e) { check = { valid: false, error: String(e.message || e), offline: true }; }
        if (check.valid) {
          ctx.credentials.set(c.providerId, c.secret, { providerName: c.providerName, baseUrl: c.baseUrl, source: c.source });
          const provider = ctx.registry.upsertProvider({ id: c.providerId, name: c.providerName, kind: "cloud", baseUrl: c.baseUrl, apiStyle: c.apiStyle, credentialRef: c.providerId, credentialStatus: "saved", models: check.models.map((id) => ({ id, name: id, source: "discovery" })) });
          ctx.registry.setHealth(provider.id, { status: "healthy" });
        }
        results.push({ providerId: c.providerId, masked: c.masked, status: validOrInvalid(check) });
      }
      return { found: found.length, valid: results.filter((r) => r.status === "valid").length, results };
    }
    if (step === "chrome") {
      let extId = "";
      for (const p of [join(ctx.dataDir, "extension-id.txt"), join(resolveDataDir({ rootDir: ROOT }), "extension-id.txt"), join(ROOT, ".service-data", "extension-id.txt"), join(ROOT, ".companion-data", "extension-id.txt")]) {
        try { const v = readFileSync(p, "utf8").trim(); if (/^[a-p]{32}$/.test(v)) { extId = v; break; } } catch { /* not paired */ }
      }
      return extId ? { paired: true, extensionId: extId } : { paired: false, action: "Install or reload the Trust5 extension in Chrome, then open it once to pair." };
    }
    if (step === "companion") {
      if (process.env.TRUST5_SKIP_COMPANION === "1") return { skipped: true };
      const result = await startTrust5Stack({ rootDir: ROOT });
      if (!result.ok) throw new Error(result.error || "The Companion did not become healthy.");
      return { helper: result.helper.ok, companion: result.companion.ok, scanner: result.companion.scanner };
    }
    if (step === "network") return { enabled: false, note: "Network discovery is off until you start it from the Discovery page." };
    if (step === "chat") {
      if (mode !== "local" || process.env.TRUST5_SKIP_RUNTIME === "1") return { skipped: true, reason: "Local model mode was not selected." };
      const st = await ctx.runtime.status();
      if (!st.installed || !st.modelDownloaded) return { skipped: true, reason: "The local model is not ready yet." };
      // Low memory: fail early with a clear hint instead of crashing llama-server.
      const model = typeof ctx.runtime.modelPaths === "function" ? ctx.runtime.modelPaths(ctx._modelId || st.modelId)?.model : null;
      checkMemoryForModel({ model, hardware: hw, mode });
      try {
        if (!st.running) await ctx.runtime.start();
        const { testChat } = await import("../src/verify-runtime.mjs");
        const result = await testChat({ baseUrl: st.baseUrl, model: "trust5-local" });
        ctx.registry.setHealth("trust5-local", { status: "healthy", latencyMs: 0 });
        return { ok: true, sample: result.sample };
      } catch (e) {
        const known = classifyFailure(e, { what: "the llama-server program file" });
        throw known || e;
      }
    }
    if (step === "browser") {
      const st = mode === "local" ? await ctx.runtime.status() : { running: false };
      let toolTest = { skipped: true };
      if (st.running) {
        const { testToolCalling } = await import("../src/verify-runtime.mjs");
        try { toolTest = await testToolCalling({ baseUrl: st.baseUrl, model: "trust5-local" }); }
        catch (e) { throw new Error(`The browser-tool (function calling) test failed: ${e.message || e}. The model is not ready for browser tools.`); }
      }
      let paired = false;
      for (const p of [join(ctx.dataDir, "extension-id.txt"), join(resolveDataDir({ rootDir: ROOT }), "extension-id.txt"), join(ROOT, ".service-data", "extension-id.txt"), join(ROOT, ".companion-data", "extension-id.txt")]) {
        try { if (/^[a-p]{32}$/.test(readFileSync(p, "utf8").trim())) { paired = true; break; } } catch { /* not paired */ }
      }
      return { toolCalling: toolTest.ok === true, tool: toolTest.tool || "", extensionPaired: paired, note: paired ? "Extension paired. Browser tools are ready." : "Extension not paired yet. Open Trust5 in Chrome once to pair." };
    }
    if (step === "health") {
      const rt = await ctx.runtime.status();
      return { localAi: rt.healthy, installed: rt.installed, modelDownloaded: rt.modelDownloaded, providers: ctx.registry.listProviders().length };
    }
    if (step === "ready") return { version: VERSION };
    return {};
  };
  const handlers = {};
  for (const id of ["welcome", "installs", "privacy", "hardware", "recommendation", "mode", "download", "providers", "chrome", "companion", "network", "chat", "browser", "health", "ready"]) {
    handlers[id] = async ({ context, signal } = {}) => run(id, context || {}, signal);
  }
  return handlers;
}
function validOrInvalid(check) { return check.valid ? "valid" : "invalid"; }

async function cmdServe(args) {
  const ctx = buildContext({ port: Number(process.env.TRUST5_LOCAL_PORT || 47801), dataDir: process.env.TRUST5_DESKTOP_DATA, installDir: process.env.TRUST5_RUNTIME_DIR });
  const wizard = createWizard({ statePath: join(ctx.dataDir, "setup-state.json"), handlers: wizardHandlers(ctx) });
  const app = await startPlatformServer({
    dataDir: ctx.dataDir, version: VERSION, port: Number(process.env.TRUST5_DESKTOP_PORT || 47810), rootDir: ROOT,
    registry: ctx.registry, credentials: ctx.credentials, sharedVault: ctx.sharedVault, runtime: ctx.runtime, updates: ctx.updates, wizard,
    logFiles: {
      startup: join(ROOT, ".service-data", "startup.log"),
      companion: join(ROOT, ".companion-data", "companion.log"),
      desktop: join(ctx.dataDir, "desktop.log"),
    },
    installRuntime: async ({ asset }) => {
      const hw = detectHardware();
      const a = asset || await fetchLlamaRelease({ cuda: hw.cuda, amd: hw.amd });
      return ctx.runtime.installRuntime(a);
    },
    downloadModel: async ({ modelId, vision }) => {
      const result = await ctx.runtime.downloadModel({ modelId, vision });
      ctx.registry.ensureLocalProvider({ baseUrl: `http://127.0.0.1:${ctx.runtime.port()}/v1`, models: [{ id: "trust5-local", name: "Trust5 Local AI", tools: true, vision: true, streaming: true, json: true, local: true }] });
      return result;
    },
  });
  const mode = args[0] === "--no-browser" ? "no-browser" : "browser";
  console.log(`Trust5 Desktop is running at ${app.url}`);
  console.log(`Signed-in link (contains a local secret, do not share): ${app.entryUrl}`);
  console.log("Close this window or press Ctrl+C to stop Trust5 Desktop. The Companion keeps running in the background.");
  if (mode === "browser" && process.env.TRUST5_NO_BROWSER !== "1") {
    try {
      if (process.platform === "win32") {
        const { spawn } = await import("node:child_process");
        const browsers = [
          join(process.env["ProgramFiles(x86)"] || "", "Microsoft", "Edge", "Application", "msedge.exe"),
          join(process.env["ProgramFiles"] || "", "Microsoft", "Edge", "Application", "msedge.exe"),
          join(process.env["ProgramFiles"] || "", "Google", "Chrome", "Application", "chrome.exe"),
          join(process.env["ProgramFiles(x86)"] || "", "Google", "Chrome", "Application", "chrome.exe"),
        ];
        const exe = browsers.find((p) => p && existsSync(p));
        if (exe) spawn(exe, [`--app=${app.entryUrl}`, "--window-size=1280,860"], { detached: true, stdio: "ignore" }).unref();
      }
    } catch { /* the link above still works */ }
  }
  const stop = async () => { try { await app.close(); } catch { /* ignore */ } process.exit(0); };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

async function cmdSetup(args) {
  const modeIdx = args.indexOf("--mode");
  const mode = modeIdx >= 0 ? args[modeIdx + 1] : "local";
  const ctx = buildContext({});
  ctx._mode = ["local", "cloud", "hybrid"].includes(mode) ? mode : "local";
  const statePath = join(ctx.dataDir, "setup-state.json");
  const tokenIdx = args.indexOf("--hf-token");
  const hfToken = tokenIdx >= 0 ? args[tokenIdx + 1] : process.env.TRUST5_HF_TOKEN || "";
  if (hfToken) {
    ctx.credentials.set(HF_TOKEN_CREDENTIAL_ID, String(hfToken).trim(), { providerName: "Hugging Face", purpose: "read-only model download" });
    console.log("Hugging Face token saved in secure storage. It will not be shown.");
  }
  const wizard = createWizard({ statePath, handlers: wizardHandlers(ctx, { onLog: (m) => console.log("· " + m) }), mode: ctx._mode, onUpdate: (s) => { if (s.status === "running" || s.status === "failed") console.log(`[${s.currentStep}] ${s.status}`); } });
  const result = await wizard.run({ retry: true });
  console.log(`Setup ${result.status.status}.${result.error ? " Error at " + result.error.step + ": " + result.error.message : ""}`);
  if (!result.ok) process.exitCode = 1;
  if (result.ok) console.log(`Desktop data: ${ctx.dataDir}\nRun "node platform/bin/trust5.mjs serve" to open Trust5 Desktop.`);
}

async function cmdHardware() {
  const hw = detectHardware();
  console.log(describeHardware(hw).join("\n"));
  console.log(JSON.stringify(hw, null, 2));
}

function cmdModels() {
  const hw = detectHardware();
  const rec = recommendModel(hw);
  console.log("Models:");
  for (const m of listLocalModels()) console.log(`- ${m.id}: ${m.quantization}, ${m.file}, ${m.sizeBytes} bytes, sha256 ${m.sha256.slice(0, 16)}…, vision projector ${m.visionFile}`);
  console.log("\nRecommendation:", JSON.stringify(rec, null, 2));
}

async function cmdRuntime(args) {
  const ctx = buildContext({ port: Number(process.env.TRUST5_LOCAL_PORT || 47801) });
  const action = args[0] || "status";
  if (action === "install") {
    const hw = detectHardware();
    const asset = await fetchLlamaRelease({ cuda: hw.cuda, amd: hw.amd });
    console.log(`Installing llama.cpp ${asset.version} (${asset.backend}) from ${asset.url}`);
    const res = await ctx.runtime.installRuntime(asset, { onProgress: (ev) => { if (ev.phase === "downloading") process.stdout.write(`\r${(ev.receivedBytes / 1024 / 1024).toFixed(1)} MB / ${(ev.totalBytes / 1024 / 1024).toFixed(1)} MB`); } });
    console.log("\n" + JSON.stringify(res));
    return;
  }
  if (action === "model") {
    const modelId = args[1] || recommendModel(detectHardware()).modelId;
    if (!modelId) { console.error("No local model fits this PC."); process.exitCode = 1; return; }
    console.log(`Downloading ${modelId} with checksum verification…`);
    let token = "";
    try { token = ctx.credentials.get(HF_TOKEN_CREDENTIAL_ID) || ""; } catch { /* no token */ }
    const res = await ctx.runtime.downloadModel({ modelId, vision: args.includes("--vision"), token, onProgress: (ev) => { if (ev.phase === "downloading") process.stdout.write(`\r${(ev.receivedBytes / 1048576).toFixed(1)} MB / ${(ev.totalBytes / 1048576).toFixed(1)} MB`); } });
    if (res.ok) ctx.runtime.configure({ modelId, vision: args.includes("--vision") });
    console.log("\n" + JSON.stringify(res));
    return;
  }
  const st = await ctx.runtime.status();
  if (action === "status") { console.log(JSON.stringify(st, null, 2)); return; }
  if (action === "start") { if (!st.modelId) { const rec = recommendModel(detectHardware()); if (!rec.local) throw new Error("No local model fits this PC."); ctx.runtime.configure({ modelId: rec.modelId }); } console.log(JSON.stringify(await ctx.runtime.start())); return; }
  if (action === "stop") { console.log(JSON.stringify(await ctx.runtime.stop())); return; }
  if (action === "restart") { console.log(JSON.stringify(await ctx.runtime.restart())); return; }
  if (action === "verify") { const r = await verifyRuntime({ baseUrl: st.baseUrl, model: "trust5-local", vision: !!st.vision }); console.log(JSON.stringify(r, null, 2)); if (!r.ok) process.exitCode = 1; return; }
  console.error("Unknown runtime action. Use status, install, model, start, stop, restart or verify.");
  process.exitCode = 1;
}

async function cmdChat(args) {
  const text = args.join(" ").trim() || "Say hello in one short sentence.";
  const ctx = buildContext({ port: Number(process.env.TRUST5_LOCAL_PORT || 47801) });
  const st = await ctx.runtime.status();
  if (st.healthy) {
    const res = await fetch(`${st.baseUrl}/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "trust5-local", messages: [{ role: "user", content: text }], max_tokens: 300 }) });
    if (res.ok) { const data = await res.json(); console.log(data.choices?.[0]?.message?.content || "(empty reply)"); return; }
  }
  const provider = ctx.registry.listProviders().find((p) => p.enabled && p.kind !== "local" && (p.credentialStatus === "saved" || p.credentialStatus === "not-required") && p.models.length);
  if (!provider) { console.error("No local model is running and no cloud provider is ready. Start the local runtime or add a provider in Trust5 Desktop."); process.exitCode = 1; return; }
  let key = "";
  if (provider.credentialRef && String(provider.credentialRef).startsWith("shared:") && ctx.sharedVault) {
    const rec = await ctx.sharedVault.getProviderSecret(String(provider.credentialRef).slice(7));
    key = (rec && rec.apiKey) || "";
  } else if (provider.credentialRef) {
    key = ctx.credentials.get(provider.credentialRef);
  }
  const model = provider.models[0].id;
  const res = await fetch(`${provider.baseUrl.replace(/\/+$/, "")}/chat/completions`, { method: "POST", headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) }, body: JSON.stringify({ model, messages: [{ role: "user", content: text }], max_tokens: 300 }) });
  if (!res.ok) { console.error(`The provider returned HTTP ${res.status}.`); process.exitCode = 1; return; }
  const data = await res.json();
  console.log(data.choices?.[0]?.message?.content || "(empty reply)");
}

async function cmdDiscover(args) {
  const what = args[0] || "api";
  if (what === "api") {
    const found = collectCandidates({ env: process.env });
    const results = [];
    for (const c of found) { const check = await validateCandidate(c); results.push({ providerId: c.providerId, masked: c.masked, status: check.valid ? "valid" : "invalid", error: check.error || "" }); }
    console.log(JSON.stringify({ found: results.length, results, note: "No raw secrets are shown or saved by this command. Add valid keys in Trust5 Desktop or run API discovery there." }, null, 2));
    return;
  }
  if (what === "network") {
    const res = await discoverNetwork();
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  console.error("Use discover api or discover network.");
  process.exitCode = 1;
}

async function cmdModel(args) {
  const ctx = buildContext({});
  const action = args[0] || "";
  if (action === "add-hf") {
    const repo = args[1];
    const fileIdx = args.indexOf("--file");
    const file = fileIdx >= 0 ? args[fileIdx + 1] : "";
    const token = process.env.TRUST5_HF_TOKEN || (() => { try { return ctx.credentials.get(HF_TOKEN_CREDENTIAL_ID) || ""; } catch { return ""; } })();
    if (process.env.TRUST5_HF_TOKEN) ctx.credentials.set(HF_TOKEN_CREDENTIAL_ID, process.env.TRUST5_HF_TOKEN.trim(), { providerName: "Hugging Face", purpose: "read-only model download" });
    const result = await resolveHuggingFaceModel({ input: repo, file, token, needVision: true });
    saveCustomModel(ctx.customModelsPath, result.model);
    ctx.runtime.setCustomModels(loadCustomModels(ctx.customModelsPath));
    console.log(JSON.stringify({ model: { id: result.model.id, name: result.model.name, repo: result.model.repo, file: result.model.file, sizeBytes: result.model.sizeBytes, sha256: result.model.sha256, license: result.model.license, tools: result.model.capabilities.tools, vision: !!result.model.mmproj }, warnings: result.warnings }, null, 2));
    return;
  }
  if (action === "list") {
    const custom = loadCustomModels(ctx.customModelsPath);
    console.log(JSON.stringify({ builtin: listLocalModels().map((m) => ({ id: m.id, name: m.name, sizeBytes: m.sizeBytes })), custom: custom.map((m) => ({ id: m.id, name: m.name, sizeBytes: m.sizeBytes, license: m.license, verified: !!m.capabilitiesVerified })) }, null, 2));
    return;
  }
  if (action === "remove-hf") {
    console.log(removeCustomModel(ctx.customModelsPath, args[1] || "") ? "Removed." : "Custom model not found.");
    ctx.runtime.setCustomModels(loadCustomModels(ctx.customModelsPath));
    return;
  }
  console.error("Use model add-hf <owner/repo> [--file name.gguf] | model list | model remove-hf <id>. Download with: runtime model <id>");
  process.exitCode = 1;
}

async function cmdIntegrations(args) {
  const what = args[0] || "detect";
  if (what !== "detect") { console.error("Use integrations detect."); process.exitCode = 1; return; }
  const results = await detectLocalIntegrations();
  console.log(JSON.stringify({ results: results.map((r) => ({ id: r.id, name: r.name, baseUrl: r.baseUrl, detected: r.detected, status: r.status, requiresKey: r.requiresKey, models: r.models.length })) }, null, 2));
}

async function cmdUpdate(args) {
  const action = args[0] || "status";
  const ctx = buildContext({});
  if (action === "check") {
    const res = await ctx.updates.check();
    console.log(JSON.stringify(res.ok ? res.status : res, null, 2));
    if (!res.ok) process.exitCode = 1;
    return;
  }
  if (action === "status") { console.log(JSON.stringify({ ...ctx.updates.status(), manifestConfigured: !!ctx.manifestUrl, publicKeyConfigured: !!ctx.publicKey }, null, 2)); return; }
  console.error("Use update check or update status. Apply updates from Trust5 Desktop > Update centre.");
  process.exitCode = 1;
}

async function cmdDoctor() {
  const hw = detectHardware();
  const rec = recommendModel(hw);
  const ctx = buildContext({});
  const rt = await ctx.runtime.status();
  const checks = [
    { id: "node", ok: Number(process.versions.node.split(".")[0]) >= 22, detail: `Node ${process.version}` },
    { id: "os", ok: true, detail: `${hw.osName} ${hw.osVersion} (${hw.platform})` },
    { id: "hardware", ok: hw.cpu.cores > 0 && hw.ramBytes > 0, detail: `${hw.cpu.cores} cores, ${(hw.ramBytes / 1024 ** 3).toFixed(1)} GB RAM` },
    { id: "local-runtime", ok: rt.installed, detail: rt.installed ? `llama.cpp ${rt.version} (${rt.backend})` : "not installed yet (run setup)" },
    { id: "model-recommendation", ok: true, detail: rec.local ? `${rec.modelId} (${rec.quantization})` : "cloud mode recommended for this PC" },
    { id: "credentials", ok: true, detail: ctx.credentials.scheme },
    { id: "data-dir", ok: existsSync(ctx.dataDir), detail: ctx.dataDir },
  ];
  for (const c of checks) console.log(`${c.ok ? "PASS" : "WARN"}  ${c.id}: ${c.detail}`);
  console.log(`${checks.filter((c) => c.ok).length}/${checks.length} checks pass`);
}

function cmdManifest(args) {
  const get = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : ""; };
  const key = get("--key"), input = get("--in"), out = get("--out");
  if (!key || !input) { console.error("Usage: manifest-sign --key <private-key.pem> --in <manifest.json> --out <signed.json>"); process.exitCode = 1; return; }
  const manifest = JSON.parse(readFileSync(input, "utf8"));
  const signed = signManifest(manifest, readFileSync(key, "utf8"));
  if (out) writeFileSync(out, JSON.stringify(signed, null, 2)); else console.log(JSON.stringify(signed, null, 2));
  if (args.includes("--verify") && args.includes("--public")) { const pub = readFileSync(get("--public"), "utf8"); const r = verifyManifest(signed, pub); console.log(r.ok ? "Manifest signature OK" : "Manifest signature FAILED: " + r.error); if (!r.ok) process.exitCode = 1; }
}

const [command, ...rest] = process.argv.slice(2);
const dispatch = {
  serve: () => cmdServe(rest), setup: () => cmdSetup(rest), hardware: cmdHardware, models: cmdModels, doctor: cmdDoctor,
  runtime: () => cmdRuntime(rest), chat: () => cmdChat(rest), discover: () => cmdDiscover(rest), update: () => cmdUpdate(rest),
  model: () => cmdModel(rest), integrations: () => cmdIntegrations(rest),
  "manifest-sign": () => cmdManifest(rest),
};
if (!command || !dispatch[command]) {
  console.log("Trust5 CLI\n\nCommands:\n  serve\n  setup [--mode local|cloud|hybrid]\n  hardware\n  models\n  doctor\n  runtime status|install|model|start|stop|restart|verify\n  model add-hf <owner/repo> [--file name.gguf] | list | remove-hf <id>\n  integrations detect\n  chat \"message\"\n  discover api|network\n  update check|status\n  manifest-sign --key <pem> --in <json> --out <json>");
  process.exitCode = command ? 1 : 0;
} else {
  Promise.resolve(dispatch[command]()).catch((e) => { console.error("Error: " + (e.message || e)); process.exitCode = 1; });
}
