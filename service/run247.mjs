#!/usr/bin/env node
// Trust5 "Run 24/7" helper watchdog.
//
// The user switches Run 24/7 on in Trust5 Settings. That writes
// <dataDir>/run247.json and starts this small process, detached. Every 30s it:
//   - stops when the switch is off again;
//   - starts the Trust5 helper (service/server.mjs) again if it is not healthy;
//   - on Windows, starts Chrome with the Trust5 panel tab if Chrome is not
//     running, so scheduled tasks and page watches still fire.
//
// It does not change model behaviour or approvals: unattended scheduled runs
// still decline purchases, payments and deletions, and the PC must be on.
// No dependencies, no secrets in the log.

import { execFileSync, spawn } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  openSync,
  closeSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { resolveDataDir } from "./data-dir.mjs";
import { STORE_EXTENSION_ID } from "./native-host-register.mjs";

export const RUN247_FILE = "run247.json";
export const RUN247_PID_FILE = "run247.pid";
export const RUN247_LOG = "run247.log";
export const RUN247_TICK_MS = 30_000;
export const RUN247_LOG_MAX = 200_000;
export const RUN247_DEFAULT_PORT = 47800;
const PID_RE = /^\d{1,10}$/;

function logPath(dataDir) {
  return join(dataDir, RUN247_LOG);
}

// Append one short line to run247.log. Beyond RUN247_LOG_MAX the file keeps
// its newest 100 lines, so it can never grow without limit.
export function logRun247(dataDir, line, now = Date.now()) {
  try {
    mkdirSync(dataDir, { recursive: true });
    const file = logPath(dataDir);
    const text = `${new Date(now).toISOString()} ${String(line).replace(/\s+/g, " ").slice(0, 300)}\n`;
    let size = 0;
    try {
      size = statSync(file).size;
    } catch {
      /* first line */
    }
    if (size + text.length > RUN247_LOG_MAX) {
      let old = "";
      try {
        old = readFileSync(file, "utf8").trim().split(/\r?\n/).slice(-100).join("\n");
      } catch {
        old = "";
      }
      writeFileSync(file, old ? `${old}\n${text}` : text, { mode: 0o600 });
      return;
    }
    appendFileSync(file, text, { mode: 0o600 });
  } catch {
    /* logging is best effort */
  }
}

export function readRun247(dataDir, now = Date.now()) {
  const fallback = { enabled: false, port: 0, updatedAt: 0 };
  try {
    const raw = JSON.parse(readFileSync(join(dataDir, RUN247_FILE), "utf8"));
    if (!raw || typeof raw !== "object") return fallback;
    return {
      enabled: raw.enabled === true,
      port: Number.isInteger(raw.port) && raw.port > 0 ? raw.port : 0,
      updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
    };
  } catch {
    return fallback;
  }
}

export function writeRun247(dataDir, { enabled = false, port = 0, now = Date.now() } = {}) {
  mkdirSync(dataDir, { recursive: true });
  const state = {
    enabled: enabled === true,
    port: Number.isInteger(port) && port > 0 ? port : 0,
    updatedAt: now,
  };
  const file = join(dataDir, RUN247_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  renameSync(tmp, file);
  return state;
}

// The page Chrome opens on 24/7. The side panel page also renders as a normal
// tab with ?layout=panel, which keeps the extension worker and its alarms alive.
export function chromeExtensionUrl(dataDir) {
  let id = "";
  try {
    id = readFileSync(join(dataDir, "extension-id.txt"), "utf8").trim();
  } catch {
    /* no paired extension id yet */
  }
  if (!/^[a-p]{32}$/.test(id)) id = STORE_EXTENSION_ID;
  return `chrome-extension://${id}/src/sidepanel/sidepanel.html?layout=panel`;
}

export function chromeArgs(dataDir) {
  return ["--new-window", chromeExtensionUrl(dataDir)];
}

// Where chrome.exe usually lives on Windows; first existing file wins.
export function findChrome(env = process.env, platform = process.platform, existsImpl = existsSync) {
  if (platform !== "win32") return "";
  const rels = [
    [env.PROGRAMFILES || env.ProgramFiles || "", "Google", "Chrome", "Application", "chrome.exe"],
    [env["PROGRAMFILES(X86)"] || env.ProgramFilesx86 || "", "Google", "Chrome", "Application", "chrome.exe"],
    [env.LOCALAPPDATA || "", "Google", "Chrome", "Application", "chrome.exe"],
    [env.PROGRAMFILES || env.ProgramFiles || "", "Microsoft", "Edge", "Application", "msedge.exe"],
  ];
  for (const parts of rels) {
    if (!parts[0]) continue;
    const file = join(...parts);
    if (existsImpl(file)) return file;
  }
  return "";
}

// Default Chrome control for the daemon. On non-Windows systems the watchdog
// only keeps the helper alive and says Chrome is not managed there.
export function chromeControl({ dataDir, env = process.env, platform = process.platform, spawnImpl = spawn }) {
  return {
    managed: platform === "win32",
    running() {
      if (platform !== "win32") return true;
      try {
        const out = execFileSync("tasklist", ["/FI", "IMAGENAME eq chrome.exe", "/NH"], {
          encoding: "utf8",
          windowsHide: true,
          timeout: 8000,
        });
        return /chrome\.exe/i.test(out);
      } catch {
        return true; // cannot tell: do not flood Chrome windows
      }
    },
    launch() {
      const exe = findChrome(env, platform);
      if (!exe) return false;
      const child = spawnImpl(exe, chromeArgs(dataDir), { detached: true, stdio: "ignore", windowsHide: false });
      child.on?.("error", () => {});
      child.unref?.();
      return true;
    },
  };
}

// One watchdog check. Injectable so tests run without Chrome or a helper.
export async function run247Tick({
  dataDir,
  state,
  now = Date.now(),
  helperHealthy,
  ensureHelper,
  chrome = null,
  log = (line) => logRun247(dataDir, line, now),
}) {
  const s = state || readRun247(dataDir, now);
  if (!s.enabled) return { action: "disabled", actions: [] };
  const actions = [];
  try {
    if (typeof helperHealthy === "function" && !(await helperHealthy())) {
      if (typeof ensureHelper === "function") {
        const ok = await ensureHelper();
        actions.push(ok ? "helper-started" : "helper-start-failed");
      }
    }
  } catch {
    actions.push("helper-check-failed");
  }
  try {
    if (chrome && chrome.managed) {
      if (!chrome.running()) {
        const ok = chrome.launch();
        actions.push(ok ? "chrome-started" : "chrome-start-failed");
      }
    }
  } catch {
    actions.push("chrome-check-failed");
  }
  if (actions.length) log(`24/7 check: ${actions.join(", ")}`);
  return { action: actions.length ? actions[0] : "idle", actions };
}

export function readPid(file) {
  try {
    const raw = readFileSync(file, "utf8").trim();
    if (!PID_RE.test(raw)) return 0;
    return Number(raw);
  } catch {
    return 0;
  }
}

export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM means a live process owned by someone else; only ESRCH is dead.
    return !!(e && e.code === "EPERM");
  }
}

export function watchdogPid(dataDir) {
  const pid = readPid(join(dataDir, RUN247_PID_FILE));
  return pidAlive(pid) ? pid : 0;
}

function defaultSpawn(entry, args, { env, logFile }) {
  mkdirSync(dirname(logFile), { recursive: true });
  const fd = openSync(logFile, "a");
  try {
    const child = spawn(process.execPath, [entry, ...args], {
      env,
      detached: true,
      stdio: ["ignore", fd, fd],
      windowsHide: true,
    });
    child.on("error", () => {});
    child.unref();
    return { pid: child.pid || 0 };
  } finally {
    try {
      closeSync(fd);
    } catch {
      /* ignore */
    }
  }
}

// Start the detached watchdog unless one is already alive for this data folder.
export function spawnWatchdog({
  dataDir,
  port = RUN247_DEFAULT_PORT,
  rootDir = "",
  spawnImpl = defaultSpawn,
  entry = fileURLToPath(import.meta.url),
} = {}) {
  const running = watchdogPid(dataDir);
  if (running) return { started: false, running: true, pid: running };
  try {
    const env = {
      ...process.env,
      TRUST5_DATA_DIR: dataDir,
      TRUST5_PORT: String(port || RUN247_DEFAULT_PORT),
      ...(rootDir ? { TRUST5_ROOT: rootDir } : {}),
    };
    const logFile = logPath(dataDir);
    const child = spawnImpl(entry, ["--daemon"], { env, logFile });
    const pid = child && Number.isInteger(child.pid) ? child.pid : 0;
    return { started: true, running: true, pid };
  } catch {
    return { started: false, running: false, pid: 0 };
  }
}

// ── daemon entry ──────────────────────────────────────────────────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function helperHealthy(port, fetchImpl = globalThis.fetch) {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1500);
    try {
      const res = await fetchImpl(`http://127.0.0.1:${port}/health`, { cache: "no-store", signal: ctrl.signal });
      if (!res || !res.ok) return false;
      const body = await res.json();
      return !!(body && body.ok === true && body.service === "trust5-service");
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return false;
  }
}

function spawnHelper({ rootDir, dataDir, port }) {
  try {
    const entry = join(rootDir, "service", "server.mjs");
    if (!existsSync(entry)) return false;
    const env = { ...process.env, TRUST5_DATA_DIR: dataDir, TRUST5_PORT: String(port) };
    const child = spawn(process.execPath, [entry], { cwd: rootDir, env, detached: true, stdio: "ignore", windowsHide: true });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

export async function run247Daemon({ dataDir, rootDir, port, tickMs = RUN247_TICK_MS, sleepImpl = sleep } = {}) {
  mkdirSync(dataDir, { recursive: true });
  const pidFile = join(dataDir, RUN247_PID_FILE);
  writeFileSync(pidFile, String(process.pid), { mode: 0o600 });
  const chrome = chromeControl({ dataDir });
  logRun247(dataDir, `watchdog started (pid ${process.pid}, port ${port})`);
  let stop = false;
  const onStop = () => {
    stop = true;
  };
  process.on("SIGINT", onStop);
  process.on("SIGTERM", onStop);
  try {
    while (!stop) {
      const state = readRun247(dataDir);
      if (!state.enabled) break;
      await run247Tick({
        dataDir,
        state,
        chrome,
        helperHealthy: () => helperHealthy(state.port || port),
        ensureHelper: async () => {
          const ok = spawnHelper({ rootDir, dataDir, port: state.port || port });
          if (ok) {
            for (let i = 0; i < 20; i++) {
              if (await helperHealthy(state.port || port)) return true;
              await sleepImpl(500);
            }
          }
          return false;
        },
      });
      await sleepImpl(tickMs);
    }
  } finally {
    try {
      if (readPid(pidFile) === process.pid) unlinkSync(pidFile);
    } catch {
      /* already gone */
    }
    logRun247(dataDir, "watchdog stopped");
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  const rootDir = resolve(process.env.TRUST5_ROOT || dirname(dirname(fileURLToPath(import.meta.url))));
  const dataDir = resolveDataDir({ rootDir });
  const port = Number(process.env.TRUST5_PORT || RUN247_DEFAULT_PORT);
  run247Daemon({ dataDir, rootDir, port }).catch(() => process.exit(1));
}
