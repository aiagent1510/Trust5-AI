#!/usr/bin/env node
// Trust5 native messaging bridge (host name: co.uk.trustfive.bridge).
//
// Chrome starts this stdio host when the Trust5 extension calls connectNative.
// It is the middle layer between the extension, the shared encrypted vault and
// the local helper (service/server.mjs):
//   - getProviders / saveProvider / removeProvider read and write the shared vault
//   - scan runs the local scanner and saves working keys to the shared vault
//   - status / vaultStatus report the helper and vault state
//
// The bridge never prints secrets. Stdout is used only for native messaging
// frames. Logs go to <dataDir>/bridge.log. All vault access goes through the
// loopback helper with its bearer token, so the vault has one writer.

import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { resolveDataDir } from "./data-dir.mjs";

export const BRIDGE_SERVICE_NAME = "trustfive-bridge";
export const BRIDGE_VERSION = "1.0.0";

const here = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(process.env.TRUST5_ROOT || dirname(here));
const port = Number(process.env.TRUST5_PORT || 47800);
const dataDir = resolveDataDir({ rootDir });
const helperUrl = `http://127.0.0.1:${port}`;
const MAX_FRAME = 4 * 1024 * 1024;

let helperChildPid = 0;

function log(line) {
  try {
    mkdirSync(dataDir, { recursive: true });
    appendFileSync(join(dataDir, "bridge.log"), `${new Date().toISOString()} bridge: ${String(line).replace(/\s+/g, " ").slice(0, 300)}\n`);
  } catch { /* logging is best effort */ }
}

function readToken() {
  try { return readFileSync(join(dataDir, "token.txt"), "utf8").trim(); } catch { return ""; }
}

async function fetchJson(url, { method = "GET", headers = {}, body, timeoutMs = 2500 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch { /* ignore */ } }, Math.max(200, Number(timeoutMs) || 2500));
  try {
    const res = await fetch(url, {
      method,
      headers: { accept: "application/json", ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: "no-store",
      signal: ctrl.signal,
    });
    let json = null;
    try { json = await res.json(); } catch { /* empty reply */ }
    return { ok: res.ok, status: res.status, body: json || {} };
  } catch {
    return { ok: false, status: 0, body: {} };
  } finally {
    clearTimeout(timer);
  }
}

export async function helperHealthy(timeoutMs = 1500) {
  const res = await fetchJson(`${helperUrl}/health`, { timeoutMs });
  return !!(res.ok && res.body && res.body.ok === true && res.body.service === "trust5-service");
}

/** Start service/server.mjs if it is not healthy. Detached, no console window. */
async function ensureHelper() {
  if (await helperHealthy()) return true;
  if (process.env.TRUST5_BRIDGE_NO_SPAWN === "1") return false;
  try {
    const child = spawn(process.execPath, [join(here, "server.mjs")], {
      cwd: rootDir,
      env: { ...process.env, TRUST5_PORT: String(port), TRUST5_DATA_DIR: dataDir },
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    helperChildPid = child.pid || 0;
    child.on("error", (e) => log(`helper spawn error: ${e && e.message ? e.message : e}`));
    child.unref();
  } catch (e) {
    log(`could not start helper: ${e && e.message ? e.message : e}`);
    return false;
  }
  const deadline = Date.now() + 9000;
  while (Date.now() < deadline) {
    if (await helperHealthy(800)) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  log("helper did not become healthy within 9 seconds");
  return false;
}

/** Authenticated request to the loopback helper. Never returns the token. */
async function helperRequest(path, { method = "GET", body, timeoutMs = 20000 } = {}) {
  const token = readToken();
  if (!token) return { ok: false, status: 0, error: "The Trust5 helper has not written its local token yet." };
  const res = await fetchJson(`${helperUrl}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}` },
    body,
    timeoutMs,
  });
  if (res.status === 0) return { ok: false, status: 0, error: "Could not reach the Trust5 helper." };
  if (!res.ok) {
    const code = res.body && res.body.error && res.body.error.code ? res.body.error.code : "";
    const message = res.body && res.body.error && res.body.error.message ? res.body.error.message : "";
    return { ok: false, status: res.status, code, body: res.body, error: message || `The helper returned HTTP ${res.status}.` };
  }
  return { ok: true, status: res.status, body: res.body };
}

function cleanProvider(input) {
  const src = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const out = {};
  for (const key of ["id", "name", "kind", "baseUrl", "apiStyle", "model", "models", "apiKey", "notes"]) {
    if (src[key] !== undefined) out[key] = src[key];
  }
  return out;
}

function vaultSummary(health) {
  const v = health && health.vault ? health.vault : {};
  return { exists: !!v.exists, locked: v.locked !== false };
}

/**
 * Handle one decoded bridge request. All IO is injectable so tests can run
 * the protocol without a child process.
 */
export async function handleBridgeMessage(message, deps = {}) {
  const msg = message && typeof message === "object" && !Array.isArray(message) ? message : {};
  const type = String(msg.type || "").trim();
  const ensure = deps.ensureHelper || ensureHelper;
  const call = deps.helperRequest || helperRequest;
  const healthFn = deps.helperHealth || helperHealthy;

  if (type === "ping") {
    const up = await healthFn(1500);
    return { id: msg.id, ok: true, service: BRIDGE_SERVICE_NAME, version: BRIDGE_VERSION, native: true, helper: up };
  }
  if (type === "status" || type === "vaultStatus") {
    const up = await ensure();
    if (!up) return { id: msg.id, ok: false, service: BRIDGE_SERVICE_NAME, helper: false, error: "The Trust5 helper did not start. Run Install-Trust5.cmd once." };
    const h = (await call("/health")).body || {};
    return {
      id: msg.id,
      ok: true,
      service: BRIDGE_SERVICE_NAME,
      version: BRIDGE_VERSION,
      native: true,
      helper: true,
      helperVersion: h.version || "",
      vault: vaultSummary(h),
    };
  }
  if (type === "getProviders") {
    if (!(await ensure())) return { id: msg.id, ok: false, helper: false, error: "The Trust5 helper did not start. Run Install-Trust5.cmd once." };
    const res = await call("/bridge/providers");
    if (!res.ok) {
      if (res.status === 423 || res.code === "vault_locked") {
        return { id: msg.id, ok: false, locked: true, vault: { exists: true, locked: true }, error: "The shared Trust5 vault is locked. Unlock it to share providers." };
      }
      return { id: msg.id, ok: false, error: res.error || "Could not read the shared vault." };
    }
    const providers = Array.isArray(res.body.providers) ? res.body.providers : [];
    return { id: msg.id, ok: true, providers, count: providers.length, vault: res.body.vault || { exists: true, locked: false } };
  }
  if (type === "saveProvider" || type === "putProvider") {
    if (!(await ensure())) return { id: msg.id, ok: false, helper: false, error: "The Trust5 helper did not start. Run Install-Trust5.cmd once." };
    const provider = cleanProvider(msg.provider);
    if (!provider.id && !provider.name) return { id: msg.id, ok: false, error: "A provider needs an id or name." };
    const res = await call("/providers", { method: "POST", body: provider });
    if (!res.ok) {
      if (res.status === 423 || res.code === "vault_locked") return { id: msg.id, ok: false, locked: true, error: "The shared Trust5 vault is locked." };
      return { id: msg.id, ok: false, error: res.error || "The provider could not be saved." };
    }
    return { id: msg.id, ok: true, provider: res.body.provider || null };
  }
  if (type === "removeProvider") {
    if (!(await ensure())) return { id: msg.id, ok: false, helper: false, error: "The Trust5 helper did not start. Run Install-Trust5.cmd once." };
    const providerId = String(msg.providerId || "").trim();
    if (!providerId) return { id: msg.id, ok: false, error: "A provider id is needed." };
    const res = await call(`/providers/${encodeURIComponent(providerId)}`, { method: "DELETE" });
    if (!res.ok) return { id: msg.id, ok: false, error: res.error || "The provider could not be removed." };
    return { id: msg.id, ok: true, removed: res.body.removed || providerId };
  }
  if (type === "scan") {
    if (!(await ensure())) return { id: msg.id, ok: false, helper: false, error: "The Trust5 helper did not start. Run Install-Trust5.cmd once." };
    const input = msg.input && typeof msg.input === "object" && !Array.isArray(msg.input) ? msg.input : {};
    const body = { ...input, saveToVault: msg.saveToVault !== false };
    const res = await call("/scanner/run", { method: "POST", body, timeoutMs: 310000 });
    if (!res.ok) return { id: msg.id, ok: false, error: res.error || "The scan failed." };
    return { id: msg.id, ...res.body };
  }
  // ── run 24/7 (helper watchdog that keeps the helper and Chrome alive) ──
  if (type === "setRun247") {
    if (!(await ensure())) return { id: msg.id, ok: false, helper: false, error: "The Trust5 helper did not start. Run Install-Trust5.cmd once." };
    const res = await call("/run247", { method: "POST", body: { enabled: msg.enabled === true } });
    if (!res.ok) return { id: msg.id, ok: false, error: res.error || "The 24/7 setting could not be saved." };
    return { id: msg.id, ok: true, ...res.body };
  }
  if (type === "getRun247") {
    if (!(await ensure())) return { id: msg.id, ok: false, helper: false, error: "The Trust5 helper did not start. Run Install-Trust5.cmd once." };
    const res = await call("/run247");
    if (!res.ok) return { id: msg.id, ok: false, error: res.error || "The 24/7 state could not be read." };
    return { id: msg.id, ok: true, ...res.body };
  }

  // ── durable chat runs (helper-side checkpoints and outcome log) ──
  if (type === "saveRun") {
    if (!(await ensure())) return { id: msg.id, ok: false, helper: false, error: "The Trust5 helper did not start. Run Install-Trust5.cmd once." };
    const res = await call("/runs", { method: "POST", body: msg.run && typeof msg.run === "object" ? msg.run : {} });
    if (!res.ok) return { id: msg.id, ok: false, error: res.error || "The run could not be saved." };
    return { id: msg.id, ok: true, run: res.body.run || null };
  }
  if (type === "runStep") {
    const id = String(msg.runId || "").trim();
    if (!id) return { id: msg.id, ok: false, error: "A run id is needed." };
    if (!(await ensure())) return { id: msg.id, ok: false, helper: false, error: "The Trust5 helper did not start. Run Install-Trust5.cmd once." };
    const res = await call(`/runs/${encodeURIComponent(id)}/step`, { method: "POST", body: msg.step && typeof msg.step === "object" ? msg.step : {} });
    if (!res.ok) return { id: msg.id, ok: false, error: res.error || "The checkpoint could not be saved." };
    return { id: msg.id, ok: true, run: res.body.run || null, budget: res.body.budget || null };
  }
  if (type === "finishRun") {
    const id = String(msg.runId || "").trim();
    if (!id) return { id: msg.id, ok: false, error: "A run id is needed." };
    if (!(await ensure())) return { id: msg.id, ok: false, helper: false, error: "The Trust5 helper did not start. Run Install-Trust5.cmd once." };
    const res = await call(`/runs/${encodeURIComponent(id)}/finish`, { method: "POST", body: msg.finish && typeof msg.finish === "object" ? msg.finish : {} });
    if (!res.ok) return { id: msg.id, ok: false, error: res.error || "The run could not be finished." };
    return { id: msg.id, ok: true, run: res.body.run || null };
  }
  if (type === "resumableRun") {
    if (!(await ensure())) return { id: msg.id, ok: false, helper: false, error: "The Trust5 helper did not start. Run Install-Trust5.cmd once." };
    const res = await call("/runs/active");
    if (!res.ok) return { id: msg.id, ok: false, error: res.error || "Could not read the run checkpoint." };
    return { id: msg.id, ok: true, run: res.body.run || null };
  }
  if (type === "resumeRun") {
    const id = String(msg.runId || "").trim();
    if (!id) return { id: msg.id, ok: false, error: "A run id is needed." };
    if (!(await ensure())) return { id: msg.id, ok: false, helper: false, error: "The Trust5 helper did not start. Run Install-Trust5.cmd once." };
    const res = await call(`/runs/${encodeURIComponent(id)}/resume`, { method: "POST", body: {} });
    if (!res.ok) return { id: msg.id, ok: false, error: res.error || "The run could not be resumed." };
    return { id: msg.id, ok: true, run: res.body.run || null };
  }
  if (type === "listRuns") {
    if (!(await ensure())) return { id: msg.id, ok: false, helper: false, error: "The Trust5 helper did not start. Run Install-Trust5.cmd once." };
    const res = await call("/runs");
    if (!res.ok) return { id: msg.id, ok: false, error: res.error || "Could not list the runs." };
    return { id: msg.id, ok: true, runs: Array.isArray(res.body.runs) ? res.body.runs : [] };
  }
  if (type === "unlockVault") {
    if (!(await ensure())) return { id: msg.id, ok: false, helper: false, error: "The Trust5 helper did not start. Run Install-Trust5.cmd once." };
    const passphrase = typeof msg.passphrase === "string" ? msg.passphrase : "";
    if (passphrase.length < 8) return { id: msg.id, ok: false, error: "The vault passphrase needs at least 8 characters." };
    const res = await call("/vault/unlock", { method: "POST", body: { passphrase } });
    if (!res.ok) return { id: msg.id, ok: false, error: res.status === 401 ? "Wrong vault passphrase." : (res.error || "The vault could not be unlocked.") };
    return { id: msg.id, ok: true, vault: { exists: true, locked: false } };
  }
  if (type === "lockVault") {
    if (!(await ensure())) return { id: msg.id, ok: false, helper: false, error: "The Trust5 helper did not start. Run Install-Trust5.cmd once." };
    const res = await call("/vault/lock", { method: "POST", body: {} });
    if (!res.ok) return { id: msg.id, ok: false, error: res.error || "The vault could not be locked." };
    return { id: msg.id, ok: true, vault: { exists: true, locked: true } };
  }
  return { id: msg.id, ok: false, error: `Unknown bridge request type: ${type.slice(0, 40) || "(empty)"}.` };
}

function writeFrame(payload) {
  const data = Buffer.from(JSON.stringify(payload));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(data.length, 0);
  try { process.stdout.write(Buffer.concat([header, data])); } catch { /* Chrome closed the port */ }
}

function startBridge() {
  let buffer = Buffer.alloc(0);
  let chain = Promise.resolve();
  const handle = (msg) => {
    chain = chain.then(async () => {
      let reply;
      try {
        reply = await handleBridgeMessage(msg);
      } catch (e) {
        log(`handler error: ${e && e.message ? e.message : e}`);
        reply = { id: msg && msg.id, ok: false, error: "The Trust5 bridge could not complete the request." };
      }
      writeFrame(reply);
    });
  };
  process.stdin.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const len = buffer.readUInt32LE(0);
      if (len <= 0 || len > MAX_FRAME) {
        log("bad frame length");
        writeFrame({ ok: false, error: "The bridge request is too large." });
        buffer = Buffer.alloc(0);
        return;
      }
      if (buffer.length < 4 + len) break;
      const raw = buffer.subarray(4, 4 + len).toString("utf8");
      buffer = buffer.subarray(4 + len);
      let msg;
      try { msg = JSON.parse(raw); } catch {
        writeFrame({ ok: false, error: "Bad JSON request." });
        continue;
      }
      handle(msg);
    }
  });
  process.stdin.on("end", () => {
    chain.finally(() => process.exit(0));
  });
  process.stdin.on("error", () => {
    chain.finally(() => process.exit(0));
  });
  process.stdin.resume();
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) startBridge();
