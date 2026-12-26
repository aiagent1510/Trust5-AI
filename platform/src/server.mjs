// Trust5 desktop local server. Loopback only. Serves the desktop UI and the
// REST API used by the desktop shell. Every /api route needs the per-install
// token (cookie set by opening /?token=... or the x-trust5-token header).
// Secrets are never returned by any route.

import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { detectHardware, describeHardware } from "./hardware.mjs";
import { listLocalModels, recommendModel, MODEL_CATALOG, getModel } from "./models.mjs";
import { routeCandidates, chatWithFallback } from "./router.mjs";
import { collectCandidates, validateCandidate, discoverNetwork as realDiscoverNetwork, authoriseDevice, runAuthorisedSsh } from "./discovery-facade.mjs";
import { testChat, verifyRuntime } from "./verify-runtime.mjs";
import { redactSecret } from "./credentials.mjs";
import { loadCustomModels, saveCustomModel, resolveHuggingFaceModel, searchHuggingFaceModels, HF_TOKEN_CREDENTIAL_ID } from "./huggingface.mjs";
import { detectLocalIntegrations, LOCAL_AI_APPS, startLocalApp } from "./local-integrations.mjs";
import { listConnectTools, setupConnectTool } from "../../tools/connect-tools.mjs";
import { createWorkStore, runWorkspaceTool, FREE_KEY_PROVIDERS, fetchNewestNode, updatePortableNode, parseToolCall, WORK_SYSTEM_PROMPT, compareVersions } from "./desktop-work.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_UI = join(HERE, "..", "desktop");
const MAX_BODY = 1024 * 1024;

function readJsonSafe(path, fallback) {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return fallback; }
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2));
  renameSync(tmp, path);
}

function send(res, status, body, headers = {}) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, { "content-type": typeof body === "string" ? "text/plain; charset=utf-8" : "application/json; charset=utf-8", "cache-control": "no-store", ...headers });
  res.end(text);
}

async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error("The request body is too large."), { status: 413 });
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch {
    throw Object.assign(new Error("The request body is not valid JSON."), { status: 400 });
  }
}

function contentType(path) {
  if (path.endsWith(".html")) return "text/html; charset=utf-8";
  if (path.endsWith(".js")) return "text/javascript; charset=utf-8";
  if (path.endsWith(".css")) return "text/css; charset=utf-8";
  if (path.endsWith(".svg")) return "image/svg+xml";
  if (path.endsWith(".png")) return "image/png";
  return "application/octet-stream";
}

async function fetchJson(fetchImpl, url, timeoutMs = 1500) {
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
    if (!res.ok) return null;
    return await res.json();
  } catch { return null; }
}

/**
 * startPlatformServer(options)
 * Required: dataDir, companionUrl, helperUrl, registry, credentials, runtime,
 * updates, wizard. Optional: version, port, host, fetchImpl, hardware,
 * discoverNetworkImpl, sshRunner, uiDir, token, extensionInfo, rootDir.
 */
export async function startPlatformServer(options = {}) {
  const dataDir = resolve(options.dataDir || join(process.env.LOCALAPPDATA || process.env.HOME || ".", "Trust5", "desktop"));
  mkdirSync(dataDir, { recursive: true });
  const tokenFile = join(dataDir, "desktop-token.txt");
  let token = options.token || "";
  if (!token) {
    try { token = readFileSync(tokenFile, "utf8").trim(); } catch { /* create below */ }
    if (!/^[a-f0-9]{32,}$/.test(token)) token = randomBytes(24).toString("hex");
    writeFileSync(tokenFile, token, { mode: 0o600 });
    try { chmodSync(tokenFile, 0o600); } catch { /* Windows ignores POSIX mode */ }
  }
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const hardwareFn = options.hardware || (() => detectHardware());
  const version = options.version || "0.36.0";
  const uiDir = resolve(options.uiDir || DEFAULT_UI);
  const host = options.host || "127.0.0.1";
  const companionUrl = options.companionUrl || "http://127.0.0.1:43127";
  const helperUrl = options.helperUrl || "http://127.0.0.1:47800";
  const settingsPath = join(dataDir, "settings.json");
  const discoveryPath = join(dataDir, "discovery.json");
  const networkPath = join(dataDir, "network.json");
  const { registry, credentials, runtime, updates, wizard } = options;
  const sharedVault = options.sharedVault || null;
  const rootDir = options.rootDir || join(HERE, "..", "..");
  const toolsApi = options.toolsApi || {
    list: (args) => listConnectTools(args),
    setup: (id, args) => setupConnectTool(id, args),
  };
  const discoverNetworkImpl = options.discoverNetworkImpl || realDiscoverNetwork;
  const sshRunner = options.sshRunner;
  let hardwareCache = null;
  let updateBusy = false;
  const customModelsPath = options.customModelsPath || join(dataDir, "custom-models.json");
  let customModels = loadCustomModels(customModelsPath);
  if (runtime && typeof runtime.setCustomModels === "function") runtime.setCustomModels(customModels);
  const modelList = () => [
    ...listLocalModels(),
    ...customModels.map((m) => ({ id: m.id, name: m.name, quantization: m.quantization, sizeBytes: m.sizeBytes, downloadBytes: m.sizeBytes + (m.mmproj ? m.mmproj.sizeBytes : 0), file: m.file, sha256: m.sha256, repo: m.repo, contextSize: m.contextSize || 32768, capabilities: m.capabilities || {}, visionFile: m.mmproj?.file || "", license: m.license || "", licenseUrl: m.licenseUrl || "", custom: true, capabilitiesVerified: !!m.capabilitiesVerified })),
  ];
  const savedHfToken = () => { try { return credentials ? credentials.get(HF_TOKEN_CREDENTIAL_ID) : ""; } catch { return ""; } };
  const work = createWorkStore({ dataDir });
  const nodeCurrent = process.version.replace(/^v/, "");
  const nodeInstallDir = options.nodeInstallDir || join(dataDir, "..", "runtime", "node");
  let lastNetwork = readJsonSafe(networkPath, { scannedAt: null, networks: [], devices: [], note: "" });
  let lastApiDiscovery = readJsonSafe(discoveryPath, { scannedAt: null, results: [], valid: 0, duplicates: 0 });

  if (registry && runtime) {
    try {
      registry.ensureLocalProvider({ baseUrl: `http://127.0.0.1:${runtime.port()}/v1`, models: [{ id: "trust5-local", name: "Trust5 Local AI", tools: true, vision: true, streaming: true, json: true, local: true }] });
    } catch { /* keep existing */ }
  }

  function hardware() {
    if (!hardwareCache) hardwareCache = hardwareFn();
    return hardwareCache;
  }

  function companionExtensionInfo() {
    const info = typeof options.extensionInfo === "function" ? options.extensionInfo() : options.extensionInfo;
    if (info) return info;
    return null;
  }

  async function serviceStatus() {
    const [companion, helper] = await Promise.all([
      fetchJson(fetchImpl, `${companionUrl}/v1/health`),
      fetchJson(fetchImpl, `${helperUrl}/health`),
    ]);
    return {
      companion: { url: companionUrl, connected: !!(companion && companion.ok), version: companion?.version || "", scanner: !!(companion && companion.scanner?.connected) },
      helper: { url: helperUrl, connected: !!(helper && helper.ok && helper.service === "trust5-service"), scanner: !!(helper && helper.scanner === true) },
    };
  }

  async function extensionsStatus() {
    const ext = companionExtensionInfo();
    if (ext) return ext;
    let extensionId = "";
    for (const p of [options.extensionIdFile, join(companionUrl ? dataDir : dataDir, "extension-id.txt")].filter(Boolean)) {
      try { const v = readFileSync(p, "utf8").trim(); if (/^[a-p]{32}$/.test(v)) { extensionId = v; break; } } catch { /* not paired */ }
    }
    return { installed: !!extensionId, extensionId, version: "", pendingUpdate: false, webStoreUrl: updates?.chromeStoreUrl || "https://chromewebstore.google.com/" };
  }

  async function buildStatus() {
    const services = await serviceStatus();
    const ext = await extensionsStatus();
    const rt = runtime ? await runtime.status().catch(() => ({ installed: false, running: false, healthy: false })) : { installed: false, running: false, healthy: false };
    return {
      ok: true,
      service: "trust5-desktop",
      version,
      at: new Date().toISOString(),
      hardware: { ...hardware(), description: describeHardware(hardware()) },
      runtime: rt,
      companion: services.companion,
      helper: services.helper,
      extension: ext,
      providerCount: registry ? registry.listProviders().length : 0,
      sharedVault: sharedVault ? { configured: true } : { configured: false },
      selectedModel: registry ? registry.selected() : null,
      credentialsScheme: credentials?.scheme || "none",
      updates: updates ? { lastCheckedAt: updates.status().lastCheckedAt, available: updates.status().updates.map((u) => `${u.component} ${u.version}`) } : null,
      setup: wizard ? { status: wizard.status().status, currentStep: wizard.status().currentStep } : null,
      work: { workspaceDir: work.state().workspaceDir, approvalMode: work.state().approvalMode, projects: work.state().projects.length, chats: work.state().chats.length, library: work.state().library.length },
      node: { version: nodeCurrent, newest: work.state().node.latest || "", updateAvailable: !!(work.state().node.latest && compareVersions(work.state().node.latest, nodeCurrent) > 0), autoUpdate: work.state().node.autoUpdate !== false },
      llama: { running: !!(rt.running || rt.healthy), healthy: !!rt.healthy, installed: !!rt.installed, version: rt.version || "", port: rt.port || 0, modelId: rt.modelId || "" },
    };
  }

  function sharedVaultId(provider) {
    const ref = String((provider && provider.credentialRef) || "");
    return ref.startsWith("shared:") ? ref.slice("shared:".length) : "";
  }

  async function providerKey(provider) {
    if (!provider || provider.kind === "local" || provider.kind === "cloud-free") return "";
    const sharedId = sharedVaultId(provider);
    if (sharedId && sharedVault && typeof sharedVault.getProviderSecret === "function") {
      try {
        const record = await sharedVault.getProviderSecret(sharedId);
        return String((record && record.apiKey) || "");
      } catch { return ""; }
    }
    if (!credentials) return "";
    const ref = provider.credentialRef || provider.id;
    try { return credentials.get(ref); } catch { return ""; }
  }

  // Pull providers from the shared encrypted vault into the desktop registry.
  // Keys stay in the vault; the registry only holds metadata and the marker
  // credentialRef "shared:<id>". Desktop-only providers are not overwritten.
  async function syncSharedVault() {
    if (!registry || !sharedVault || typeof sharedVault.listProviders !== "function") return 0;
    let list = [];
    try { list = await sharedVault.listProviders(); } catch { return 0; }
    let changed = 0;
    for (const v of Array.isArray(list) ? list : []) {
      if (!v || typeof v !== "object") continue;
      const id = String(v.id || "").trim().toLowerCase();
      if (!id || id === "trust5-local") continue;
      try {
        const existing = registry.getProvider(id);
        const existingShared = !!(existing && sharedVaultId(existing));
        if (existing && existing.credentialRef && !existingShared) continue;
        const rawModels = Array.isArray(v.models) && v.models.length ? v.models : (v.model ? [v.model] : []);
        const models = [];
        for (const m of rawModels) {
          const mid = typeof m === "string" ? m : String((m && (m.id || m.name)) || "");
          if (mid && !models.some((x) => x.id === mid)) models.push({ id: mid, name: mid, source: "shared-vault" });
        }
        registry.upsertProvider({
          id,
          name: String(v.name || id),
          kind: v.kind || "cloud",
          baseUrl: String(v.baseUrl || ""),
          apiStyle: v.apiStyle || (v.kind === "anthropic" ? "anthropic" : "openai"),
          credentialRef: v.hasKey ? `shared:${id}` : "",
          credentialStatus: v.hasKey ? "saved" : "none",
          enabled: true,
          capabilities: { streaming: true, tools: false, vision: false, json: true },
          models,
          notes: String(v.notes || "Shared Trust5 vault provider."),
        });
        changed += 1;
      } catch { /* skip a record with no usable endpoint */ }
    }
    return changed;
  }

  async function testProvider(provider) {
    const started = Date.now();
    const key = await providerKey(provider);
    try {
      const res = await fetchImpl(`${provider.baseUrl}/models`, {
        headers: { accept: "application/json", ...(provider.apiStyle === "anthropic" ? { "x-api-key": key, "anthropic-version": "2023-06-01" } : key ? { authorization: `Bearer ${key}` } : {}) },
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) {
        registry.setHealth(provider.id, { status: "unhealthy", error: `HTTP ${res.status}` });
        return { ok: false, error: `HTTP ${res.status}` };
      }
      const body = await res.json().catch(() => null);
      const models = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : [];
      for (const m of models.slice(0, 200)) {
        const id = String(m.id || m.name || m.displayName || "");
        if (id) registry.addModel(provider.id, { id, name: String(m.name || id), contextSize: Number(m.context_length || m.contextSize) || 0, capabilities: { tools: true, streaming: true, json: true }, source: "provider" });
      }
      const latencyMs = Date.now() - started;
      registry.setHealth(provider.id, { status: "healthy", latencyMs });
      return { ok: true, latencyMs, models: models.length };
    } catch (e) {
      registry.setHealth(provider.id, { status: "unhealthy", error: String(e.message || e) });
      return { ok: false, error: String(e.message || e) };
    }
  }

  function routeWith(providerId, modelId) {
    const p = registry.getProvider(providerId);
    if (!p) throw Object.assign(new Error("Provider not found."), { status: 404 });
    return { providerId: p.id, providerName: p.name, modelId, modelName: modelId, local: !!p.local, baseUrl: p.baseUrl, apiStyle: p.apiStyle || "openai", capabilities: { ...(p.capabilities || {}), ...(p.models.find((m) => m.id === modelId)?.capabilities || {}) } };
  }

  async function sendToCandidate(candidate, messages, { stream, onDelta, maxTokens, needsTools }) {
    const provider = registry.getProvider(candidate.providerId);
    const key = await providerKey(provider);
    const headers = { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) };
    const body = { model: candidate.modelId, messages, stream: !!stream, max_tokens: Number(maxTokens) || 1024 };
    if (needsTools) {
      body.tools = [{ type: "function", function: { name: "get_weather", description: "Get the current weather for a city.", parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] } } }];
    }
    const res = await fetchImpl(`${String(candidate.baseUrl).replace(/\/+$/, "")}/chat/completions`, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(Number(provider?.timeoutMs) || 120000) });
    if (!res.ok) {
      let detail = "";
      try { detail = (await res.text()).slice(0, 160); } catch { /* ignore */ }
      throw new Error(`Provider HTTP ${res.status}${detail ? ": " + redactSecret(detail) : ""}`);
    }
    if (stream) {
      if (!res.body) throw new Error("The provider returned no stream.");
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let text = "";
      const consume = (line) => {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) return false;
        const data = trimmed.slice(5).trim();
        if (data === "[DONE]") return true;
        try {
          const parsed = JSON.parse(data);
          const delta = parsed?.choices?.[0]?.delta?.content;
          if (typeof delta === "string" && delta) { text += delta; onDelta(delta, candidate); }
        } catch { /* keep-alive */ }
        return false;
      };
      let done = false;
      while (!done) {
        const part = await reader.read();
        if (part.done) break;
        buffer += decoder.decode(part.value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || "";
        for (const line of lines) if (consume(line)) { done = true; break; }
      }
      if (buffer) consume(buffer);
      try { await reader.cancel(); } catch { /* ignore */ }
      return { text, streamed: true };
    }
    const data = await res.json();
    return { text: data?.choices?.[0]?.message?.content || "", streamed: false };
  }

  async function handleApi(req, res, url, body) {
    const method = req.method || "GET";
    const p = url.pathname;

    if (p === "/api/status" && method === "GET") return send(res, 200, await buildStatus());
    if (p === "/api/hardware" && method === "GET") return send(res, 200, { ok: true, hardware: hardware(), description: describeHardware(hardware()) });
    if (p === "/api/models" && method === "GET") return send(res, 200, { ok: true, models: modelList(), recommendation: recommendModel(hardware(), { vision: false }), hfTokenSaved: !!savedHfToken() });
    if (p === "/api/models/huggingface" && method === "POST") {
      try {
        const token = String(body.token || "").trim() || savedHfToken();
        if (body.token && credentials) credentials.set(HF_TOKEN_CREDENTIAL_ID, String(body.token).trim(), { providerName: "Hugging Face", purpose: "read-only model download" });
        const result = await resolveHuggingFaceModel({ input: body.repo, file: body.file || "", token, fetchImpl, needVision: !!body.needVision });
        saveCustomModel(customModelsPath, result.model);
        customModels = loadCustomModels(customModelsPath);
        if (runtime && typeof runtime.setCustomModels === "function") runtime.setCustomModels(customModels);
        return send(res, 200, { ok: true, model: result.model, warnings: result.warnings, needsToken: result.needsToken, license: result.model.license, sizeBytes: result.model.sizeBytes, tools: result.model.capabilities.tools, vision: !!result.model.mmproj });
      } catch (e) {
        return send(res, 200, { ok: false, error: String(e.message || e) });
      }
    }
    if (p === "/api/models/search" && method === "POST") {
      try {
        const result = await searchHuggingFaceModels({ query: body.query || "", hardware: hardware(), token: savedHfToken(), fetchImpl, limit: body.limit || 5 });
        return send(res, 200, { ok: true, query: result.query, results: result.results });
      } catch (e) { return send(res, 200, { ok: false, error: String(e.message || e) }); }
    }
    if (p === "/api/models/recommendation" && method === "GET") return send(res, 200, { ok: true, recommendation: recommendModel(hardware(), { vision: url.searchParams.get("vision") === "1" }), hardware: hardware() });

    // ── local AI runtime
    if (p.startsWith("/api/runtime")) {
      if (!runtime) return send(res, 503, { ok: false, error: "The local AI runtime is not configured." });
      if (p === "/api/runtime/status" && method === "GET") return send(res, 200, { ok: true, runtime: await runtime.status(), logs: runtime.logs(60) });
      if (p === "/api/runtime/logs" && method === "GET") return send(res, 200, { ok: true, logs: runtime.logs(Math.min(500, Number(url.searchParams.get("lines")) || 200)) });
      if (p === "/api/runtime/install" && method === "POST") {
        if (typeof options.installRuntime !== "function") return send(res, 503, { ok: false, error: "Runtime installation is not available in this mode." });
        const result = await options.installRuntime({ asset: body.asset, onProgress: () => {} });
        return send(res, 200, result);
      }
      if (p === "/api/runtime/model" && method === "POST") {
        try {
          const token = String(body.token || "").trim() || savedHfToken();
          let result;
          if (typeof options.downloadModel === "function") result = await options.downloadModel({ modelId: body.modelId, vision: !!body.vision, token, onProgress: () => {} });
          else result = await runtime.downloadModel({ modelId: body.modelId, vision: !!body.vision, token, fetchImpl });
          if (result.ok) runtime.configure({ modelId: body.modelId, vision: !!body.vision });
          return send(res, 200, result);
        } catch (e) { return send(res, 400, { ok: false, error: String(e.message || e) }); }
      }
      if (p === "/api/runtime/config" && method === "PUT") {
        const before = await runtime.status();
        const next = runtime.configure({ port: body.port, modelId: body.modelId, vision: body.vision, contextSize: body.contextSize, gpuLayers: body.gpuLayers, autoRestart: body.autoRestart });
        if (registry) registry.ensureLocalProvider({ baseUrl: `http://127.0.0.1:${next.port}/v1`, models: [{ id: "trust5-local", name: "Trust5 Local AI", tools: true, vision: true, streaming: true, json: true, local: true }] });
        if (before.running && (body.port !== undefined || body.modelId !== undefined || body.vision !== undefined || body.contextSize !== undefined || body.gpuLayers !== undefined)) {
          await runtime.stop();
          const started = await runtime.start({ waitMs: Number(options.startWaitMs) || 90000 });
          return send(res, 200, { ok: true, runtime: await runtime.status(), restarted: true, started });
        }
        return send(res, 200, { ok: true, runtime: await runtime.status(), restarted: false });
      }
      if (p === "/api/runtime/start" && method === "POST") {
        const started = await runtime.start({ waitMs: Number(options.startWaitMs) || 90000 });
        if (registry) { registry.setHealth("trust5-local", { status: "healthy", latencyMs: 0 }); }
        return send(res, 200, { ok: true, started, runtime: await runtime.status() });
      }
      if (p === "/api/runtime/stop" && method === "POST") return send(res, 200, { ok: true, stopped: await runtime.stop(), runtime: await runtime.status() });
      if (p === "/api/runtime/restart" && method === "POST") return send(res, 200, { ok: true, started: await runtime.restart(), runtime: await runtime.status() });
      if (p === "/api/runtime/verify" && method === "POST") {
        const st = await runtime.status();
        if (!st.running) return send(res, 409, { ok: false, error: "Start the local AI runtime first." });
        const result = await verifyRuntime({ baseUrl: st.baseUrl, model: body.model || "trust5-local", vision: !!st.vision, fetchImpl });
        return send(res, 200, result);
      }
      return send(res, 404, { ok: false, error: "Unknown runtime route." });
    }

    // ── providers and credentials
    if (p === "/api/providers" && method === "GET") {
      await syncSharedVault().catch(() => {});
      return send(res, 200, { ok: true, providers: registry.listProviders(), selected: registry.selected(), credentials: credentials ? credentials.list() : [] });
    }
    if (p === "/api/providers" && method === "POST") {
      const input = body || {};
      if (!input.name || !input.baseUrl) return send(res, 400, { ok: false, error: "A provider needs a name and endpoint." });
      const normUrl = String(input.baseUrl || "").trim().replace(/\/+$/, "").toLowerCase();
      const existingByUrl = registry.listProviders().find((p) => String(p.baseUrl || "").trim().replace(/\/+$/, "").toLowerCase() === normUrl);
      const providerId = String(existingByUrl ? existingByUrl.id : (input.id || String(input.name).toLowerCase().replace(/[^a-z0-9._-]/g, "-")));
      const modelList = (Array.isArray(input.models) ? input.models : [])
        .map((m) => (typeof m === "string" ? m : String((m && (m.id || m.name)) || "")))
        .filter(Boolean);
      let status = "none";
      let ref = "";
      let savedInShared = false;
      if (input.apiKey) {
        if (!/^https:\/\//i.test(String(input.baseUrl)) && !/^http:\/\/(127\.0\.0\.1|localhost)/i.test(String(input.baseUrl))) return send(res, 400, { ok: false, error: "API keys can only be sent to https endpoints (or localhost)." });
        if (sharedVault && typeof sharedVault.upsertProvider === "function") {
          try {
            savedInShared = await sharedVault.upsertProvider({
              id: providerId,
              name: String(input.name),
              kind: input.kind || "cloud",
              baseUrl: String(input.baseUrl),
              apiStyle: input.apiStyle || "openai",
              model: modelList[0] || "",
              models: modelList,
              apiKey: String(input.apiKey),
              notes: String(input.notes || ""),
            });
          } catch { savedInShared = false; }
        }
        if (savedInShared) {
          ref = `shared:${providerId}`;
          status = "saved";
        } else {
          if (!credentials) return send(res, 503, { ok: false, error: "Credential storage is not available." });
          ref = providerId;
          credentials.set(ref, input.apiKey, { providerName: String(input.name) });
          status = "saved";
        }
      }
      const existing = registry.getProvider(providerId);
      const credentialRef = input.apiKey ? ref : (existing && existing.credentialRef) || input.id || "";
      const provider = registry.upsertProvider({ ...input, kind: input.kind || "cloud", credentialRef, credentialStatus: status !== "none" ? status : existing?.credentialStatus || "none", enabled: input.enabled !== undefined ? input.enabled : input.apiKey ? true : undefined, models: input.models || [] });
      return send(res, 200, { ok: true, provider, providers: registry.listProviders(), sharedVault: savedInShared });
    }
    const providerMatch = /^\/api\/providers\/([^/]+)(?:\/(test|select|toggle))?$/.exec(p);
    if (providerMatch) {
      const id = decodeURIComponent(providerMatch[1]);
      const action = providerMatch[2];
      const provider = registry.getProvider(id);
      if (!provider) return send(res, 404, { ok: false, error: "Provider not found." });
      if (!action && method === "DELETE") {
        const sharedId = sharedVaultId(provider);
        registry.removeProvider(id);
        if (sharedId && sharedVault && typeof sharedVault.removeProvider === "function") await sharedVault.removeProvider(sharedId).catch(() => false);
        else if (credentials && provider.credentialRef) credentials.remove(provider.credentialRef);
        return send(res, 200, { ok: true });
      }
      if (action === "test" && method === "POST") return send(res, 200, { ok: true, result: await testProvider(provider), provider: registry.getProvider(id) });
      if (action === "select" && method === "POST") {
        const selected = registry.select(id, body.modelId, "manual");
        return send(res, 200, { ok: true, selected });
      }
      if (action === "toggle" && method === "POST") return send(res, 200, { ok: true, provider: registry.setEnabled(id, body.enabled !== false) });
    }
    if (p === "/api/credentials" && method === "GET") return send(res, 200, { ok: true, scheme: credentials?.scheme || "none", credentials: credentials ? credentials.list() : [] });
    const credMatch = /^\/api\/credentials\/([^/]+)$/.exec(p);
    if (credMatch && method === "DELETE") return send(res, 200, { ok: true, removed: credentials ? credentials.remove(decodeURIComponent(credMatch[1])) : false });

    // ── optional local AI apps (AnythingLLM, Jan, LM Studio, Ollama)
    if (p === "/api/integrations/local/detect" && method === "POST") {
      const apps = Array.isArray(body.apps) && body.apps.length ? LOCAL_AI_APPS.filter((a) => body.apps.includes(a.id)) : LOCAL_AI_APPS;
      const apiKeys = {};
      for (const app of apps) { try { if (credentials && credentials.has(app.id)) apiKeys[app.id] = credentials.get(app.id); } catch { /* no key */ } }
      const results = await detectLocalIntegrations({ fetchImpl, apps, apiKeys, timeoutMs: Number(options.integrationTimeoutMs) || 1200 });
      const added = [];
      for (const r of results) {
        if (!r.detected && r.status !== "needs-key") continue;
        if (r.id === "trust5-local") continue; // managed locally by the runtime panel
        const needsKey = r.requiresKey && !apiKeys[r.id];
        registry.upsertProvider({
          id: r.id, name: r.name, kind: "local", baseUrl: r.baseUrl, local: true, apiStyle: "openai",
          credentialRef: apiKeys[r.id] ? r.id : "", credentialStatus: needsKey ? "missing" : apiKeys[r.id] ? "saved" : "not-required",
          enabled: !needsKey, notes: "Detected optional local AI app. Trust5 stays the main interface.",
          capabilities: { streaming: true, tools: true, vision: true, json: true },
          models: r.models.map((m) => ({ ...m, local: true, source: "local-detected" })),
        });
        registry.setHealth(r.id, { status: "healthy", latencyMs: null });
        added.push(r.id);
      }
      return send(res, 200, { ok: true, results: results.map((r) => ({ id: r.id, name: r.name, baseUrl: r.baseUrl, detected: r.detected, reachable: r.reachable, status: r.status, requiresKey: r.requiresKey, needsKey: r.requiresKey && !apiKeys[r.id], models: r.models.length, error: r.error || "" })), added, note: "Optional local apps are added to the same central registry. None of them is required." });
    }

    // ── local router: coding-tool connection recipes
    if (p === "/api/tools" && method === "GET") {
      try { return send(res, 200, { ok: true, ...toolsApi.list({ rootDir }) }); }
      catch (e) { return send(res, 200, { ok: false, error: String(e.message || e) }); }
    }
    if (p === "/api/tools/setup" && method === "POST") {
      try {
        if (!body || !body.id) return send(res, 400, { ok: false, error: "Choose a tool first." });
        const result = await toolsApi.setup(String(body.id), { rootDir, remove: !!body.remove, makeDefault: !!body.makeDefault });
        return send(res, 200, result);
      } catch (e) { return send(res, 400, { ok: false, error: String(e.message || e) }); }
    }

    // ── local AI apps: one-click start (Ollama, LM Studio)
    if (p === "/api/integrations/local/start" && method === "POST") {
      const appId = String((body && body.app) || "").trim();
      if (!["ollama", "lm-studio"].includes(appId)) return send(res, 400, { ok: false, error: "Choose Ollama or LM Studio." });
      try {
        const started = await startLocalApp(appId, {
          hardware: hardware(),
          fetchImpl,
          waitMs: Number(options.localStartWaitMs) || 25000,
        });
        if (started.ok && started.models && started.models.length) {
          const app = LOCAL_AI_APPS.find((x) => x.id === appId);
          registry.upsertProvider({
            id: appId, name: (app && app.name) || started.name || appId, kind: "local", baseUrl: started.baseUrl, local: true, apiStyle: "openai",
            credentialRef: "", credentialStatus: "not-required", enabled: true,
            notes: "Started from Trust5. Trust5 stays the main interface.",
            capabilities: { streaming: true, tools: true, vision: true, json: true },
            models: started.models.map((m) => ({ ...m, local: true, source: "local-detected" })),
          });
          registry.setHealth(appId, { status: "healthy", latencyMs: null });
          if (started.chosenModel) {
            try { registry.select(appId, started.chosenModel, "auto"); } catch { /* model list changed */ }
          }
        }
        return send(res, 200, started);
      } catch (e) { return send(res, 200, { ok: false, error: String(e.message || e) }); }
    }

    // ── desktop work, projects, chats, library, free keys, Node
    if (p === "/api/work/status" && method === "GET") {
      const st = work.state();
      return send(res, 200, { ok: true, workspaceDir: st.workspaceDir, approvalMode: st.approvalMode, projects: st.projects, chats: st.chats.map((c) => ({ id: c.id, title: c.title, projectId: c.projectId, updatedAt: c.updatedAt, messages: c.messages })), library: st.library });
    }
    if (p === "/api/work/workspace" && method === "PUT") {
      try {
        if (body.create) mkdirSync(resolve(String(body.dir || "")), { recursive: true });
        return send(res, 200, { ok: true, ...work.setWorkspace(body.dir) });
      } catch (e) { return send(res, 400, { ok: false, error: String(e.message || e) }); }
    }
    if (p === "/api/work/tool" && method === "POST") {
      const result = await runWorkspaceTool({ workspaceDir: work.state().workspaceDir, tool: body.tool, args: body.args || body, timeoutMs: Number(options.toolTimeoutMs) || 30000 });
      return send(res, 200, result);
    }
    if (p === "/api/work/projects" && method === "POST") {
      try { return send(res, 200, { ok: true, project: work.addProject({ name: body.name, path: body.path }), workspaceDir: work.state().workspaceDir }); }
      catch (e) { return send(res, 400, { ok: false, error: String(e.message || e) }); }
    }
    const projectMatch = /^\/api\/work\/projects\/([^/]+)$/.exec(p);
    if (projectMatch && method === "DELETE") return send(res, 200, { ok: true, removed: work.removeProject(decodeURIComponent(projectMatch[1])) });
    if (p === "/api/work/chats" && method === "POST") return send(res, 200, { ok: true, chat: work.saveChat(body.chat || body) });
    const chatMatch = /^\/api\/work\/chats\/([^/]+)$/.exec(p);
    if (chatMatch && method === "DELETE") return send(res, 200, { ok: true, removed: work.removeChat(decodeURIComponent(chatMatch[1])) });
    if (p === "/api/work/library" && method === "POST") return send(res, 200, { ok: true, item: work.addLibraryItem(body) });
    const libMatch = /^\/api\/work\/library\/([^/]+)$/.exec(p);
    if (libMatch && method === "DELETE") return send(res, 200, { ok: true, removed: work.removeLibraryItem(decodeURIComponent(libMatch[1])) });
    if (p === "/api/keys/signup" && method === "GET") return send(res, 200, { ok: true, providers: FREE_KEY_PROVIDERS, note: "Open the sign-up page in your browser, create the key, then paste it here. Trust5 stores it encrypted and never shows it again." });
    if (p === "/api/node/status" && method === "GET") {
      const saved = work.state().node;
      return send(res, 200, { ok: true, current: nodeCurrent, latest: saved.latest || "", lts: saved.lts || false, checkedAt: saved.checkedAt || null, updateAvailable: !!(saved.latest && compareVersions(saved.latest, nodeCurrent) > 0), error: saved.error || "", platform: process.platform });
    }
    if (p === "/api/node/check" && method === "POST") {
      try {
        const newest = await fetchNewestNode({ fetchImpl });
        const info = work.setNodeInfo({ latest: newest.version, lts: newest.lts, error: "" });
        return send(res, 200, { ok: true, current: nodeCurrent, latest: newest.version, lts: newest.lts, checkedAt: info.checkedAt, updateAvailable: compareVersions(newest.version, nodeCurrent) > 0 });
      } catch (e) {
        const info = work.setNodeInfo({ error: String(e.message || e) });
        return send(res, 200, { ok: false, error: info.error, current: nodeCurrent, latest: info.latest || "" });
      }
    }
    if (p === "/api/node/update" && method === "POST") {
      try {
        const result = await updatePortableNode({ targetDir: nodeInstallDir, fetchImpl, platform: process.platform, arch: process.arch });
        work.setNodeInfo({ latest: result.version, error: "", updatedAt: new Date().toISOString() });
        return send(res, 200, { ...result, note: result.note + " Restart Trust5 to use it." });
      } catch (e) { return send(res, 400, { ok: false, error: String(e.message || e) }); }
    }

    // ── chat
    if (p === "/api/chat" && method === "POST") {
      // Desktop work mode: the model can call workspace tools in a short loop.
      if (body.work === true) {
        const st = work.state();
        if (!st.workspaceDir) return send(res, 409, { ok: false, error: "Choose a workspace folder first in Projects." });
        const userMessages = Array.isArray(body.messages) ? body.messages.filter((m) => m && (m.role === "user" || m.role === "assistant")).map((m) => ({ role: m.role, content: String(m.content || "").slice(0, 32000) })) : [];
        if (!userMessages.length) return send(res, 400, { ok: false, error: "Type a message first." });
        const request = { needsTools: false, needsVision: false, prefer: ["local", "cloud", "any"].includes(body.prefer) ? body.prefer : "any", modelId: body.modelId || undefined };
        const candidates = routeCandidates({ registry, request });
        if (!candidates.length) return send(res, 409, { ok: false, error: "No enabled provider and model can answer. Add an API key or start the local model." });
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive" });
        const sendEvent = (ev) => res.write(`data: ${JSON.stringify(ev)}\n\n`);
        const convo = [{ role: "system", content: WORK_SYSTEM_PROMPT + "\nWorkspace folder: " + st.workspaceDir }, ...userMessages];
        try {
          let final = null;
          for (let step = 0; step < 5; step++) {
            const result = await chatWithFallback({ registry, request, send: (candidate) => sendToCandidate(candidate, convo, { stream: false, maxTokens: body.maxTokens || 1024, needsTools: false }) });
            const call = parseToolCall(result.text);
            if (!call) { final = result; break; }
            sendEvent({ type: "tool", tool: call.tool, args: call.args });
            const toolResult = await runWorkspaceTool({ workspaceDir: st.workspaceDir, tool: call.tool, args: call.args, timeoutMs: Number(options.toolTimeoutMs) || 30000 });
            const summary = toolResult.ok ? JSON.stringify(toolResult).slice(0, 6000) : "ERROR: " + toolResult.error;
            sendEvent({ type: "tool_result", tool: call.tool, ok: toolResult.ok, summary: toolResult.ok ? (call.tool === "list_dir" ? (toolResult.entries || []).map((e) => e.name).join(", ") : call.tool === "run_command" ? (toolResult.stdout || toolResult.stderr || "").slice(0, 400) : call.tool === "read_file" ? (toolResult.content || "").slice(0, 200) : "Saved " + toolResult.path) : toolResult.error });
            convo.push({ role: "assistant", content: result.text });
            convo.push({ role: "user", content: "Tool result: " + summary });
          }
          if (!final) final = await chatWithFallback({ registry, request, send: (candidate) => sendToCandidate(candidate, convo, { stream: false, maxTokens: body.maxTokens || 1024, needsTools: false }) });
          sendEvent({ type: "delta", text: final.text });
          sendEvent({ type: "done", text: final.text, providerId: final.candidate.providerId, modelId: final.candidate.modelId, modelName: final.candidate.modelName, fallbacks: final.fallbacks || [] });
        } catch (e) {
          sendEvent({ type: "error", error: String(e.message || e), code: e.code || "chat_failed" });
        }
        res.end();
        return;
      }
      const messages = Array.isArray(body.messages) ? body.messages.filter((m) => m && (m.role === "user" || m.role === "assistant" || m.role === "system")).map((m) => ({ role: m.role, content: String(m.content || "").slice(0, 32000) })) : [];
      if (!messages.length) return send(res, 400, { ok: false, error: "Type a message first." });
      const request = { needsTools: !!body.needsTools, needsVision: !!body.needsVision, prefer: ["local", "cloud", "any"].includes(body.prefer) ? body.prefer : "any", modelId: body.modelId || undefined };
      const stream = body.stream !== false;
      const candidates = routeCandidates({ registry, request });
      if (!candidates.length) return send(res, 409, { ok: false, error: "No enabled provider and model can answer. Add an API key or start the local model." });
      if (stream) {
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive" });
        let started = false;
        try {
          const result = await chatWithFallback({
            registry, request,
            onDelta: (text) => { started = true; res.write(`data: ${JSON.stringify({ type: "delta", text })}\n\n`); },
            send: (candidate, { onDelta }) => sendToCandidate(candidate, messages, { stream: true, onDelta, maxTokens: body.maxTokens, needsTools: request.needsTools }),
          });
          res.write(`data: ${JSON.stringify({ type: "done", text: result.text, providerId: result.candidate.providerId, modelId: result.candidate.modelId, modelName: result.candidate.modelName, fallbacks: result.fallbacks || [] })}\n\n`);
        } catch (e) {
          res.write(`data: ${JSON.stringify({ type: "error", error: String(e.message || e), code: e.code || "chat_failed", partial: !!e.partial })}\n\n`);
        }
        res.end();
        return;
      }
      try {
        const result = await chatWithFallback({
          registry, request,
          send: (candidate) => sendToCandidate(candidate, messages, { stream: false, maxTokens: body.maxTokens, needsTools: request.needsTools }),
        });
        return send(res, 200, { ok: true, text: result.text, providerId: result.candidate.providerId, modelId: result.candidate.modelId, modelName: result.candidate.modelName, fallbacks: result.fallbacks || [] });
      } catch (e) {
        return send(res, 502, { ok: false, error: String(e.message || e), code: e.code || "chat_failed" });
      }
    }

    // ── API discovery
    if (p === "/api/discovery/api/run" && method === "POST") {
      if (!credentials) return send(res, 503, { ok: false, error: "Credential storage is not available." });
      const approvedFolders = Array.isArray(body.folders) ? body.folders.filter((f) => typeof f === "string" && f.length < 400).slice(0, 20) : [];
      const envSource = body.includeEnvironment === false ? {} : (body.env && typeof body.env === "object" ? body.env : process.env);
      const candidates = collectCandidates({ env: envSource, approvedFolders, homeDir: body.homeDir || "" });
      const existing = new Map((credentials.list() || []).map((c) => [c.fingerprint, c.id]));
      const results = [];
      for (const c of candidates) {
        const check = await validateCandidate(c, { fetchImpl, timeoutMs: 8000 });
        const duplicateOf = existing.get(c.fingerprint) || "";
        let saved = false;
        if (check.valid && !duplicateOf) {
          try {
            credentials.set(c.providerId, c.secret, { providerName: c.providerName, baseUrl: c.baseUrl, source: c.source });
            const provider = registry.upsertProvider({ id: c.providerId, name: c.providerName, kind: "cloud", baseUrl: c.baseUrl, apiStyle: c.apiStyle, credentialRef: c.providerId, credentialStatus: "saved", models: check.models.map((id) => ({ id, name: id, source: "discovery" })) });
            registry.setHealth(provider.id, { status: "healthy", latencyMs: null });
            saved = true;
          } catch (e) { /* never include the secret in the error */ }
        }
        results.push({
          providerId: c.providerId, providerName: c.providerName, baseUrl: c.baseUrl, keyName: c.keyName, source: c.source,
          masked: c.masked, fingerprint: c.fingerprint, status: check.valid ? "valid" : "invalid", active: check.valid && !duplicateOf && saved,
          duplicate: !!duplicateOf, saved, error: check.error || "", models: check.models.slice(0, 200), testedAt: check.testedAt,
        });
      }
      lastApiDiscovery = { scannedAt: new Date().toISOString(), found: results.length, valid: results.filter((r) => r.status === "valid").length, saved: results.filter((r) => r.saved).length, duplicates: results.filter((r) => r.duplicate).length, results, secretsNotShown: true };
      writeJson(discoveryPath, lastApiDiscovery);
      return send(res, 200, { ok: true, ...lastApiDiscovery });
    }
    if (p === "/api/discovery/api" && method === "GET") return send(res, 200, { ok: true, ...lastApiDiscovery });

    // ── network discovery
    if (p === "/api/discovery/network" && method === "GET") return send(res, 200, { ok: true, ...lastNetwork });
    if (p === "/api/discovery/network/run" && method === "POST") {
      try {
        lastNetwork = await discoverNetworkImpl({ cidrs: Array.isArray(body.cidrs) ? body.cidrs.slice(0, 4) : undefined, probeImpl: options.probeImpl, timeoutMs: options.probeTimeoutMs, concurrency: options.concurrency });
      } catch (e) { return send(res, 400, { ok: false, error: String(e.message || e) }); }
      writeJson(networkPath, lastNetwork);
      return send(res, 200, { ok: true, ...lastNetwork });
    }
    if (p === "/api/discovery/network/authorise" && method === "POST") {
      try {
        const device = authoriseDevice(lastNetwork, body.ip);
        writeJson(networkPath, lastNetwork);
        return send(res, 200, { ok: true, device });
      } catch (e) { return send(res, 400, { ok: false, error: String(e.message || e) }); }
    }
    if (p === "/api/discovery/network/ssh-test" && method === "POST") {
      const device = (lastNetwork.devices || []).find((d) => d.ip === body.ip);
      if (!device) return send(res, 404, { ok: false, error: "Authorise the device first." });
      try {
        const result = await runAuthorisedSsh({ device, user: body.user, keyFile: body.keyFile, port: body.port, command: ["hostname"], sshRunner });
        return send(res, 200, { ok: true, result });
      } catch (e) { return send(res, 400, { ok: false, error: String(e.message || e) }); }
    }

    // ── updates
    if (p.startsWith("/api/updates")) {
      if (!updates) return send(res, 503, { ok: false, error: "The update centre is not configured." });
      if (p === "/api/updates/status" && method === "GET") return send(res, 200, { ok: true, ...updates.status() });
      if (p === "/api/updates/check" && method === "POST") return send(res, 200, await updates.check());
      if (p === "/api/updates/channel" && method === "POST") {
        try { updates.setChannel(body.channel); } catch (e) { return send(res, 400, { ok: false, error: String(e.message || e) }); }
        return send(res, 200, { ok: true, ...updates.status() });
      }
      if (p === "/api/updates/update-all" && method === "POST") {
        if (updateBusy) return send(res, 409, { ok: false, error: "An update is already running." });
        updateBusy = true;
        try {
          const result = await updates.updateAll({ onProgress: (ev) => { options.onUpdateProgress?.(ev); } });
          return send(res, 200, result);
        } catch (e) {
          return send(res, 500, { ok: false, error: String(e.message || e) });
        } finally { updateBusy = false; }
      }
      return send(res, 404, { ok: false, error: "Unknown update route." });
    }

    // ── setup wizard
    if (p.startsWith("/api/setup")) {
      if (!wizard) return send(res, 503, { ok: false, error: "The setup wizard is not configured." });
      if (p === "/api/setup/status" && method === "GET") return send(res, 200, { ok: true, ...wizard.status() });
      if (p === "/api/setup/mode" && method === "POST") {
        try { wizard.setMode(body.mode); } catch (e) { return send(res, 400, { ok: false, error: String(e.message || e) }); }
        return send(res, 200, { ok: true, ...wizard.status() });
      }
      if (p === "/api/setup/run" && method === "POST") {
        const context = {};
        if (typeof body.hfToken === "string" && body.hfToken.trim()) {
          if (!credentials) return send(res, 503, { ok: false, error: "Credential storage is not available for the Hugging Face token." });
          credentials.set(HF_TOKEN_CREDENTIAL_ID, body.hfToken.trim(), { providerName: "Hugging Face", purpose: "read-only model download" });
          context.hfTokenStored = true;
        }
        return send(res, 200, await wizard.run({ retry: !!body.retry, context }));
      }
      if (p === "/api/setup/cancel" && method === "POST") return send(res, 200, { ok: true, ...wizard.cancel() });
      if (p === "/api/setup/reset" && method === "POST") {
        try { return send(res, 200, { ok: true, ...wizard.reset() }); } catch (e) { return send(res, 409, { ok: false, error: String(e.message || e) }); }
      }
      return send(res, 404, { ok: false, error: "Unknown setup route." });
    }

    // ── logs, diagnostics, settings
    if (p === "/api/logs" && method === "GET") {
      const source = String(url.searchParams.get("source") || "llama");
      let lines = [];
      if (source === "llama" && runtime) lines = runtime.logs(200);
      else if (options.logFiles && options.logFiles[source]) {
        try { lines = readFileSync(options.logFiles[source], "utf8").split(/\r?\n/).slice(-200).map((l) => redactSecret(l)); } catch { lines = []; }
      }
      return send(res, 200, { ok: true, source, lines });
    }
    if (p === "/api/diagnostics" && method === "GET") {
      const status = await buildStatus();
      const checks = [
        { id: "desktop", ok: true, detail: `Trust5 desktop server v${version}` },
        { id: "node", ok: Number(process.versions.node.split(".")[0]) >= 22, detail: `Node ${process.version}` },
        { id: "data-dir", ok: existsSync(dataDir) && statSync(dataDir).isDirectory(), detail: dataDir },
        { id: "credentials", ok: !!credentials, detail: credentials ? `Protected with ${credentials.scheme}` : "Not configured" },
        { id: "companion", ok: status.companion.connected, detail: status.companion.connected ? "Companion is running" : "Companion is not running" },
        { id: "helper", ok: status.helper.connected, detail: status.helper.connected ? "Local helper is running" : "Local helper is not running" },
        { id: "local-ai", ok: status.runtime.healthy, detail: status.runtime.healthy ? `llama-server is healthy on port ${status.runtime.port}` : "Local AI is not running" },
        { id: "providers", ok: status.providerCount > 0, detail: `${status.providerCount} provider(s) in the registry` },
      ];
      return send(res, 200, { ok: true, checks, status, summary: `${checks.filter((c) => c.ok).length}/${checks.length} checks pass` });
    }
    if (p === "/api/settings" && method === "GET") return send(res, 200, { ok: true, settings: readJsonSafe(settingsPath, { mode: "auto", autoStart: true, launchCompanion: true, networkDiscovery: false }) });
    if (p === "/api/settings" && method === "PUT") {
      const current = readJsonSafe(settingsPath, { mode: "auto", autoStart: true, launchCompanion: true, networkDiscovery: false });
      const next = { ...current };
      if (["local", "cloud", "hybrid", "auto"].includes(body.mode)) next.mode = body.mode;
      if (body.autoStart !== undefined) next.autoStart = !!body.autoStart;
      if (body.launchCompanion !== undefined) next.launchCompanion = !!body.launchCompanion;
      if (body.networkDiscovery !== undefined) next.networkDiscovery = !!body.networkDiscovery;
      writeJson(settingsPath, next);
      return send(res, 200, { ok: true, settings: next });
    }
    if (p === "/api/open-webstore" && method === "POST") {
      const ext = await extensionsStatus();
      return send(res, 200, { ok: true, webStoreUrl: ext.webStoreUrl || "https://chromewebstore.google.com/", note: "Chrome Web Store updates and installs the extension. Trust5 does not replace Chrome files." });
    }
    return send(res, 404, { ok: false, error: "Unknown API route." });
  }

  // Import shared-vault providers on launch so the desktop app shows what the
  // extension or scanner saved. A stopped helper is not an error.
  await syncSharedVault().catch(() => {});

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", `http://${host}`);
      const addr = server.address();
      const port = addr && typeof addr === "object" ? addr.port : 0;
      const allowedOrigins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
      const origin = req.headers.origin;

      // Opening /?token=<token> sets the session cookie and redirects to /.
      if (url.pathname === "/" && url.searchParams.has("token")) {
        if (url.searchParams.get("token") !== token) return send(res, 403, "Invalid Trust5 desktop token.");
        res.writeHead(302, { "set-cookie": `trust5_desktop=${token}; HttpOnly; SameSite=Strict; Path=/`, location: "/", "cache-control": "no-store" });
        return res.end();
      }

      if (url.pathname.startsWith("/api/")) {
        if (origin && !allowedOrigins.has(origin)) return send(res, 403, { ok: false, error: "Origin not allowed." });
        const cookie = String(req.headers.cookie || "").split(/;\s*/).find((c) => c.startsWith("trust5_desktop="));
        const cookieToken = cookie ? cookie.slice("trust5_desktop=".length) : "";
        const headerToken = String(req.headers["x-trust5-token"] || "");
        if (headerToken !== token && cookieToken !== token) return send(res, 401, { ok: false, error: "Not signed in to the Trust5 desktop server." });
        const body = ["POST", "PUT", "PATCH"].includes(req.method || "") ? await readBody(req) : {};
        return await handleApi(req, res, url, body);
      }

      // Static desktop UI.
      if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "Method not allowed.");
      let rel = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
      if (rel.includes("\0")) return send(res, 400, "Bad path.");
      const file = normalize(join(uiDir, rel));
      if (!file.startsWith(uiDir + sep) && file !== join(uiDir, "index.html")) return send(res, 403, "Forbidden.");
      if (!existsSync(file) || !statSync(file).isFile()) return send(res, 404, "Not found.");
      const data = readFileSync(file);
      res.writeHead(200, { "content-type": contentType(file), "cache-control": "no-store", "x-content-type-options": "nosniff", "x-frame-options": "DENY" });
      return res.end(req.method === "HEAD" ? undefined : data);
    } catch (e) {
      if (!res.headersSent) send(res, e.status || 500, { ok: false, error: String(e.message || e) });
      else try { res.end(); } catch { /* ignore */ }
    }
  });

  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(Number.isInteger(options.port) ? options.port : 47810, host, resolveListen);
  });
  const port = server.address().port;
  const url = `http://127.0.0.1:${port}`;
  return {
    server, port, url, token, dataDir,
    entryUrl: `${url}/?token=${token}`,
    close: () => new Promise((r) => { server.close(() => r()); server.closeAllConnections?.(); }),
    buildStatus,
  };
}
