// Optional local AI apps: Trust5 can connect to AnythingLLM Desktop, Jan,
// LM Studio, Ollama or another OpenAI-compatible local endpoint. None of them
// is required and Trust5 stays the main interface. Detected apps are added to
// the one central provider registry. Ollama and LM Studio can also be started
// from Trust5 when they are installed.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const STARTABLE_LOCAL_APPS = Object.freeze({
  ollama: {
    name: "Ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    installUrl: "https://ollama.com/download",
    cliArgs: ["serve"],
  },
  "lm-studio": {
    name: "LM Studio",
    baseUrl: "http://127.0.0.1:1234/v1",
    installUrl: "https://lmstudio.ai/download",
    cliArgs: ["server", "start"],
  },
});

export const LOCAL_AI_APPS = Object.freeze([
  { id: "trust5-local", name: "Trust5 Local AI (llama.cpp)", port: 47801, baseUrl: "http://127.0.0.1:47801/v1", requiresKey: false },
  { id: "anythingllm", name: "AnythingLLM Desktop", port: 3001, baseUrl: "http://127.0.0.1:3001/api/v1", requiresKey: true },
  { id: "jan", name: "Jan", port: 1337, baseUrl: "http://127.0.0.1:1337/v1", requiresKey: false },
  { id: "lm-studio", name: "LM Studio", port: 1234, baseUrl: "http://127.0.0.1:1234/v1", requiresKey: false },
  { id: "ollama", name: "Ollama (optional)", port: 11434, baseUrl: "http://127.0.0.1:11434/v1", requiresKey: false },
]);

function parseModels(body) {
  const list = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : [];
  return list.map((m) => ({
    id: String(m?.id || m?.name || m?.model || ""),
    name: String(m?.name || m?.id || m?.model || ""),
    contextSize: Number(m?.context_length || m?.contextSize || m?.details?.context_length) || 0,
    capabilities: { streaming: true, json: true, tools: !!m?.capabilities?.tools, vision: !!m?.capabilities?.vision },
  })).filter((m) => m.id).slice(0, 100);
}

/**
 * Probe well-known local endpoints. fetchImpl is injectable for tests.
 * Never sends a key to an app unless the caller passes one for that app id.
 */
export async function detectLocalIntegrations({ fetchImpl = globalThis.fetch, apps = LOCAL_AI_APPS, timeoutMs = 1200, apiKeys = {} } = {}) {
  const results = [];
  await Promise.all(apps.map(async (app) => {
    const token = apiKeys[app.id] || "";
    const headers = { accept: "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) };
    const base = { id: app.id, name: app.name, port: app.port, baseUrl: app.baseUrl, requiresKey: !!app.requiresKey, detected: false, reachable: false, models: [], error: "" };
    try {
      const res = await fetchImpl(`${app.baseUrl}/models`, { headers, signal: AbortSignal.timeout(timeoutMs) });
      if (res.ok) {
        let body = null;
        try { body = await res.json(); } catch { body = null; }
        results.push({ ...base, detected: true, reachable: true, status: "available", models: parseModels(body) });
      } else if (app.requiresKey && (res.status === 401 || res.status === 403)) {
        results.push({ ...base, reachable: true, status: "needs-key", error: `${app.name} needs an API key before Trust5 can list its models.` });
      } else {
        results.push({ ...base, status: "unavailable", error: `HTTP ${res.status}` });
      }
    } catch (e) {
      results.push({ ...base, status: "not-running", error: "Not running" });
    }
  }));
  return results.sort((a, b) => apps.findIndex((x) => x.id === a.id) - apps.findIndex((x) => x.id === b.id));
}

// Environment passed to a local AI app. No provider keys or Trust5 secrets.
const LOCAL_APP_ENV_KEYS = [
  "PATH", "HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA",
  "ProgramFiles", "ProgramFiles(x86)", "SystemRoot", "windir", "TEMP", "TMP",
  "XDG_CONFIG_HOME", "XDG_DATA_HOME", "DISPLAY", "WAYLAND_DISPLAY", "COMPUTERNAME", "USERNAME",
];
function localAppEnv(env) {
  const out = {};
  for (const name of LOCAL_APP_ENV_KEYS) if (env && env[name] !== undefined) out[name] = env[name];
  return out;
}

/** Find an installed Ollama or LM Studio binary. Never uses a shell. */
export function findLocalAppBinary(appId, {
  platform = process.platform,
  env = process.env,
  home = os.homedir(),
  existsSyncImpl = fs.existsSync,
  spawnSyncImpl = spawnSync,
} = {}) {
  const win = platform === "win32";
  const join = win ? path.win32.join : path.join;
  const local = env.LOCALAPPDATA || join(home, "AppData", "Local");
  const candidates = [];
  if (appId === "ollama") {
    if (win) {
      candidates.push({ path: join(local, "Programs", "Ollama", "ollama.exe"), kind: "cli" });
      if (env.ProgramFiles) candidates.push({ path: join(env.ProgramFiles, "Ollama", "ollama.exe"), kind: "cli" });
      candidates.push({ path: join(local, "Ollama", "ollama.exe"), kind: "cli" });
    } else if (platform === "darwin") {
      candidates.push({ path: "/Applications/Ollama.app/Contents/Resources/ollama", kind: "cli" });
    }
  } else if (appId === "lm-studio") {
    const cli = win ? join(home, ".lmstudio", "bin", "lms.exe") : join(home, ".lmstudio", "bin", "lms");
    candidates.push({ path: cli, kind: "cli" });
    if (win) {
      candidates.push({ path: join(local, "LM Studio", "LM Studio.exe"), kind: "gui" });
      candidates.push({ path: join(local, "Programs", "LM Studio", "LM Studio.exe"), kind: "gui" });
      if (env.ProgramFiles) candidates.push({ path: join(env.ProgramFiles, "LM Studio", "LM Studio.exe"), kind: "gui" });
    } else if (platform === "darwin") {
      candidates.push({ path: "/Applications/LM Studio.app/Contents/MacOS/LM Studio", kind: "gui" });
    }
  } else return null;
  for (const c of candidates) {
    try { if (existsSyncImpl(c.path)) return c; } catch { /* keep looking */ }
  }
  const names = appId === "ollama" ? (win ? ["ollama.exe"] : ["ollama"]) : (win ? ["lms.exe"] : ["lms"]);
  for (const name of names) {
    try {
      const r = spawnSyncImpl(win ? "where" : "which", [name], { encoding: "utf8", windowsHide: true });
      if (r && r.status === 0 && r.stdout) {
        const first = String(r.stdout).split(/\r?\n/).map((s) => s.trim()).find(Boolean);
        if (first) return { path: first, kind: "cli" };
      }
    } catch { /* not on PATH */ }
  }
  return null;
}

/** Pick the best already-installed model that fits this PC. */
export function pickBestInstalledModel(models, hardware = {}) {
  const list = (Array.isArray(models) ? models : []).filter((m) => m && m.id);
  if (!list.length) return null;
  const GB = 1024 ** 3;
  const ram = Number(hardware?.ramBytes) || 0;
  const vram = Number(hardware?.gpu?.vramBytes) || 0;
  const paramsOf = (m) => {
    const hit = /(\d+(?:\.\d+)?)\s*b(?:\b|[_-])/i.exec(String(m.id + " " + (m.name || "")));
    return hit ? Number(hit[1]) : 0;
  };
  const scored = list.map((m) => {
    const params = paramsOf(m);
    const needBytes = params ? (params * 0.7 + 1.5) * GB : 0;
    const fits = !params || !ram && !vram ? true : needBytes <= ram || needBytes <= vram;
    const known = /coder|code|qwen|llama|deepseek|mistral|gemma/i.test(String(m.id));
    return { m, params, fits, score: (fits ? 1e9 : 0) + params * 100 + (known ? 5 : 0) };
  }).sort((a, b) => b.score - a.score || String(a.m.id).localeCompare(String(b.m.id)));
  const chosen = scored[0];
  return {
    modelId: chosen.m.id,
    reason: chosen.fits
      ? chosen.params ? `Largest installed model that fits about ${(chosen.params).toFixed(1)}B parameters.` : "Installed model selected."
      : "No installed model looks like a small fit; using the smallest one.",
  };
}

/** Recommended Ollama model tag for the next download when none is installed. */
export function recommendedOllamaTag(hardware = {}) {
  const GB = 1024 ** 3;
  const bytes = Math.max(Number(hardware?.ramBytes) || 0, Number(hardware?.gpu?.vramBytes) || 0);
  if (bytes >= 24 * GB) return "qwen2.5-coder:14b";
  if (bytes >= 8 * GB) return "qwen2.5-coder:7b";
  if (bytes >= 4 * GB) return "qwen2.5-coder:3b";
  return "qwen2.5-coder:1.5b";
}

async function probeLocalApp(baseUrl, fetchImpl, timeoutMs = 1500) {
  try {
    const res = await fetchImpl(`${baseUrl}/models`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res || !res.ok) return null;
    let body = null;
    try { body = await res.json(); } catch { return null; }
    return parseModels(body);
  } catch { return null; }
}

/**
 * Start Ollama or LM Studio if needed, wait for its local API, and pick the
 * best installed model. Never installs software and never passes Trust5 keys.
 */
export async function startLocalApp(appId, {
  hardware = {},
  env = process.env,
  platform = process.platform,
  home = os.homedir(),
  fetchImpl = globalThis.fetch,
  spawnImpl = spawn,
  spawnSyncImpl = spawnSync,
  existsSyncImpl = fs.existsSync,
  waitMs = 25000,
  pollMs = 500,
  sleepImpl = sleep,
} = {}) {
  const def = STARTABLE_LOCAL_APPS[appId];
  if (!def) return { ok: false, running: false, error: "Unsupported local AI app." };
  const opts = { platform, env, home, existsSyncImpl, spawnSyncImpl };
  let found = findLocalAppBinary(appId, opts);
  let models = await probeLocalApp(def.baseUrl, fetchImpl);
  let started = false;
  let pid = null;
  if (models === null) {
    if (!found) {
      return {
        ok: false, running: false, error: `${def.name} was not found on this PC.`,
        installUrl: def.installUrl, hint: `Install ${def.name}, then press Start again.`,
      };
    }
    const args = found.kind === "cli" ? def.cliArgs : [];
    try {
      const child = spawnImpl(found.path, args, {
        detached: true, windowsHide: true, stdio: "ignore", env: localAppEnv(env),
      });
      if (child && typeof child.on === "function") child.on("error", () => {});
      if (child && typeof child.unref === "function") child.unref();
      pid = child && child.pid ? child.pid : null;
      started = true;
    } catch (e) {
      return { ok: false, running: false, error: `Could not start ${def.name}: ${e && e.message ? e.message : e}` };
    }
    const tries = Math.max(1, Math.ceil(waitMs / Math.max(50, pollMs)));
    for (let i = 0; i < tries; i++) {
      await sleepImpl(pollMs);
      models = await probeLocalApp(def.baseUrl, fetchImpl);
      if (models !== null) break;
    }
    if (models === null) {
      return {
        ok: false, running: false, started, error: `${def.name} did not answer on ${def.baseUrl}.`,
        installUrl: def.installUrl, hint: "Open the app once and check that its local server is turned on.",
      };
    }
  }

  const base = { ok: true, running: true, started, pid, appId, name: def.name, baseUrl: def.baseUrl, models, chosenModel: null, hint: "" };
  if (!models.length) {
    if (appId === "ollama") {
      const tag = recommendedOllamaTag(hardware);
      if (!found) found = findLocalAppBinary(appId, opts);
      if (found) {
        try {
          const child = spawnImpl(found.path, ["pull", tag], {
            detached: true, windowsHide: true, stdio: "ignore", env: localAppEnv(env),
          });
          if (child && typeof child.on === "function") child.on("error", () => {});
          if (child && typeof child.unref === "function") child.unref();
          return { ...base, pulling: { model: tag }, hint: `Ollama is downloading ${tag}. Refresh in a few minutes.` };
        } catch { /* show the plain hint below */ }
      }
    }
    return { ...base, hint: `No models are installed yet. Open ${def.name} and download one, then press Start again.` };
  }
  const best = pickBestInstalledModel(models, hardware);
  return { ...base, chosenModel: best ? best.modelId : null, reason: best ? best.reason : "" };
}
