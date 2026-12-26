#!/usr/bin/env node
// Rotate the local Free-LLM Router API key.
//
// The new key is written to .env (FREE_LLM_ROUTER_API_KEY), the router config
// when it exists, and the extension key file. The key is never printed.
// Restart Trust5 (or Windows) after rotating so the running router uses it.
//
// Usage: node tools/rotate-router-key.mjs [--root <Trust5 folder>]

import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  loadLocalEnv,
  parseEnvFile,
  routerConfigPath,
  writeBuiltinRouterKey,
} from "./start-local-ai.mjs";
import { mergeEnvValues } from "./setup-local-ai.mjs";

/** Make a new router key in the same format as the router's own keys. */
export function generateRouterKey(randomBytesImpl = randomBytes) {
  return `fllm-${randomBytesImpl(20).toString("hex")}`;
}

/**
 * Replace the router key everywhere Trust5 keeps it. Returns what changed,
 * never the key. Throws when the key cannot be written to .env.
 */
export function rotateRouterKey(rootDir, env = loadLocalEnv(rootDir, process.env), { generate = generateRouterKey } = {}) {
  if (!rootDir) throw new Error("rootDir is required.");
  const key = String(generate() || "");
  if (!/^[A-Za-z0-9_.-]{8,200}$/.test(key)) throw new Error("The new router key has an invalid format.");
  const envFile = path.join(rootDir, ".env");
  let before = "";
  try { before = fs.readFileSync(envFile, "utf8"); } catch { /* new file */ }
  const next = mergeEnvValues(before, { FREE_LLM_ROUTER_API_KEY: key });
  fs.mkdirSync(path.dirname(envFile), { recursive: true });
  fs.writeFileSync(envFile, next, { mode: 0o600 });
  try { fs.chmodSync(envFile, 0o600); } catch { /* Windows ignores POSIX mode */ }

  const envFor = { ...env, FREE_LLM_ROUTER_API_KEY: key };
  let changedConfig = false;
  const cfgFile = routerConfigPath(envFor);
  try {
    if (fs.existsSync(cfgFile)) {
      const json = JSON.parse(fs.readFileSync(cfgFile, "utf8"));
      if (json && typeof json === "object") {
        json.api_key = key;
        fs.writeFileSync(cfgFile, JSON.stringify(json, null, 2) + "\n", { mode: 0o600 });
        try { fs.chmodSync(cfgFile, 0o600); } catch { /* Windows ignores POSIX mode */ }
        changedConfig = true;
      }
    }
  } catch { /* the router will get the new key from .env on the next start */ }

  // Keep other .env values in the key file (for example the AI/ML API key).
  const mergedEnv = { ...env, ...parseEnvFile(next), FREE_LLM_ROUTER_API_KEY: key };
  delete mergedEnv.LLM7_API_KEY;
  for (const name of Object.keys(mergedEnv)) {
    if (/^FREE_LLM_KEY_LLM7/.test(name)) delete mergedEnv[name];
  }
  const changedKeyFile = writeBuiltinRouterKey(rootDir, key, mergedEnv);
  return { ok: true, changedEnv: true, changedConfig, changedKeyFile };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const argv = process.argv.slice(2);
  let rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--root" && argv[i + 1]) rootDir = path.resolve(argv[++i]);
  }
  try {
    const result = rotateRouterKey(rootDir);
    console.log("Router key rotated. The new key is saved in .env and the extension key file.");
    if (result.changedConfig) console.log("Router config updated.");
    console.log("Restart Trust5 (or Windows) so the running router uses the new key.");
  } catch (e) {
    console.error("Could not rotate the router key:", e && e.message ? e.message : e);
    process.exitCode = 1;
  }
}
