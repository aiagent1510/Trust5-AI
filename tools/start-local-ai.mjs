#!/usr/bin/env node
// Start the local AI stack for Trust5 on this PC:
//   1. Free-LLM Router on http://127.0.0.1:4000/v1 (OpenAI-compatible).
//   2. Optional ngrok HTTPS tunnel to the router, when NGROK_AUTHTOKEN is set.
//
// Secrets are read from the local .env file or the process environment. They
// are never printed. Status lines go to .service-data/local-ai.log.
//
// Usage: node tools/start-local-ai.mjs [--quiet] [--no-tunnel] [--port 4000]

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_PORT = 4000;
const NGROK_API = "http://127.0.0.1:4040";
const NGROK_CDN = "https://bin.equinox.io/c/bNyj1mQVY4c";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const MAX_LOG_BYTES = 5 * 1024 * 1024;

/** Move a log file to .1 when it grows past the limit. Never throws. */
export function capLogFile(file, maxBytes = MAX_LOG_BYTES) {
  try {
    const st = fs.statSync(file);
    if (st.size < maxBytes) return false;
    const rotated = `${file}.1`;
    try { fs.rmSync(rotated, { force: true }); } catch { /* ignore */ }
    fs.renameSync(file, rotated);
    return true;
  } catch {
    return false;
  }
}

/** True when a process with this id is alive on this system. */
export function pidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (e) {
    return !!(e && e.code === "EPERM");
  }
}

/**
 * One startup at a time. A second Start click or startup script gets
 * { acquired: false } instead of spawning a second router.
 */
export function acquireStartLock(rootDir, { pid = process.pid, pidAliveImpl = pidAlive } = {}) {
  const dir = path.join(rootDir, ".service-data");
  const file = path.join(dir, "local-ai.lock");
  try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(file, "wx");
      fs.writeSync(fd, JSON.stringify({ pid, at: new Date().toISOString() }) + "\n");
      fs.closeSync(fd);
      return {
        acquired: true,
        release() {
          try {
            const cur = JSON.parse(fs.readFileSync(file, "utf8"));
            if (cur && Number(cur.pid) === Number(pid)) fs.unlinkSync(file);
          } catch { /* already gone */ }
        },
      };
    } catch (e) {
      if (!e || e.code !== "EEXIST") return { acquired: false, holder: 0, release() {} };
      let holder = 0;
      try { holder = Number(JSON.parse(fs.readFileSync(file, "utf8")).pid) || 0; } catch { /* bad lock */ }
      if (holder > 0 && pidAliveImpl(holder)) return { acquired: false, holder, release() {} };
      try { fs.unlinkSync(file); } catch { /* race */ }
    }
  }
  return { acquired: false, holder: 0, release() {} };
}

/** Parse KEY=VALUE lines. Comments and blank lines are ignored. */
export function parseEnvFile(text) {
  const out = {};
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

/** Copy .env values into env without overriding values that are already set. */
export function loadLocalEnv(rootDir, env = process.env) {
  const out = { ...env };
  const file = path.join(rootDir, ".env");
  if (!fs.existsSync(file)) return out;
  let parsed = {};
  try {
    parsed = parseEnvFile(fs.readFileSync(file, "utf8"));
  } catch {
    return out;
  }
  for (const [k, v] of Object.entries(parsed)) {
    if (out[k] === undefined || out[k] === "") out[k] = v;
  }
  return out;
}

export function routerConfigPath(env = process.env) {
  const home = env.FREE_LLM_HOME || path.join(os.homedir(), ".free-llm");
  return path.join(home, "config.json");
}

/** Folder that Chrome loads as the unpacked extension. */
export function extensionDir(rootDir) {
  const nested = path.join(rootDir, "extension");
  if (fs.existsSync(path.join(nested, "manifest.json"))) return nested;
  return rootDir;
}

/** Local key file inside the extension folder (works for source and installed layouts). */
export function builtinKeyPath(rootDir) {
  return path.join(extensionDir(rootDir), "src", "common", "builtin-key.json");
}

export function readBuiltinKeyFile(file) {
  try {
    const json = JSON.parse(fs.readFileSync(file, "utf8"));
    if (json && typeof json.apiKey === "string" && json.apiKey.trim()) return json.apiKey.trim();
  } catch { /* not there */ }
  return "";
}

/** Router API key from env / browser key file / router config. Never printed. */
export function findRouterKey(rootDir, env = process.env) {
  const fromEnv = String(env.FREE_LLM_ROUTER_API_KEY || "").trim();
  if (fromEnv) return fromEnv;
  const fromKeyFile = readBuiltinKeyFile(builtinKeyPath(rootDir));
  if (fromKeyFile) return fromKeyFile;
  const legacy = path.join(rootDir, "src", "common", "builtin-key.json");
  if (legacy !== builtinKeyPath(rootDir)) {
    const fromLegacy = readBuiltinKeyFile(legacy);
    if (fromLegacy) return fromLegacy;
  }
  return readRouterConfigKey(env);
}

export function readRouterConfigKey(env = process.env) {
  try {
    const json = JSON.parse(fs.readFileSync(routerConfigPath(env), "utf8"));
    if (json && typeof json.api_key === "string" && json.api_key.trim()) return json.api_key.trim();
  } catch { /* not there */ }
  return "";
}

/** Names of enabled router providers that have at least one key. Never returns keys. */
export function routerProviderSlugs(env = process.env) {
  try {
    const json = JSON.parse(fs.readFileSync(routerConfigPath(env), "utf8"));
    const providers = json && typeof json.providers === "object" && json.providers ? json.providers : {};
    return Object.entries(providers)
      .filter(([, p]) => p && p.enabled !== false && Array.isArray(p.keys) && p.keys.length > 0)
      .map(([slug]) => slug)
      .sort();
  } catch {
    return [];
  }
}

/** True when the router config has at least one enabled provider key. */
export function routerHasProviderKeys(env = process.env) {
  return routerProviderSlugs(env).length > 0;
}

/** BazaarLink free models, in the order the router should prefer them. */
export const BAZAARLINK_MODEL_PRIORITY = Object.freeze([
  "bazaarlink/qwen/qwen3.7-flash:free",
  "bazaarlink/nvidia/nemotron-3.5-lightning-free:free",
  "bazaarlink/stealth/glyph-cluster:free",
  "bazaarlink/deepseek/deepseek-flash-free:free",
  "bazaarlink/reflection/beam-contributor:free",
]);

/**
 * Put BazaarLink models at the front of the router's preferred chain when a
 * BazaarLink key is configured. The router gives these models a score boost,
 * so the fast provider is used before the slow AI Horde fallback. Other user
 * chain entries are kept after them. Never prints keys.
 */
export function preferBazaarLink(env = process.env) {
  const envKey = String(env.FREE_LLM_KEY_BAZAARLINK || "").trim();
  const file = routerConfigPath(env);
  let json = {};
  try {
    if (fs.existsSync(file)) json = JSON.parse(fs.readFileSync(file, "utf8")) || {};
  } catch {
    return false;
  }
  const cfgHasKey = !!(json && json.providers && json.providers.bazaarlink && Array.isArray(json.providers.bazaarlink.keys) && json.providers.bazaarlink.keys.length > 0);
  if (!envKey && !cfgHasKey) return false;
  const current = Array.isArray(json.chain) ? json.chain.map(String) : [];
  const rest = current.filter((m) => !BAZAARLINK_MODEL_PRIORITY.includes(m));
  const next = [...BAZAARLINK_MODEL_PRIORITY, ...rest];
  if (JSON.stringify(next) === JSON.stringify(current)) return false;
  json.chain = next;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(json, null, 2) + "\n", { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

/** Do not pass keys to the router that it does not need (LLM7 paid, ngrok tunnel). */
export function sanitizeRouterEnv(env = process.env) {
  const out = { ...env };
  delete out.LLM7_API_KEY;
  delete out.NGROK_AUTHTOKEN;
  for (const name of Object.keys(out)) {
    if (/^FREE_LLM_KEY_LLM7/.test(name)) delete out[name];
  }
  return out;
}

/** ngrok gets only its own token and basic system settings, not API keys. */
const NGROK_ENV_KEYS = [
  "PATH", "HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA",
  "SystemRoot", "windir", "TEMP", "TMP", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY",
  "http_proxy", "https_proxy", "no_proxy", "all_proxy", "NGROK_BIN", "COMPUTERNAME", "USERNAME",
];
export function sanitizeNgrokEnv(env = process.env, token = "") {
  const out = {};
  for (const name of NGROK_ENV_KEYS) {
    if (env[name] !== undefined) out[name] = env[name];
  }
  const value = String(token || env.NGROK_AUTHTOKEN || "").trim();
  if (value) out.NGROK_AUTHTOKEN = value;
  return out;
}

/** Remove the old auto-added llm7-io card from the router config. Never prints keys. */
export function dropLegacyLlm7Provider(env = process.env) {
  const file = routerConfigPath(env);
  try {
    if (!fs.existsSync(file)) return false;
    const json = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!json || typeof json !== "object" || !json.providers || typeof json.providers !== "object") return false;
    if (!("llm7-io" in json.providers)) return false;
    delete json.providers["llm7-io"];
    fs.writeFileSync(file, JSON.stringify(json, null, 2) + "\n", { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Keep the extension's local key file in step with the running router, and
 * copy the AI/ML API key from .env into it. Remove an old auto LLM7 key
 * (LLM7 is a paid service, not a free built-in). Never prints key values.
 */
export function writeBuiltinRouterKey(rootDir, key, env = process.env) {
  const file = builtinKeyPath(rootDir);
  let json = {};
  try {
    json = JSON.parse(fs.readFileSync(file, "utf8")) || {};
  } catch { /* new file */ }
  let changed = false;
  if (key && json.apiKey !== key) {
    json.apiKey = key;
    changed = true;
  }
  const value = String(env.AIMLAPI_API_KEY || "").trim();
  if (value.length >= 8 && json.aimlapiKey !== value) {
    json.aimlapiKey = value;
    changed = true;
  }
  if ("llm7Key" in json) {
    delete json.llm7Key;
    changed = true;
  }
  if (!changed) return false;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(json, null, 2) + "\n", { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

export function redact(text, secrets = []) {
  let out = String(text || "");
  for (const s of secrets) {
    if (s && String(s).length >= 6) out = out.split(String(s)).join("***");
  }
  return out;
}

export async function routerHealthy(port = DEFAULT_PORT, fetchImpl = fetch) {
  try {
    const r = await fetchImpl(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1500) });
    return !!(r && r.ok);
  } catch {
    return false;
  }
}

/**
 * Tell our Trust5-green router from an older blue Free-LLM Router by reading
 * its dashboard page. Returns "trust5", "upstream" or null when unknown.
 */
export async function routerBranding(port = DEFAULT_PORT, fetchImpl = fetch) {
  try {
    const r = await fetchImpl(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1500) });
    if (!r || !r.ok || typeof r.text !== "function") return null;
    const html = await r.text();
    if (/Trust5 LM Router/i.test(html)) return "trust5";
    if (/Free-LLM Router/i.test(html)) return "upstream";
    return null;
  } catch {
    return null;
  }
}

/**
 * Stop an older Free-LLM Router that holds the port on Windows. Only stops a
 * node process that names the Free-LLM router, so a different program on the
 * port is left alone. Returns "stopped", "foreign", "none", "unsupported" or
 * "failed".
 */
export function stopRunningRouter(port = DEFAULT_PORT, { spawnSyncImpl = spawnSync, platform = process.platform } = {}) {
  if (platform !== "win32") return "unsupported";
  const script = [
    `$port = ${Number(port) || DEFAULT_PORT}`,
    "$conns = @(Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue)",
    "if (-not $conns) {",
    "  $lines = @(& \"$env:SystemRoot\\System32\\netstat.exe\" -ano -p tcp 2>$null)",
    "  $found = @()",
    "  foreach ($line in $lines) {",
    "    $parts = @([string]$line -split '\\s+' | Where-Object { $_ })",
    "    if ($parts.Count -ge 5 -and $parts[0] -eq 'TCP' -and $parts[3] -eq 'LISTENING' -and $parts[1] -match (':' + $port + '$')) { $found += [int]$parts[4] }",
    "  }",
    "  $conns = @($found | ForEach-Object { [pscustomobject]@{ OwningProcess = $_ } })",
    "}",
    "if (-not $conns) { 'none'; exit 0 }",
    "$stopped = $false; $foreign = $false",
    "foreach ($c in $conns) {",
    "  $procId = [int]$c.OwningProcess",
    "  if ($procId -le 0) { continue }",
    "  $p = Get-CimInstance Win32_Process -Filter \"ProcessId=$procId\" -ErrorAction SilentlyContinue",
    "  if (-not $p) { continue }",
    "  $name = [string]$p.Name; $cmd = [string]$p.CommandLine; $path = [string]$p.ExecutablePath",
    "  if ($name -match '^node(\\.exe)?$' -and (($cmd -match 'free-llm') -or ($path -match 'Trust5'))) {",
    "    Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue",
    "    $stopped = $true",
    "  } else { $foreign = $true }",
    "}",
    "if ($stopped) { 'stopped' } elseif ($foreign) { 'foreign' } else { 'none' }",
  ].join("\n");
  try {
    const r = spawnSyncImpl("powershell.exe", ["-NoLogo", "-NoProfile", "-Command", script], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 8000,
    });
    const out = String((r && r.stdout) || "").toLowerCase();
    if (out.includes("stopped")) return "stopped";
    if (out.includes("foreign")) return "foreign";
    if (out.includes("none")) return "none";
    return "failed";
  } catch {
    return "failed";
  }
}

/** Ask the router which chat models can answer right now. Never prints the key. */
export async function checkReadyModels(port, key, fetchImpl = fetch) {
  if (!key) return { ok: false, ready: false, count: 0, error: "No router API key is available yet." };
  try {
    const r = await fetchImpl(`http://127.0.0.1:${port}/v1/models?ready=1`, {
      headers: { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(4000),
    });
    if (r.status === 401 || r.status === 403) return { ok: false, ready: false, count: 0, authFailed: true, error: "The router API key does not match." };
    if (!r.ok) return { ok: false, ready: false, count: 0, error: `Router replied HTTP ${r.status}.` };
    const json = await r.json();
    const data = Array.isArray(json && json.data) ? json.data : [];
    return { ok: true, ready: data.length > 0, count: data.length };
  } catch (e) {
    return { ok: false, ready: false, count: 0, error: e && e.message ? e.message : "Router request failed." };
  }
}

function writePid(rootDir, name, pid) {
  try {
    const dir = path.join(rootDir, ".service-data");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "local-ai-pids.json");
    let pids = {};
    try { pids = JSON.parse(fs.readFileSync(file, "utf8")) || {}; } catch { /* new */ }
    pids[name] = pid;
    fs.writeFileSync(file, JSON.stringify(pids, null, 2) + "\n");
  } catch { /* ignore */ }
}

/**
 * Start the bundled Free-LLM Router in the background if it is not running.
 * The router key from .env becomes the router's API key, so the extension and
 * router always agree.
 */
export async function startLocalRouter({
  rootDir,
  port = DEFAULT_PORT,
  env = process.env,
  key = "",
  fetchImpl = fetch,
  spawnImpl = spawn,
  stopRouterImpl = stopRunningRouter,
  waitMs = 25000,
  pollMs = 300,
  sleepImpl = sleep,
}) {
  if (await routerHealthy(port, fetchImpl)) {
    const brand = await routerBranding(port, fetchImpl);
    if (brand !== "upstream") return { running: true, started: false, pid: null, removedLlm7: false };
    // An older blue Free-LLM Router still holds the port. Replace it with the
    // bundled Trust5-green router so the dashboard and API use our files.
    const stopped = stopRouterImpl(port);
    if (stopped !== "stopped") {
      return { running: true, started: false, pid: null, removedLlm7: false, oldRouter: true };
    }
    for (let i = 0; i < 10; i++) {
      await sleepImpl(Math.min(200, pollMs));
      if (!(await routerHealthy(port, fetchImpl))) break;
    }
  }
  const entry = path.join(rootDir, "tools", "free-llm-router", "bin", "free-llm.js");
  if (!fs.existsSync(entry)) return { running: false, started: false, error: "tools/free-llm-router is missing." };
  const removedLlm7 = dropLegacyLlm7Provider(env);
  preferBazaarLink(env);
  const dataDir = path.join(rootDir, ".service-data");
  fs.mkdirSync(dataDir, { recursive: true });
  const logPath = path.join(dataDir, "free-llm-router.log");
  capLogFile(logPath);
  let fd;
  try {
    fd = fs.openSync(logPath, "a");
  } catch {
    fd = "ignore";
  }
  const childEnv = {
    ...sanitizeRouterEnv(env),
    FREE_LLM_PORT: String(port),
    FREE_LLM_HOST: "127.0.0.1",
  };
  if (key) childEnv.FREE_LLM_API_KEY = key;
  let pid = null;
  try {
    const child = spawnImpl(process.execPath, [entry, "start", "--port", String(port), "--host", "127.0.0.1"], {
      cwd: rootDir,
      env: childEnv,
      detached: true,
      windowsHide: true,
      stdio: ["ignore", fd, fd],
    });
    if (child && typeof child.on === "function") child.on("error", () => {});
    if (child && typeof child.unref === "function") child.unref();
    pid = child && child.pid ? child.pid : null;
  } catch (e) {
    if (typeof fd === "number") try { fs.closeSync(fd); } catch { /* ignore */ }
    return { running: false, started: false, error: `Could not start the router: ${e.message}` };
  }
  if (typeof fd === "number") try { fs.closeSync(fd); } catch { /* ignore */ }

  let up = false;
  const tries = Math.max(1, Math.ceil(waitMs / Math.max(50, pollMs)));
  for (let i = 0; i < tries; i++) {
    await sleepImpl(pollMs);
    if (await routerHealthy(port, fetchImpl)) { up = true; break; }
  }
  if (!up) return { running: false, started: true, pid, error: "The router did not start. See .service-data/free-llm-router.log." };
  if (pid) writePid(rootDir, "router", pid);
  return { running: true, started: true, pid, removedLlm7 };
}

/** URL for the official ngrok agent download, or null for an unknown platform. */
export function ngrokDownloadInfo(platform = process.platform, arch = process.arch) {
  const osPart = platform === "win32" ? "windows" : platform === "darwin" ? "darwin" : platform === "linux" ? "linux" : null;
  const archPart = arch === "x64" ? "amd64" : arch === "arm64" ? "arm64" : arch === "ia32" ? "386" : null;
  if (!osPart || !archPart) return null;
  const ext = platform === "linux" ? "tgz" : "zip";
  const filename = `ngrok-v3-stable-${osPart}-${archPart}.${ext}`;
  return { url: `${NGROK_CDN}/${filename}`, filename, ext };
}

export function ngrokBinName(platform = process.platform) {
  return platform === "win32" ? "ngrok.exe" : "ngrok";
}

/** Find an ngrok binary: explicit path, tools/ngrok, or PATH. */
export function findNgrok(rootDir, env = process.env, platform = process.platform, spawnSyncImpl = spawnSync) {
  const bin = ngrokBinName(platform);
  const explicit = String(env.NGROK_BIN || "").trim();
  if (explicit && fs.existsSync(explicit)) return explicit;
  const local = path.join(rootDir, "tools", "ngrok", bin);
  if (fs.existsSync(local)) return local;
  try {
    const r = spawnSyncImpl(platform === "win32" ? "where" : "which", [bin], { encoding: "utf8", windowsHide: true });
    if (r && r.status === 0 && r.stdout) {
      const first = String(r.stdout).split(/\r?\n/).map((s) => s.trim()).find(Boolean);
      if (first && fs.existsSync(first)) return first;
    }
  } catch { /* not on PATH */ }
  return "";
}

/** Download the official ngrok agent into tools/ngrok when it is not installed. */
export async function ensureNgrok({
  rootDir,
  env = process.env,
  platform = process.platform,
  arch = process.arch,
  fetchImpl = fetch,
  spawnSyncImpl = spawnSync,
}) {
  const existing = findNgrok(rootDir, env, platform, spawnSyncImpl);
  if (existing) return { path: existing, downloaded: false };
  const info = ngrokDownloadInfo(platform, arch);
  if (!info) return { path: "", downloaded: false, error: "ngrok is not installed and this platform has no automatic download." };
  const dir = path.join(rootDir, "tools", "ngrok");
  const archive = path.join(dir, info.filename);
  const binPath = path.join(dir, ngrokBinName(platform));
  try {
    fs.mkdirSync(dir, { recursive: true });
    const res = await fetchImpl(info.url, { signal: AbortSignal.timeout(180000) });
    if (!res || !res.ok) throw new Error(`download replied HTTP ${res ? res.status : "?"}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 1024 * 1024) throw new Error("download was too small");
    fs.writeFileSync(archive, buf);
    let r;
    if (info.ext === "tgz") {
      r = spawnSyncImpl("tar", ["-xzf", archive, "-C", dir], { encoding: "utf8", windowsHide: true });
    } else if (platform === "win32") {
      const q = (s) => s.replace(/'/g, "''");
      r = spawnSyncImpl("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `Expand-Archive -LiteralPath '${q(archive)}' -DestinationPath '${q(dir)}' -Force`], { encoding: "utf8", windowsHide: true });
    } else {
      r = spawnSyncImpl("unzip", ["-o", archive, "-d", dir], { encoding: "utf8", windowsHide: true });
    }
    if (!r || r.status !== 0) throw new Error("could not unpack the ngrok download");
    try { fs.rmSync(archive, { force: true }); } catch { /* ignore */ }
    if (platform !== "win32") {
      try { fs.chmodSync(binPath, 0o755); } catch { /* ignore */ }
    }
    if (!fs.existsSync(binPath)) throw new Error("ngrok binary was not in the download");
    return { path: binPath, downloaded: true };
  } catch (e) {
    return { path: "", downloaded: false, error: `Could not install ngrok automatically (${e.message}). Install ngrok or set NGROK_BIN.` };
  }
}

function tunnelAddrMatches(addr, port) {
  const a = String(addr || "").trim().replace(/\/$/, "");
  return a === `http://127.0.0.1:${port}` || a === `http://localhost:${port}` || a === `https://127.0.0.1:${port}` || a === `https://localhost:${port}`;
}

/** Public HTTPS URL from the local ngrok agent API for the given local port. */
export async function tunnelFromApi(port = DEFAULT_PORT, fetchImpl = fetch, apiPort = 4040) {
  try {
    const r = await fetchImpl(`${NGROK_API.replace("4040", String(apiPort))}/api/tunnels`, { signal: AbortSignal.timeout(2000) });
    if (!r || !r.ok) return "";
    const json = await r.json();
    const tunnels = Array.isArray(json && json.tunnels) ? json.tunnels : [];
    const match = tunnels.find((t) => t && /^https:\/\//i.test(t.public_url || "") && tunnelAddrMatches(t.config && t.config.addr, port));
    return match ? match.public_url : "";
  } catch {
    return "";
  }
}

function saveTunnelUrl(rootDir, url) {
  try {
    const dir = path.join(rootDir, ".service-data");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "ngrok-url.txt"), url + "\n");
  } catch { /* ignore */ }
}

/**
 * Start ngrok for the local router port when NGROK_AUTHTOKEN is set.
 * The token goes to ngrok through the environment, not the command line.
 */
export async function startNgrokTunnel({
  rootDir,
  env = process.env,
  port = DEFAULT_PORT,
  ngrokPath = "",
  fetchImpl = fetch,
  spawnImpl = spawn,
  waitMs = 15000,
  pollMs = 400,
  sleepImpl = sleep,
}) {
  const token = String(env.NGROK_AUTHTOKEN || "").trim();
  if (!token) return { running: false, started: false, url: "", skipped: true, error: "NGROK_AUTHTOKEN is not set." };
  const existing = await tunnelFromApi(port, fetchImpl);
  if (existing) {
    saveTunnelUrl(rootDir, existing);
    return { running: true, started: false, url: existing };
  }
  if (!ngrokPath) return { running: false, started: false, url: "", error: "ngrok is not installed." };
  const dataDir = path.join(rootDir, ".service-data");
  fs.mkdirSync(dataDir, { recursive: true });
  const logPath = path.join(dataDir, "ngrok.log");
  capLogFile(logPath);
  let fd;
  try { fd = fs.openSync(logPath, "a"); } catch { fd = "ignore"; }
  let pid = null;
  try {
    const child = spawnImpl(ngrokPath, ["http", String(port)], {
      cwd: rootDir,
      env: sanitizeNgrokEnv(env, token),
      detached: true,
      windowsHide: true,
      stdio: ["ignore", fd, fd],
    });
    if (child && typeof child.on === "function") child.on("error", () => {});
    if (child && typeof child.unref === "function") child.unref();
    pid = child && child.pid ? child.pid : null;
  } catch (e) {
    if (typeof fd === "number") try { fs.closeSync(fd); } catch { /* ignore */ }
    return { running: false, started: false, url: "", error: `Could not start ngrok: ${e.message}` };
  }
  if (typeof fd === "number") try { fs.closeSync(fd); } catch { /* ignore */ }

  let url = "";
  const tries = Math.max(1, Math.ceil(waitMs / Math.max(50, pollMs)));
  for (let i = 0; i < tries; i++) {
    await sleepImpl(pollMs);
    url = await tunnelFromApi(port, fetchImpl);
    if (url) break;
  }
  if (!url) {
    return { running: false, started: true, url: "", pid, error: "ngrok did not open a tunnel. Check NGROK_AUTHTOKEN in .env and .service-data/ngrok.log." };
  }
  if (pid) writePid(rootDir, "ngrok", pid);
  saveTunnelUrl(rootDir, url);
  return { running: true, started: true, url, pid };
}

function logLines(rootDir, lines, quiet) {
  try {
    const dir = path.join(rootDir, ".service-data");
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString();
    const logFile = path.join(dir, "local-ai.log");
    capLogFile(logFile);
    fs.appendFileSync(logFile, lines.map((l) => `[${stamp}] ${l}`).join("\n") + "\n");
  } catch { /* ignore */ }
  if (!quiet) for (const l of lines) console.log(l);
}

/**
 * Full local AI startup. Returns plain status lines; no keys are included.
 */
export async function runStartup({
  rootDir,
  env = loadLocalEnv(rootDir, process.env),
  port = DEFAULT_PORT,
  tunnel = true,
  quiet = false,
  fetchImpl = fetch,
  spawnImpl = spawn,
  spawnSyncImpl = spawnSync,
  waitMs = 25000,
  ngrokWaitMs = 15000,
  pollMs = 300,
  sleepImpl = sleep,
}) {
  const lock = acquireStartLock(rootDir);
  if (!lock.acquired) {
    const message = "Local AI startup is already running in another process.";
    return { ok: true, alreadyStarting: true, keyConfigured: false, ready: false, router: { running: false }, tunnel: { running: false, started: false, url: "" }, lines: [message] };
  }
  try {
  const lines = [];
  let key = findRouterKey(rootDir, env);
  const router = await startLocalRouter({ rootDir, env, port, key, fetchImpl, spawnImpl, waitMs, pollMs, sleepImpl });
  let ready = { ok: false, ready: false, count: 0 };
  let tunnelResult = { running: false, started: false, url: "" };

  if (!router.running) {
    lines.push(`Free-LLM Router: not running (http://127.0.0.1:${port}). ${router.error || ""}`.trim());
  } else {
    // If the router already runs with a different saved key, use the key it accepts
    // and keep the extension's local key file in step. Keys are never printed.
    if (!key) key = readRouterConfigKey(env);
    ready = await checkReadyModels(port, key, fetchImpl);
    if ((ready.authFailed || !key) ) {
      const cfgKey = readRouterConfigKey(env);
      if (cfgKey && cfgKey !== key) {
        key = cfgKey;
        ready = await checkReadyModels(port, key, fetchImpl);
      }
    }
    if (!key) {
      key = readRouterConfigKey(env);
      if (key) ready = await checkReadyModels(port, key, fetchImpl);
    }
    const synced = writeBuiltinRouterKey(rootDir, key, env);
    lines.push(`Free-LLM Router: running at http://127.0.0.1:${port}/v1${router.started ? " (started now)" : ""}.`);
    if (router.removedLlm7) lines.push("Removed the old LLM7 provider from the router config (LLM7 is paid).");
    if (synced) lines.push("Extension key file updated.");
    if (ready.ready) {
      const slugs = routerProviderSlugs(env);
      if (slugs.length) lines.push(`AI model: ready (${ready.count} model entries can answer). Provider keys: ${slugs.join(", ")}.`);
      else lines.push(`AI model: ready in free guest mode (${ready.count} model entries, no provider keys, free but slower). Add a free key in the router dashboard at http://127.0.0.1:4000 for more speed.`);
    } else if (ready.authFailed) lines.push("AI model: router is running, but the API key does not match. Check FREE_LLM_ROUTER_API_KEY in .env.");
    else lines.push("AI model: not ready. Add a free provider key in the router dashboard at http://127.0.0.1:4000 (for example Google AI Studio or Groq).");

    if (tunnel) {
      if (!String(env.NGROK_AUTHTOKEN || "").trim()) {
        lines.push("ngrok tunnel: off. Add NGROK_AUTHTOKEN to .env to turn it on.");
      } else {
        const found = await ensureNgrok({ rootDir, env, fetchImpl, spawnSyncImpl });
        if (!found.path) {
          lines.push(`ngrok tunnel: ${found.error || "ngrok is not available."}`);
        } else {
          if (found.downloaded) lines.push("ngrok: downloaded the official agent to tools/ngrok.");
          tunnelResult = await startNgrokTunnel({ rootDir, env, port, ngrokPath: found.path, fetchImpl, spawnImpl, waitMs: ngrokWaitMs, pollMs, sleepImpl });
          if (tunnelResult.url) lines.push(`ngrok tunnel: ${tunnelResult.url} -> http://127.0.0.1:${port}`);
          else lines.push(`ngrok tunnel: not open. ${tunnelResult.error || ""}`.trim());
        }
      }
    }
  }

  const secrets = [key, env.FREE_LLM_ROUTER_API_KEY, env.NGROK_AUTHTOKEN, env.AIMLAPI_API_KEY, env.FREE_LLM_KEY_BAZAARLINK, env.FREE_LLM_KEY_AI_HORDE, env.LLM7_API_KEY].filter(Boolean);
  const safeLines = lines.map((l) => redact(l, secrets));
  logLines(rootDir, safeLines, quiet);
  return { ok: !!router.running, keyConfigured: !!key, ready: !!ready.ready, router: { ...router, ready: ready.ready, count: ready.count }, tunnel: tunnelResult, lines: safeLines };
  } finally {
    lock.release();
  }
}

function parseArgs(argv) {
  const out = { quiet: false, tunnel: true, port: DEFAULT_PORT, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--quiet") out.quiet = true;
    else if (a === "--no-tunnel") out.tunnel = false;
    else if (a === "--tunnel") out.tunnel = true;
    else if (a === "--port" && argv[i + 1]) out.port = Number(argv[++i]) || DEFAULT_PORT;
    else if (a.startsWith("--port=")) out.port = Number(a.slice(7)) || DEFAULT_PORT;
    else if (a === "--help" || a === "-h") out.help = true;
  }
  return out;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log("Usage: node tools/start-local-ai.mjs [--quiet] [--no-tunnel] [--port 4000]");
    console.log("Starts the Free-LLM Router on 127.0.0.1:4000 and, when NGROK_AUTHTOKEN is in .env, an ngrok tunnel.");
    console.log("Secrets come from .env (FREE_LLM_ROUTER_API_KEY, NGROK_AUTHTOKEN) and are never printed.");
  } else {
    const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    try {
      const result = await runStartup({ rootDir, port: args.port, tunnel: args.tunnel, quiet: args.quiet });
      process.exitCode = result.ok ? 0 : 1;
    } catch (e) {
      const msg = redact(e && e.message ? e.message : String(e), [process.env.NGROK_AUTHTOKEN, process.env.FREE_LLM_ROUTER_API_KEY]);
      try { logLines(rootDir, [`Local AI startup failed: ${msg}`], args.quiet); } catch { /* ignore */ }
      if (!args.quiet) console.error("Local AI startup failed:", msg);
      process.exitCode = 1;
    }
  }
}
