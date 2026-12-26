#!/usr/bin/env node
// Trust5 Update Manager CLI.
//
//   node service/updater/cli.mjs status
//   node service/updater/cli.mjs check
//   node service/updater/cli.mjs update companion
//   node service/updater/cli.mjs rollback companion
//   node service/updater/cli.mjs channel stable|beta
//
// Config: updater.config.json (or the path in TRUST5_UPDATER_CONFIG / argv[3]).
// Relative folders in the config are resolved from the config file's folder.

import { readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { UpdateManager } from "./manager.mjs";

function loadConfig(path) {
  const full = resolve(path || process.env.TRUST5_UPDATER_CONFIG || "updater.config.json");
  const raw = JSON.parse(readFileSync(full, "utf8"));
  const base = dirname(full);
  const fix = (p) => (p && !isAbsolute(p) ? join(base, p) : p);
  const components = {};
  for (const [name, c] of Object.entries(raw.components || {})) {
    components[name] = {
      ...c,
      dir: fix(c.dir),
      pidFile: c.pidFile ? fix(c.pidFile) : undefined,
      cwd: c.cwd ? fix(c.cwd) : undefined,
    };
  }
  return {
    ...raw,
    dataDir: fix(raw.dataDir || ".trust5-data"),
    components,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const configIdx = args.indexOf("--config");
  let configPath = process.env.TRUST5_UPDATER_CONFIG || "";
  if (configIdx >= 0) {
    configPath = args[configIdx + 1];
    args.splice(configIdx, 2);
  }
  if (!configPath) configPath = join(process.cwd(), "updater.config.json");
  const cfg = loadConfig(configPath);
  const manager = new UpdateManager(cfg);
  const [cmd = "status", arg = ""] = args;
  let result;
  switch (cmd) {
    case "status":
      result = manager.status();
      break;
    case "check":
      result = await manager.check();
      break;
    case "update":
      if (!arg) throw new Error("Usage: update <component>");
      result = await manager.update(arg);
      break;
    case "rollback":
      if (!arg) throw new Error("Usage: rollback <component>");
      result = await manager.rollback(arg);
      break;
    case "channel":
      if (!["stable", "beta"].includes(arg)) throw new Error("Usage: channel stable|beta");
      result = manager.setChannel(arg);
      break;
    default:
      throw new Error(`Unknown command: ${cmd}`);
  }
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result && result.ok === false ? 1 : 0;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  main().catch((e) => {
    console.error(e && e.message ? e.message : e);
    process.exitCode = 1;
  });
}
