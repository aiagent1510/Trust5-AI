#!/usr/bin/env node
// Connect installed coding tools to the local Free-LLM Router.
//
// Uses the router's own setup rules, so every change is fenced and a backup is
// kept. Supports setup and --remove. The router key is written to the tool
// config only; it is never returned in status, logs or printed output.
//
// CLI: node tools/connect-tools.mjs list [--json] [--root <dir>]
//      node tools/connect-tools.mjs setup <tool> [--remove] [--default] [--root <dir>]

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { AGENTS } from "./free-llm-router/src/setup.js";
import {
  findRouterKey,
  loadLocalEnv,
  readRouterConfigKey,
  routerConfigPath,
} from "./start-local-ai.mjs";

export const CONNECT_TOOLS = Object.freeze([
  { id: "claude", bin: "claude" },
  { id: "codex", bin: "codex" },
  { id: "opencode", bin: "opencode" },
  { id: "aider", bin: "aider" },
  { id: "crush", bin: "crush" },
  { id: "qwen", bin: "qwen" },
  { id: "goose", bin: "goose" },
]);

function safeJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

function homeFromEnv(env = process.env) {
  return env.HOME || env.USERPROFILE || os.homedir();
}

/** Config file path for a tool. Kept in step with tools/free-llm-router/src/setup.js. */
export function toolConfigPath(id, env = process.env) {
  const home = homeFromEnv(env);
  if (id === "claude") return path.join(home, ".claude", "settings.json");
  if (id === "codex") return path.join(env.CODEX_HOME || path.join(home, ".codex"), "config.toml");
  if (id === "opencode") return path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "opencode", "opencode.json");
  if (id === "aider") return path.join(home, ".aider.conf.yml");
  if (id === "crush") return path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "crush", "crush.json");
  return "";
}

/** Local router address and whether a key exists. Never returns the key. */
export function routerSettings(rootDir, env = process.env) {
  const localEnv = { ...loadLocalEnv(rootDir, env), ...env };
  // Values set in .env must win when the process environment has no key yet.
  if (!localEnv.FREE_LLM_ROUTER_API_KEY) {
    const fromFile = loadLocalEnv(rootDir, {});
    if (fromFile.FREE_LLM_ROUTER_API_KEY) localEnv.FREE_LLM_ROUTER_API_KEY = fromFile.FREE_LLM_ROUTER_API_KEY;
  }
  const cfg = safeJson(routerConfigPath(localEnv)) || {};
  const port = Number(cfg.port) > 0 && Number(cfg.port) <= 65535 ? Number(cfg.port) : 4000;
  const key = findRouterKey(rootDir, localEnv) || readRouterConfigKey(localEnv);
  const root = `http://127.0.0.1:${port}`;
  const bundled = fs.existsSync(path.join(rootDir, "tools", "free-llm-router", "src", "setup.js"));
  return {
    configured: !!key,
    bundled,
    port,
    v1: `${root}/v1`,
    rootUrl: root,
    dashboardUrl: root,
    _key: key,
    _cfg: { ...cfg, host: "127.0.0.1", port, api_key: key },
  };
}

function findBinary(bin, { env = process.env, platform = process.platform, spawnSyncImpl = spawnSync } = {}) {
  try {
    const r = spawnSyncImpl(platform === "win32" ? "where" : "which", [bin], { encoding: "utf8", windowsHide: true, env });
    if (r && r.status === 0 && r.stdout) {
      const first = String(r.stdout).split(/\r?\n/).map((s) => s.trim()).find(Boolean);
      if (first) return first;
    }
  } catch { /* not on PATH */ }
  return "";
}

function isConfigured(id, file, routerRoot) {
  if (!file || !fs.existsSync(file)) return false;
  let text = "";
  try { text = fs.readFileSync(file, "utf8"); } catch { return false; }
  if (id === "claude") {
    const j = safeJson(file);
    const base = String(j?.env?.ANTHROPIC_BASE_URL || "");
    return base === routerRoot || base.startsWith(`${routerRoot}/`) || /^http:\/\/(127\.0\.0\.1|localhost):\d+/.test(base);
  }
  if (id === "opencode") {
    const j = safeJson(file);
    return !!(j && j.provider && j.provider["free-llm"]);
  }
  if (id === "crush") {
    const j = safeJson(file);
    return !!(j && j.providers && j.providers["free-llm"]);
  }
  // Codex and Aider use a fenced managed block.
  return text.includes("free-llm-router") || text.includes("free-llm");
}

/** Status for every supported tool. Never includes any key. */
export function listConnectTools({ rootDir, env = process.env, platform = process.platform, spawnSyncImpl = spawnSync } = {}) {
  if (!rootDir) throw new Error("rootDir is required.");
  const router = routerSettings(rootDir, env);
  const homeEnv = { ...env, HOME: homeFromEnv(env), USERPROFILE: homeFromEnv(env) };
  const tools = CONNECT_TOOLS.map((t) => {
    const agent = AGENTS[t.id] || {};
    const file = toolConfigPath(t.id, homeEnv);
    const binPath = findBinary(t.bin, { env: homeEnv, platform, spawnSyncImpl });
    return {
      id: t.id,
      name: agent.name || t.id,
      installed: !!binPath,
      path: binPath,
      configured: isConfigured(t.id, file, router.rootUrl),
      canSetup: typeof agent.apply === "function",
      launchOnly: typeof agent.apply !== "function",
    };
  });
  return {
    router: {
      configured: router.configured,
      bundled: router.bundled,
      port: router.port,
      baseUrl: router.v1,
      dashboardUrl: router.dashboardUrl,
      note: router.configured ? "Local router key is ready." : "Start Trust5 local AI once to create the router key.",
    },
    tools,
    note: "Setup edits the tool's own config and keeps a backup. Undo removes Trust5's block.",
  };
}

/** Apply or remove the router config for one tool. Never returns the key. */
export function setupConnectTool(toolId, { rootDir, env = process.env, remove = false, makeDefault = false } = {}) {
  const id = String(toolId || "").trim();
  const agent = AGENTS[id];
  if (!agent || typeof agent.apply !== "function") {
    throw new Error("That tool cannot be configured automatically. Use the router dashboard for its launch steps.");
  }
  const router = routerSettings(rootDir, env);
  if (!router.configured) throw new Error("Start Trust5 local AI once so the router key is created.");
  const result = agent.apply(router._cfg, { remove: !!remove, makeDefault: !!makeDefault && !remove });
  const out = { ok: true, id, name: agent.name || id, configured: !remove, note: String(result?.note || ""), file: String(result?.file || "") };
  const key = router._key;
  if (key && JSON.stringify(out).includes(key)) {
    // Defensive: a tool note should never echo the key.
    out.note = out.note.split(key).join("***");
  }
  return out;
}

function parseArgs(argv) {
  const out = { cmd: "list", tool: "", json: false, remove: false, makeDefault: false, root: "" };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") out.json = true;
    else if (a === "--remove") out.remove = true;
    else if (a === "--default") out.makeDefault = true;
    else if (a === "--root" && argv[i + 1]) out.root = path.resolve(argv[++i]);
    else if (!a.startsWith("-")) rest.push(a);
  }
  if (rest[0]) out.cmd = rest[0];
  if (rest[1]) out.tool = rest[1];
  return out;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  const rootDir = args.root || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  try {
    if (args.cmd === "list") {
      const list = listConnectTools({ rootDir });
      if (args.json) console.log(JSON.stringify(list, null, 2));
      else {
        console.log(list.router.note);
        for (const t of list.tools) {
          const state = t.installed ? (t.configured ? "connected" : "installed") : "not installed";
          console.log(`  ${t.name}: ${state}${t.canSetup ? "" : " (manual launch)"}`);
        }
      }
    } else if (args.cmd === "setup") {
      const r = setupConnectTool(args.tool, { rootDir, remove: args.remove, makeDefault: args.makeDefault });
      console.log(`${r.name}: ${r.note}`);
      if (r.file) console.log(`  ${r.file}`);
    } else {
      console.error("Usage: node tools/connect-tools.mjs list [--json] | setup <tool> [--remove] [--default]");
      process.exitCode = 1;
    }
  } catch (e) {
    console.error(e && e.message ? e.message : e);
    process.exitCode = 1;
  }
}
