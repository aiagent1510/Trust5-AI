#!/usr/bin/env node
// Trust5 startup wrapper: one path that starts the local helper and the
// Companion, creates the Companion's local pairing secret if it is missing,
// and verifies both health endpoints before it reports success.
//
// The wrapper never prints the pairing secret or helper token. Logs go to
// .service-data/startup.log (Windows hidden launcher redirects stdout there).

import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { resolveDataDir } from "./data-dir.mjs";

const defaultRoot = dirname(dirname(fileURLToPath(import.meta.url)));

function isExtensionId(value) {
  return /^[a-p]{32}$/.test(String(value || ""));
}

async function fetchJson(fetchImpl, url, timeoutMs = 1500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch { /* ignore */ } }, timeoutMs);
  try {
    const res = await fetchImpl(url, { cache: "no-store", signal: ctrl.signal });
    if (!res || !res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function ensureCompanionSecret({ dataDir, generate = () => randomBytes(32).toString("hex") } = {}) {
  if (!dataDir) throw new Error("Companion data folder is missing.");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const filePath = join(dataDir, "pairing-secret.txt");
  try {
    const saved = readFileSync(filePath, "utf8").trim();
    if (saved.length >= 32) return { token: saved, filePath, created: false };
  } catch {
    /* create below */
  }
  const token = generate();
  writeFileSync(filePath, token, { mode: 0o600 });
  return { token, filePath, created: true };
}

async function helperHealthy(fetchImpl, baseUrl) {
  const body = await fetchJson(fetchImpl, `${baseUrl}/health`);
  return !!(body && body.ok === true && body.service === "trust5-service" && body.scanner === true);
}

async function companionHealthy(fetchImpl, baseUrl) {
  const body = await fetchJson(fetchImpl, `${baseUrl}/v1/health`);
  return !!(body && body.ok === true && body.service === "trust5-companion");
}

async function companionScannerConnected(fetchImpl, baseUrl) {
  const body = await fetchJson(fetchImpl, `${baseUrl}/v1/health`);
  return !!(body && body.scanner && body.scanner.connected === true);
}

function tailFile(file, lines = 12) {
  try {
    const text = readFileSync(file, "utf8").trim();
    if (!text) return "";
    return text.split(/\r?\n/).slice(-lines).join("\n");
  } catch {
    return "";
  }
}

async function waitFor(check, { waitMs = 12000, pollMs = 250, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const deadline = Date.now() + Math.max(0, Number(waitMs) || 0);
  do {
    if (await check()) return true;
    if (Date.now() >= deadline) break;
    await sleep(pollMs);
  } while (Date.now() < deadline);
  return false;
}

function spawnHidden(entry, args, { cwd, env, logPath }) {
  mkdirSync(dirname(logPath), { recursive: true });
  mkdirSync(dirname(entry), { recursive: true });
  const fd = openSync(logPath, "a");
  try {
    const child = spawn(process.execPath, [entry, ...args], {
      cwd,
      env,
      detached: true,
      stdio: ["ignore", fd, fd],
      windowsHide: true,
    });
    child.on("error", () => {});
    child.unref();
    return child.pid || 0;
  } finally {
    try { closeSync(fd); } catch { /* ignore */ }
  }
}

/**
 * Start the helper and Companion if they are not healthy, then verify health.
 * All IO is injectable so the startup logic can be tested without Windows.
 */
export async function startTrust5Stack({
  rootDir = defaultRoot,
  env = process.env,
  fetchImpl = globalThis.fetch,
  spawnImpl = spawnHidden,
  waitMs = 12000,
  pollMs = 250,
  sleep,
  secretGenerate,
} = {}) {
  const root = resolve(rootDir);
  const helperPort = Number(env.TRUST5_PORT || 47800);
  const companionPort = Number(env.TRUST5_COMPANION_PORT || 43127);
  const helperUrl = `http://127.0.0.1:${helperPort}`;
  const companionUrl = `http://127.0.0.1:${companionPort}`;
  const helperDataDir = resolveDataDir({ rootDir: root, env });
  const companionDataDir = resolve(env.TRUST5_COMPANION_DATA_DIR || join(root, ".companion-data"));
  const helperEntry = join(root, "service", "server.mjs");
  const companionRoot = join(root, "tools", "trust5-companion");
  const companionEntry = join(companionRoot, "src", "server.js");

  const result = {
    ok: false,
    helper: { ok: false, url: helperUrl, scanner: false },
    companion: { ok: false, url: companionUrl, scanner: false },
    pids: { helper: 0, companion: 0 },
  };

  if (!existsSync(helperEntry)) {
    result.error = "Trust5 helper file is missing.";
    return result;
  }
  if (!existsSync(companionEntry)) {
    result.error = "Trust5 Companion file is missing.";
    return result;
  }

  // Generate or reuse the Companion local pairing secret before start. The
  // secret is passed through the child process environment, never stdout.
  let secret;
  try {
    secret = ensureCompanionSecret({ dataDir: companionDataDir, generate: secretGenerate });
  } catch {
    result.error = "The Trust5 Companion pairing secret could not be saved.";
    return result;
  }
  result.companion.secretFile = secret.filePath;
  result.companion.secretCreated = secret.created;

  // Extension id is learned from pairing. If it is already saved, pass it to
  // the Companion at start so browser-origin requests work immediately.
  let extensionId = "";
  for (const file of [join(helperDataDir, "extension-id.txt"), join(companionDataDir, "extension-id.txt")]) {
    try {
      const value = readFileSync(file, "utf8").trim();
      if (isExtensionId(value)) { extensionId = value; break; }
    } catch { /* not paired yet */ }
  }

  if (!(await helperHealthy(fetchImpl, helperUrl))) {
    result.pids.helper = spawnImpl(helperEntry, [], {
      cwd: root,
      env: {
        ...env,
        TRUST5_PORT: String(helperPort),
        TRUST5_DATA_DIR: helperDataDir,
      },
      logPath: join(helperDataDir, "helper.log"),
    });
    await waitFor(() => helperHealthy(fetchImpl, helperUrl), { waitMs, pollMs, sleep });
  }
  const helperOk = await helperHealthy(fetchImpl, helperUrl);
  result.helper.ok = helperOk;
  result.helper.scanner = helperOk;
  if (helperOk && result.pids.helper) result.helper.started = true;
  if (!helperOk) {
    // Show the helper's own last lines so the Desktop setup report names the
    // real cause (missing file, busy port, startup error).
    const tail = tailFile(join(helperDataDir, "helper.log"));
    if (tail) result.helper.logTail = tail;
  }

  if (!(await companionHealthy(fetchImpl, companionUrl))) {
    result.pids.companion = spawnImpl(companionEntry, [], {
      cwd: companionRoot,
      env: {
        ...env,
        TRUST5_COMPANION_PORT: String(companionPort),
        TRUST5_DATA_DIR: companionDataDir,
        TRUST5_COMPANION_TOKEN: secret.token,
        TRUST5_EXTENSION_ID: extensionId || env.TRUST5_EXTENSION_ID || "",
      },
      logPath: join(companionDataDir, "companion.log"),
    });
    await waitFor(() => companionHealthy(fetchImpl, companionUrl), { waitMs, pollMs, sleep });
  }
  const companionOk = await companionHealthy(fetchImpl, companionUrl);
  result.companion.ok = companionOk;
  result.companion.scanner = companionOk && await companionScannerConnected(fetchImpl, companionUrl);
  if (companionOk && result.pids.companion) result.companion.started = true;

  if (!helperOk && !companionOk) result.error = "The Trust5 helper and Companion did not become healthy.";
  else if (!helperOk) result.error = "The Trust5 helper did not become healthy.";
  else if (!companionOk) result.error = "The Trust5 Companion did not become healthy.";
  else if (!result.companion.scanner) result.error = "The Trust5 Companion started but its scanner is not connected.";
  else result.ok = true;
  return result;
}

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
    const result = await startTrust5Stack();
    console.log(JSON.stringify(result));
    if (!result.ok) {
      console.error(result.error || "Trust5 startup failed.");
      process.exitCode = 1;
    }
  } catch (e) {
    console.error("Trust5 startup failed:", e && e.message ? e.message : e);
    process.exitCode = 1;
  }
}
