#!/usr/bin/env node
// Trust5 local service.
//
// A small, dependency-free HTTP service that runs on 127.0.0.1 beside the
// extension. It owns the persistent database (SQLite) and the encrypted
// vault, so wiping or reinstalling the Chrome extension never loses data.
// Every route except /health and /pair needs a bearer token. /pair gives the
// local extension the token when it sends x-trust5-pair: 1 to a loopback
// Host; it sends no CORS header, so normal websites cannot read it.
//
//   node service/server.mjs                 # port 47800, data in .service-data
//   TRUST5_DATA_DIR=... TRUST5_PORT=47800 TRUST5_SERVICE_TOKEN=... node service/server.mjs
//
// Started with no arguments it prints the token path on first run.

import { createServer } from "node:http";
import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { mkdirSync, existsSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { Vault, VaultError, encryptBundle, decryptBundle } from "./vault.mjs";
import { autoUnlockVaultAsync } from "./vault-key.mjs";
import { restoreVaultFromSnapshot } from "./vault-backup.mjs";
import { resolveDataDir } from "./data-dir.mjs";
import { Store, StoreError } from "./store.mjs";
import { RunStore, RunStoreError, budgetExceeded, summarizeRun } from "./run-store.mjs";
import { RUN247_DEFAULT_PORT, pidAlive, readRun247, spawnWatchdog, watchdogPid, writeRun247 } from "./run247.mjs";
import { runScannerJob, ScannerInputError } from "./scanner.mjs";
import { runProviderDiscovery, ProviderDiscoveryError } from "./provider-discovery.mjs";
import { runSystemScan } from "./system-scan.mjs";
import { registerNativeHelperHost, registerNativeBridgeHost, STORE_EXTENSION_ID } from "./native-host-register.mjs";
import { KEY_ENDPOINTS } from "../agent/trust5-keycheck.mjs";
import { listConnectTools, setupConnectTool } from "../tools/connect-tools.mjs";
import { createDesktop } from "./desktop/driver.mjs";
import { parseLocalCommand, validateAction } from "./desktop/opensky.mjs";
import { extensionIdForManifest } from "../tools/extension-id.mjs";

const ROOT_DIR = fileURLToPath(new URL("..", import.meta.url));

// The extension id the installed manifest will have, even before the extension
// pairs with this helper. Chrome allows native-host registration only for exact
// ids, so registering this id lets the Start router button wake this helper
// from a cold start.
function manifestExtensionId() {
  for (const rel of ["extension/manifest.json", "manifest.json"]) {
    try {
      const id = extensionIdForManifest(join(ROOT_DIR, rel));
      if (/^[a-p]{32}$/.test(id)) return id;
    } catch {
      /* try the next layout */
    }
  }
  return "";
}

// The catalog lives in the extension tree after install; use the repo copy in
// development and the bundled extension copy in the installed or portable app.
let catalogEntry = () => null;
for (const rel of ["../src/common/provider-catalog.js", "../extension/src/common/provider-catalog.js"]) {
  const url = new URL(rel, import.meta.url);
  if (!existsSync(fileURLToPath(url))) continue;
  try {
    const mod = await import(url.href);
    if (typeof mod.catalogEntry === "function") { catalogEntry = mod.catalogEntry; break; }
  } catch { /* catalog is optional */ }
}

// Chat-model helpers live with the other pure extension modules. Fall back to
// simple values when a minimal layout has no such file.
let chatModel = {
  isChatModel: (id) => Boolean(String(id || "").trim()),
  pickChatModel: (models, fallback = "") => String(fallback || (Array.isArray(models) && models[0]) || ""),
  chatModels: (models) => (Array.isArray(models) ? models : []).map((m) => String(m || "").trim()).filter(Boolean),
};
for (const rel of ["../src/common/chat-model.js", "../extension/src/common/chat-model.js"]) {
  const url = new URL(rel, import.meta.url);
  if (!existsSync(fileURLToPath(url))) continue;
  try {
    const mod = await import(url.href);
    if (typeof mod.isChatModel === "function" && typeof mod.pickChatModel === "function") {
      chatModel = { isChatModel: mod.isChatModel, pickChatModel: mod.pickChatModel, chatModels: mod.chatModels || chatModel.chatModels };
      break;
    }
  } catch { /* optional */ }
}

export const SERVICE_NAME = "trust5-service";
export const SERVICE_VERSION = "0.1.0";
const MAX_BODY = 2 * 1024 * 1024;
// The extension state backup can hold every saved chat, so it needs more room.
const EXTENSION_STATE_MAX_BODY = 24 * 1024 * 1024;

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function ensureToken(dataDir) {
  mkdirSync(dataDir, { recursive: true });
  const path = join(dataDir, "token.txt");
  if (existsSync(path)) return readFileSync(path, "utf8").trim();
  const token = randomBytes(32).toString("hex");
  writeFileSync(path, token, { mode: 0o600 });
  return token;
}

function tokenOk(given, expected) {
  if (typeof given !== "string" || !given) return false;
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

function send(res, status, body) {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(json),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(json);
}

async function readJson(req, maxBytes = MAX_BODY) {
  const chunks = [];
  let size = 0;
  const limit = Math.max(1, Number(maxBytes) || MAX_BODY);
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new HttpError(413, "too_large", "Request body is too large");
    chunks.push(c);
  }
  if (!size) return {};
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("not object");
    return v;
  } catch {
    throw new HttpError(400, "bad_json", "Request body must be a JSON object");
  }
}

export function createService({
  dataDir,
  token,
  quiet = true,
  scannerEndpoints = {},
  scannerDeps = {},
  providerEnv = process.env,
  discoveryEndpoints = null,
  systemScan = null,
  systemScanOptions = {},
  toolsApi = null,
  toolsRoot = ROOT_DIR,
  localAi = null,
  localAiKeys = null,
  localAiVaultSync = null,
  routerKeyImport = null,
  autoVault = false,
  machineKey = {},
  run247Deps = null,
  desktop = null,
} = {}) {
  const dir = dataDir || join(process.cwd(), ".service-data");
  const desktopApi = desktop || createDesktop();
  const connectTools = toolsApi || {
    list: (args) => listConnectTools(args),
    setup: (id, args) => setupConnectTool(id, args),
  };
  const authToken = token || ensureToken(dir);
  // Put back today's (or the newest) encrypted vault snapshot when vault.json
  // is missing, for example after a damaged or removed file.
  try { restoreVaultFromSnapshot(dir); } catch { /* best effort */ }
  const vault = new Vault(dir);
  const store = new Store(dir);
  // Durable chat runs: a run left "running" when the helper stopped did not
  // survive it, so mark it interrupted (resumable) on start.
  const runStore = new RunStore(dir);
  try { runStore.interruptRunning(); } catch { /* best effort */ }
  // Run 24/7: the helper owns a small watchdog that keeps the helper and, on
  // Windows, Chrome alive while the user has the switch on. Tests can inject
  // the spawn through run247Deps; TRUST5_NO_WATCHDOG=1 turns it off.
  const spawnWatchdogImpl =
    run247Deps && typeof run247Deps.spawnWatchdog === "function" ? run247Deps.spawnWatchdog : spawnWatchdog;
  let currentPort = 0;
  let watchdogResult = null;
  function ensureRun247Watchdog(enabled) {
    if (!enabled || process.env.TRUST5_NO_WATCHDOG === "1") {
      return watchdogResult || { started: false, running: watchdogPid(dir) > 0, pid: watchdogPid(dir) };
    }
    try {
      if (watchdogResult && watchdogResult.running && watchdogResult.pid && pidAlive(watchdogResult.pid)) return watchdogResult;
      watchdogResult = spawnWatchdogImpl({
        dataDir: dir,
        rootDir: ROOT_DIR,
        port: currentPort || Number(process.env.TRUST5_PORT || RUN247_DEFAULT_PORT),
      });
    } catch {
      watchdogResult = { started: false, running: false, pid: 0 };
    }
    return watchdogResult;
  }
  let vaultAuto = { enabled: !!autoVault, created: false, unlocked: false };
  let autoVaultPromise = null;
  // One shared vault for the desktop app and the extension. The random
  // passphrase is sealed with Windows DPAPI (or an owner-only key file on
  // other systems), so a fresh install works with no passphrase prompt.
  // This runs asynchronously so the helper answers /health right away.
  function enableAutoVault() {
    if (autoVaultPromise) return autoVaultPromise;
    vaultAuto = { ...vaultAuto, enabled: true };
    autoVaultPromise = autoUnlockVaultAsync(vault, dir, machineKey)
      .then((state) => {
        if (state && state.recovered && !quiet) {
          console.error("Trust5 vault: the old key could not be opened. The old vault files were backed up and a new vault was created.");
        }
        vaultAuto = { enabled: true, ...state };
        return vaultAuto;
      })
      .catch(() => { vaultAuto = { enabled: true, created: false, unlocked: !vault.locked }; return vaultAuto; });
    return autoVaultPromise;
  }
  if (autoVault) void enableAutoVault();

  // Bring keys added in the router dashboard (127.0.0.1:4000) into the shared
  // vault, so one encrypted vault holds every key. Never throws.
  async function pullRouterKeys() {
    if (!vault.exists || vault.locked) {
      return { ok: false, imported: 0, updated: 0, providers: [], skipped: "vault_locked" };
    }
    const importer = routerKeyImport || (async (opts) => {
      const mod = await import("./local-ai.mjs");
      return mod.importRouterKeysToVault(opts);
    });
    try {
      return await importer({ vault, env: providerEnv, catalogFor: catalogEntry });
    } catch {
      return { ok: false, imported: 0, updated: 0, providers: [], skipped: "import_failed" };
    }
  }

  // Send shared-vault keys back to the running local router. Best effort.
  async function pushVaultKeysToRouter() {
    if (!vault.exists || vault.locked) return null;
    const keySync = localAiVaultSync || (async (opts) => {
      const mod = await import("./local-ai.mjs");
      return mod.syncVaultKeysToRouter(opts);
    });
    try {
      return await keySync({ rootDir: toolsRoot, providers: vault.exportProviders(), env: providerEnv });
    } catch {
      return null;
    }
  }

  // Save working scanner keys into the shared vault. Existing keys are kept as
  // the primary key; new providers get their catalog endpoint and models.
  function saveWorkingToVault(working) {
    let saved = 0;
    let warning = "";
    for (const w of Array.isArray(working) ? working : []) {
      if (!w || !w.value) continue;
      const providerId = String(w.providerTested || (Array.isArray(w.providers) && w.providers[0]) || "").trim().toLowerCase();
      if (!providerId) continue;
      const entry = catalogEntry(providerId);
      const endpointUrl = (KEY_ENDPOINTS[providerId] && KEY_ENDPOINTS[providerId].url) || "";
      const fallbackBase = endpointUrl ? endpointUrl.replace(/\/(models|key|whoami-v2|account)(\?.*)?$/i, "") : "";
      const discovered = Array.isArray(w.models) ? w.models : [];
      const models = chatModel.chatModels(discovered);
      try {
        const existing = vault.getProviderSecret(providerId);
        // Keep a working chat model the user already has; replace a blank or
        // non-chat model (for example a text-to-speech model) with a chat one.
        const existingModel = existing && existing.model && chatModel.isChatModel(existing.model) ? existing.model : "";
        const chosenModel = existingModel || chatModel.pickChatModel(models, (entry && entry.defaultModel) || "");
        vault.upsertProvider({
          id: providerId,
          name: (entry && entry.name) || providerId,
          kind: (entry && entry.type) || "openai",
          baseUrl: (entry && entry.baseUrl) || fallbackBase,
          apiStyle: entry && entry.type === "anthropic" ? "anthropic" : "openai",
          model: chosenModel,
          models: models.length ? models : undefined,
          apiKey: existing && existing.apiKey ? undefined : w.value,
        });
        saved += 1;
      } catch (e) {
        if (e instanceof VaultError && e.code === "vault_locked") {
          warning = "The shared vault is locked. Unlock it to share keys with Trust5 Desktop.";
        } else {
          warning = "Some keys could not be saved to the shared vault.";
        }
      }
    }
    return { saved, warning };
  }

  // Only extension pages may call the scanner route from a browser. Echoing
  // the origin lets the options page read the JSON reply without opening the
  // route to normal websites.
  function extensionOrigin(req) {
    const origin = String((req.headers && req.headers.origin) || "");
    return /^(chrome-extension|moz-extension):\/\//.test(origin) ? origin : "";
  }

  async function route(method, pathname, query, req) {
    // ── scanner agent (keys on this PC and authorised SSH machines) ──
    if (method === "POST" && pathname === "/scanner/run") {
      const body = await readJson(req);
      try {
        const result = await runScannerJob(body, { endpoints: scannerEndpoints, ...scannerDeps });
        if (body.saveToVault === true && result.tested && Array.isArray(result.working) && result.working.length) {
          const saved = saveWorkingToVault(result.working);
          result.vaultSaved = saved.saved;
          if (saved.warning) result.warnings = [...(Array.isArray(result.warnings) ? result.warnings : []), saved.warning];
        } else if (body.saveToVault === true) {
          result.vaultSaved = 0;
        }
        // Keys that were saved now also go to the running local router. The
        // router encrypts them in its own config and tests them again. This is
        // best effort: a stopped router never fails the scan.
        if (body.saveToVault === true && body.saveToRouter !== false && result.tested && Array.isArray(result.working) && result.working.length) {
          try {
            const keySync = localAiKeys || (async (opts) => {
              const mod = await import("./local-ai.mjs");
              return mod.addWorkingKeysToRouter(opts);
            });
            const sync = await keySync({ rootDir: toolsRoot, working: result.working, env: providerEnv });
            if (sync && sync.ok) {
              result.routerAdded = Number(sync.added) || 0;
              if (Array.isArray(sync.providers) && sync.providers.length) result.routerProviders = sync.providers;
            } else if (sync && sync.skipped === "router-offline") {
              result.routerOffline = true;
            }
          } catch {
            /* router sync is best effort */
          }
        }
        return [200, result];
      } catch (e) {
        if (e instanceof ScannerInputError || e.status === 400) {
          throw new HttpError(400, "bad_request", String(e.message || "Invalid scan request"));
        }
        // Do not send raw errors to the browser: they can contain host names,
        // paths or credential fragments. Details stay in the local log.
        if (!quiet) console.error("scanner job failed:", e && e.message ? e.message : e);
        throw new HttpError(500, "scan_failed", "The scan failed. Check the local service log for details.");
      }
    }

    // ── local Free-LLM Router: start it on this PC and return its live key ──
    if (method === "POST" && pathname === "/local-ai/ensure") {
      const run = localAi || (async (opts) => {
        const mod = await import("./local-ai.mjs");
        return mod.ensureLocalRouter(opts);
      });
      try {
        const result = await run({ rootDir: toolsRoot, env: providerEnv });
        // Two-way key sync: first save keys added in the router dashboard into
        // the shared vault, then put the vault's keys back into the router. Best
        // effort: a locked vault or a stopped router never fails this route.
        const vaultImport = result && result.ok ? await pullRouterKeys() : null;
        const vaultSync = result && result.ok ? await pushVaultKeysToRouter() : null;
        return [200, {
          ...result,
          ...(vaultSync ? { vaultSync } : {}),
          ...(vaultImport ? { vaultImport } : {}),
        }];
      } catch {
        throw new HttpError(500, "local_ai_failed", "Could not start the local API. Run Start-Trust5.cmd on this PC, then try again.");
      }
    }

    // ── coding tools connected to the local Free-LLM Router ──
    if (method === "GET" && pathname === "/tools") {
      try { return [200, { ok: true, ...connectTools.list({ rootDir: toolsRoot }) }]; }
      catch (e) { throw new HttpError(500, "tools_failed", String(e.message || "Could not list tools")); }
    }
    if (method === "POST" && pathname === "/tools/setup") {
      const body = await readJson(req);
      if (!body.id) throw new HttpError(400, "bad_request", "Choose a tool first");
      try {
        const result = await connectTools.setup(String(body.id), { rootDir: toolsRoot, remove: !!body.remove, makeDefault: !!body.makeDefault });
        return [200, result];
      } catch (e) {
        throw new HttpError(400, "tools_setup_failed", String(e.message || "Could not change the tool config"));
      }
    }

    // ── provider credential discovery (service env + user-listed paths) ──
    if (method === "POST" && pathname === "/providers/discover") {
      const body = await readJson(req);
      try {
        const result = await runProviderDiscovery(body, {
          env: providerEnv,
          endpoints: discoveryEndpoints || scannerEndpoints,
          ...(scannerDeps.discoveryDeps || {}),
        });
        return [200, result];
      } catch (e) {
        if (e instanceof ProviderDiscoveryError || e.status === 400) {
          throw new HttpError(400, "bad_request", String(e.message || "Invalid discovery request"));
        }
        if (!quiet) console.error("provider discovery failed:", e && e.message ? e.message : e);
        throw new HttpError(500, "discovery_failed", "Provider discovery failed. Check the local service log for details.");
      }
    }

    // ── PC / Laptop System Scanner (read-only, this computer only) ──
    if ((method === "GET" || method === "POST") && pathname === "/system/scan") {
      try {
        const result = await runSystemScan({ ...systemScanOptions, scanner: systemScan || undefined });
        return [200, result];
      } catch (e) {
        if (!quiet) console.error("system scan failed:", e && e.message ? e.message : e);
        throw new HttpError(500, "scan_failed", "The PC scan failed. Check the local service log for details.");
      }
    }

    // ── vault ──
    if (method === "POST" && pathname === "/vault/create") {
      const { passphrase } = await readJson(req);
      if (vault.exists) throw new HttpError(409, "vault_exists", "A vault already exists");
      vault.create(passphrase);
      return [201, { created: true, locked: false }];
    }
    if (method === "POST" && pathname === "/vault/unlock") {
      const { passphrase } = await readJson(req);
      vault.unlock(passphrase);
      return [200, { locked: false }];
    }
    if (method === "POST" && pathname === "/vault/lock") {
      vault.lock();
      return [200, { locked: true }];
    }
    if (method === "GET" && pathname === "/vault/status") {
      return [200, { exists: vault.exists, locked: vault.locked }];
    }
    if (method === "POST" && pathname === "/vault/sync-router") {
      // Two-way key sync on demand: router -> shared vault, then vault -> router.
      const vaultImport = await pullRouterKeys();
      const vaultSync = await pushVaultKeysToRouter();
      return [200, { ok: true, vaultImport, vaultSync }];
    }

    // ── providers (encrypted vault) ──
    // Full provider records for the local native bridge only. The route still
    // needs the bearer token, and the token never leaves this computer.
    if (method === "GET" && pathname === "/bridge/providers") {
      return [200, { ok: true, providers: vault.exportProviders(), vault: { exists: vault.exists, locked: vault.locked } }];
    }
    if (method === "GET" && pathname === "/providers") {
      return [200, { providers: vault.listProviders() }];
    }
    if (method === "POST" && pathname === "/providers") {
      const body = await readJson(req);
      return [200, { provider: vault.upsertProvider(body) }];
    }
    if (method === "DELETE" && pathname.startsWith("/providers/")) {
      const id = decodeURIComponent(pathname.slice("/providers/".length));
      if (!vault.removeProvider(id)) throw new HttpError(404, "not_found", "Provider not found");
      return [200, { removed: id }];
    }

    // ── vault settings ──
    if (method === "GET" && pathname === "/vault/settings") {
      return [200, { settings: vault.listSettings() }];
    }
    if (method === "PUT" && pathname === "/vault/settings") {
      const { key, value } = await readJson(req);
      return [200, { key, value: vault.setSetting(key, value) }];
    }

    // ── projects ──
    if (method === "GET" && pathname === "/projects") {
      return [200, { projects: store.listProjects() }];
    }
    if (method === "POST" && pathname === "/projects") {
      return [201, { project: store.createProject(await readJson(req)) }];
    }
    const projectMatch = pathname.match(/^\/projects\/([^/]+)$/);
    if (projectMatch) {
      const id = decodeURIComponent(projectMatch[1]);
      if (method === "GET") {
        const p = store.getProject(id);
        if (!p) throw new HttpError(404, "not_found", "Project not found");
        return [200, { project: p }];
      }
      if (method === "PATCH") {
        const p = store.updateProject(id, await readJson(req));
        if (!p) throw new HttpError(404, "not_found", "Project not found");
        return [200, { project: p }];
      }
      if (method === "DELETE") {
        if (!store.deleteProject(id)) throw new HttpError(404, "not_found", "Project not found");
        return [200, { removed: id }];
      }
    }

    // ── memories ──
    if (method === "GET" && pathname === "/memories") {
      return [200, { memories: store.listMemories(query.get("projectId") || "") }];
    }
    if (method === "POST" && pathname === "/memories") {
      return [201, { memory: store.addMemory(await readJson(req)) }];
    }
    if (method === "DELETE" && pathname.startsWith("/memories/")) {
      const id = decodeURIComponent(pathname.slice("/memories/".length));
      if (!store.deleteMemory(id)) throw new HttpError(404, "not_found", "Memory not found");
      return [200, { removed: id }];
    }

    // ── tasks (engineer queue) ──
    if (method === "GET" && pathname === "/tasks") {
      return [200, { tasks: store.listTasks({ status: query.get("status") || "", limit: query.get("limit") || 100 }) }];
    }
    if (method === "POST" && pathname === "/tasks") {
      return [201, { task: store.enqueueTask(await readJson(req)) }];
    }
    if (method === "POST" && pathname === "/tasks/claim") {
      const { taskId = "", worker = "" } = await readJson(req);
      const task = store.claimTask({ taskId, worker });
      if (!task) return [200, { task: null }];
      return [200, { task }];
    }
    const taskMatch = pathname.match(/^\/tasks\/([^/]+)(?:\/(progress|complete|fail|cancel))?$/);
    if (taskMatch) {
      const id = decodeURIComponent(taskMatch[1]);
      const action = taskMatch[2] || "";
      if (method === "GET" && !action) {
        const t = store.getTask(id);
        if (!t) throw new HttpError(404, "not_found", "Task not found");
        return [200, { task: t }];
      }
      if (method === "POST" && action === "progress") {
        const { text } = await readJson(req);
        const t = store.updateTaskProgress(id, text);
        if (!t) throw new HttpError(404, "not_found", "Task not found");
        return [200, { task: t }];
      }
      if (method === "POST" && action === "complete") {
        const { result = "" } = await readJson(req);
        const t = store.finishTask(id, { status: "done", result });
        if (!t) throw new HttpError(404, "not_found", "Task not found");
        return [200, { task: t }];
      }
      if (method === "POST" && action === "fail") {
        const { error = "" } = await readJson(req);
        const t = store.finishTask(id, { status: "failed", error });
        if (!t) throw new HttpError(404, "not_found", "Task not found");
        return [200, { task: t }];
      }
      if (method === "POST" && action === "cancel") {
        const t = store.cancelTask(id);
        if (!t) throw new HttpError(404, "not_found", "Task not found");
        return [200, { task: t }];
      }
    }

    // ── desktop control (adapted from Opensky, MIT) ──
    if (method === "GET" && pathname === "/desktop/status") {
      try {
        return [200, { ok: true, ...(await desktopApi.status()) }];
      } catch (e) {
        return [200, { ok: false, supported: false, error: String((e && e.message) || "Could not check desktop control.").slice(0, 200) }];
      }
    }
    if (method === "GET" && pathname === "/desktop/windows") {
      const result = await desktopApi.windows();
      return [200, result];
    }
    if (method === "POST" && pathname === "/desktop/capture") {
      const body = await readJson(req);
      const result = await desktopApi.capture({ maxWidth: body.maxWidth });
      return [200, result];
    }
    if (method === "POST" && pathname === "/desktop/action") {
      const body = await readJson(req);
      const check = validateAction(body.action);
      if (!check.ok) throw new HttpError(400, "bad_request", check.error);
      const result = await desktopApi.act(check.action);
      return [200, result];
    }
    if (method === "POST" && pathname === "/desktop/command") {
      const body = await readJson(req);
      const text = String(body.text == null ? "" : body.text).slice(0, 2020);
      const action = parseLocalCommand(text);
      if (!action) {
        return [200, {
          ok: false,
          error: "I don't know that desktop command. Try scroll down, open notepad, open downloads, press ctrl+c, or type hello.",
        }];
      }
      const result = await desktopApi.act(action);
      return [200, { ...result, action }];
    }

    // ── chat runs (durable task runner) ──
    if (method === "POST" && pathname === "/runs") {
      const run = runStore.create(await readJson(req));
      return [201, { run: summarizeRun(run) }];
    }
    if (method === "GET" && pathname === "/runs") {
      return [200, { runs: runStore.summaries() }];
    }
    if (method === "GET" && pathname === "/runs/active") {
      const run = runStore.resumable();
      return [200, { run: run || null }];
    }
    const runMatch = pathname.match(/^\/runs\/([^/]+)(?:\/(step|finish|resume))?$/);
    if (runMatch) {
      const id = decodeURIComponent(runMatch[1]);
      const action = runMatch[2] || "";
      if (method === "GET" && !action) {
        const run = runStore.get(id);
        if (!run) throw new HttpError(404, "not_found", "Run not found");
        return [200, { run }];
      }
      if (method === "POST" && action === "step") {
        const run = runStore.checkpoint(id, await readJson(req));
        if (!run) throw new HttpError(404, "not_found", "Run not found");
        return [200, { run: summarizeRun(run), budget: { exceeded: budgetExceeded(run.budget, Date.now(), run.createdAt) } }];
      }
      if (method === "POST" && action === "finish") {
        const run = runStore.finish(id, await readJson(req));
        if (!run) throw new HttpError(404, "not_found", "Run not found");
        return [200, { run: summarizeRun(run) }];
      }
      if (method === "POST" && action === "resume") {
        const run = runStore.resume(id);
        if (!run) throw new HttpError(404, "not_found", "Run not found");
        return [200, { run }];
      }
    }

    // ── run 24/7 (helper watchdog) ──
    if (method === "GET" && pathname === "/run247") {
      const state = readRun247(dir);
      return [
        200,
        {
          run247: { ...state, watchdogPid: watchdogPid(dir) },
          platform: process.platform,
          chromeAutoStart: process.platform === "win32",
        },
      ];
    }
    if (method === "POST" && pathname === "/run247") {
      const body = await readJson(req);
      const state = writeRun247(dir, {
        enabled: body.enabled === true,
        port: currentPort || Number(process.env.TRUST5_PORT || RUN247_DEFAULT_PORT),
      });
      const watchdog = ensureRun247Watchdog(state.enabled);
      return [200, { run247: state, watchdog, platform: process.platform, chromeAutoStart: process.platform === "win32" }];
    }

    // ── extension state backup (chats, settings, keys; encrypted in the vault) ──
    if (method === "GET" && pathname === "/extension-state") {
      const saved = vault.getExtensionState();
      if (!saved) return [200, { exists: false, savedAt: 0, keys: 0, data: {} }];
      return [200, { exists: true, savedAt: saved.savedAt, keys: saved.keys, data: saved.data }];
    }
    if (method === "POST" && pathname === "/extension-state") {
      const body = await readJson(req, EXTENSION_STATE_MAX_BODY);
      const meta = vault.setExtensionState(body.data);
      return [200, { ok: true, ...meta }];
    }

    // ── backup ──
    if (method === "POST" && pathname === "/backup/export") {
      const { passphrase } = await readJson(req);
      const bundle = {
        format: "trust5.bundle.v1",
        exportedAt: Date.now(),
        vault: vault.snapshot(),
        store: store.exportAll(),
      };
      return [200, { backup: encryptBundle(bundle, passphrase) }];
    }
    if (method === "POST" && pathname === "/backup/restore") {
      const { backup, passphrase } = await readJson(req);
      const bundle = decryptBundle(backup, passphrase);
      if (!bundle || bundle.format !== "trust5.bundle.v1") throw new HttpError(400, "bad_backup", "Backup has the wrong format");
      vault.restore(bundle.vault);
      const counts = store.importAll(bundle.store || {});
      return [200, { restored: true, ...counts }];
    }

    throw new HttpError(404, "not_found", `No route for ${method} ${pathname}`);
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      const method = req.method || "GET";
      const origin = extensionOrigin(req);
      if (url.pathname === "/scanner/run" || url.pathname === "/providers/discover" || url.pathname === "/system/scan" || url.pathname === "/tools" || url.pathname === "/tools/setup" || url.pathname === "/local-ai/ensure" || url.pathname === "/desktop/status" || url.pathname === "/desktop/windows" || url.pathname === "/desktop/capture" || url.pathname === "/desktop/action" || url.pathname === "/desktop/command") {
        if (origin) {
          res.setHeader("access-control-allow-origin", origin);
          res.setHeader("vary", "Origin");
        }
        // Browser preflight. Answer before the bearer check; the real request
        // still needs the token.
        if (method === "OPTIONS") {
          if (origin) {
            res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
            res.setHeader("access-control-allow-headers", "authorization, content-type");
            res.setHeader("access-control-max-age", "600");
          } else {
            res.setHeader("vary", "Origin");
          }
          res.writeHead(204);
          res.end();
          return;
        }
      }
      if (method === "GET" && url.pathname === "/health") {
        return send(res, 200, {
          ok: true, service: SERVICE_NAME, version: SERVICE_VERSION,
          vault: { exists: vault.exists, locked: vault.locked },
          autoVault: vaultAuto.enabled,
          scanner: true,
          providerDiscovery: true,
          systemScan: true,
          desktop: true,
        });
      }
      // Local helper pairing. Only a loopback Host with the extension's
      // custom header gets the token. No CORS header is sent, so a website
      // cannot read this reply (the custom header would need a preflight that
      // this server does not allow). Local programs can already read token.txt.
      if (method === "GET" && url.pathname === "/pair") {
        const host = String(req.headers.host || "").toLowerCase();
        const hostName = host.replace(/:\d+$/, "");
        const pairHeader = String(req.headers["x-trust5-pair"] || "");
        if (!["127.0.0.1", "localhost", "[::1]"].includes(hostName) || pairHeader !== "1") {
          return send(res, 403, { error: { code: "pair_forbidden", message: "Pairing is only for the Trust5 extension on this PC" } });
        }
        // Remember the extension id (not a secret). The Windows launcher uses
        // it to open Trust5 directly and start a scan after the helper starts.
        const extId = String(req.headers["x-trust5-extension-id"] || "");
        if (/^[a-p]{32}$/.test(extId)) {
          try {
            writeFileSync(join(dir, "extension-id.txt"), extId, { mode: 0o600 });
          } catch {
            /* pairing still works if the id cannot be saved */
          }
          // Let this extension start the helper from a Scan click later, even
          // when the helper is not running. Per-user registry, no admin rights.
          registerNativeHelperHost({ extensionId: extId, extensionIds: [STORE_EXTENSION_ID], dataDir: dir, rootDir: ROOT_DIR });
          registerNativeBridgeHost({ extensionId: extId, extensionIds: [STORE_EXTENSION_ID], dataDir: dir, rootDir: ROOT_DIR });
        }
        const addr = server.address();
        const port = addr && addr.port ? addr.port : 47800;
        return send(res, 200, {
          ok: true,
          service: SERVICE_NAME,
          version: SERVICE_VERSION,
          baseUrl: `http://127.0.0.1:${port}`,
          token: authToken,
        });
      }
      const header = req.headers.authorization || "";
      const given = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
      if (!tokenOk(given, authToken)) {
        return send(res, 401, { error: { code: "unauthorized", message: "Missing or wrong bearer token" } });
      }
      const [status, body] = await route(method, url.pathname, url.searchParams, req);
      return send(res, status, body);
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, { error: { code: e.code, message: e.message } });
      if (e instanceof VaultError) {
        const status = e.code === "vault_locked" ? 423 : e.code === "bad_key" ? 401 : e.code === "vault_exists" ? 409 : 400;
        return send(res, status, { error: { code: e.code, message: e.message } });
      }
      if (e instanceof StoreError) {
        const status = e.code === "not_queued" ? 409 : e.code === "not_found" ? 404 : 400;
        return send(res, status, { error: { code: e.code, message: e.message } });
      }
      if (e instanceof RunStoreError) {
        const status = e.code === "bad_id" ? 400 : 409;
        return send(res, status, { error: { code: e.code, message: e.message } });
      }
      if (!quiet) console.error(e);
      return send(res, 500, { error: { code: "internal", message: "Internal service error" } });
    }
  });

  function listen(port = 0, host = "127.0.0.1") {
    return new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => {
        const addr = server.address();
        currentPort = addr.port;
        // A reboot or update starts the helper again: bring the 24/7 watchdog
        // back if the user left the switch on.
        try {
          if (readRun247(dir).enabled) ensureRun247Watchdog(true);
        } catch {
          /* best effort */
        }
        resolve({ port: addr.port, host: addr.address, url: `http://${addr.address}:${addr.port}` });
      });
    });
  }

  async function close() {
    await new Promise((r) => server.close(r));
    store.close();
  }

  return {
    server, listen, close, vault, store, runStore, token: authToken, dataDir: dir, enableAutoVault,
    pullRouterKeys, pushVaultKeysToRouter,
  };
}

// ── CLI entry point ───────────────────────────────────────────────────────

function isMainModule(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    const a = realpathSync(fileURLToPath(metaUrl));
    const b = realpathSync(resolve(process.argv[1]));
    return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
}

if (isMainModule(import.meta.url)) {
  try {
    const port = Number(process.env.TRUST5_PORT || 47800);
    // One stable data folder outside the install folder, so updates never
    // lose the vault. An older <install>/.service-data vault is copied over
    // the first time.
    const dataDir = resolveDataDir({ rootDir: ROOT_DIR });
    const token = process.env.TRUST5_SERVICE_TOKEN || "";
    const app = createService({ dataDir, token, quiet: false, autoVault: false });
    // Authenticate the shared vault in the background. Windows PowerShell /
    // DPAPI can be slow on the first run; health must not wait for it.
    if (process.env.TRUST5_NO_AUTO_VAULT !== "1") void app.enableAutoVault();
    // Register the native hosts on start too, so the extension can wake the
    // helper from a cold start and use the shared vault before /pair. Include
    // the installed manifest id, so this works even before the first pairing.
    try {
      let savedId = "";
      try { savedId = readFileSync(join(app.dataDir, "extension-id.txt"), "utf8").trim(); } catch { /* not paired yet */ }
      const ids = [];
      for (const id of [savedId, STORE_EXTENSION_ID, manifestExtensionId()]) {
        if (/^[a-p]{32}$/.test(id) && !ids.includes(id)) ids.push(id);
      }
      if (ids.length) {
        const [first, ...rest] = ids;
        registerNativeHelperHost({ extensionId: first, extensionIds: rest, dataDir: app.dataDir, rootDir: ROOT_DIR });
        registerNativeBridgeHost({ extensionId: first, extensionIds: rest, dataDir: app.dataDir, rootDir: ROOT_DIR });
      }
    } catch {
      /* native host registration is best effort */
    }
    const info = await app.listen(port, "127.0.0.1");
    console.log(`Trust5 service v${SERVICE_VERSION} on ${info.url}`);
    console.log(`Data folder: ${app.dataDir}`);
    console.log(`Token file:  ${join(app.dataDir, "token.txt")}`);
    console.log("Keep this window open. Trust5 in Chrome connects by itself.");
    // Pick up keys added in the router dashboard without waiting for the next
    // extension start: check the router config file every minute and copy new
    // keys into the shared vault. Only reads when the file changed.
    const routerCfgFile = join(process.env.FREE_LLM_HOME || join(homedir(), ".free-llm"), "config.json");
    let lastRouterMtime = 0;
    const pullRouterChanges = async () => {
      try {
        const st = statSync(routerCfgFile);
        if (!st.mtimeMs || st.mtimeMs === lastRouterMtime) return;
        lastRouterMtime = st.mtimeMs;
        const res = await app.pullRouterKeys();
        if (res && (res.imported > 0 || res.updated > 0)) {
          console.log(`Router keys saved to the shared vault: ${res.imported} new, ${res.updated} updated.`);
        }
      } catch {
        /* router not set up yet */
      }
    };
    const routerTimer = setInterval(() => { void pullRouterChanges(); }, 60_000);
    if (typeof routerTimer.unref === "function") routerTimer.unref();
    setTimeout(() => { void pullRouterChanges(); }, 3000);
    const stop = async () => { await app.close(); process.exit(0); };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  } catch (e) {
    console.error("Trust5 service failed to start:", e && e.stack ? e.stack : e);
    process.exitCode = 1;
  }
}
