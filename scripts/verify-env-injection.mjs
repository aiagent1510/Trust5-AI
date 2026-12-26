#!/usr/bin/env node
// Verify desktop env fan-out: decrypt the vault, inject provider keys into a
// child process environment, and print only "present" or "missing". The key
// value never prints.
// Run: node scripts/verify-env-injection.mjs [ENV_VAR_NAME] [--data-dir DIR]

import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openVault } from "../packages/vault/src/index.mjs";

const args = process.argv.slice(2);
let envName = "OPENAI_API_KEY";
let dataDir;
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === "--data-dir") { dataDir = args[i + 1]; i += 1; }
  else if (!args[i].startsWith("--")) envName = args[i];
}

const vault = openVault({ dataDir });
let pairs = [];
try {
  pairs = vault.providerEnvPairs();
} finally {
  vault.close();
}
const childEnv = { ...process.env };
for (const [name, value] of pairs) childEnv[name] = value;
const script = "process.stdout.write(process.env[process.argv[1]] ? 'present' : 'missing')";
const child = spawnSync(process.execPath, ["-e", script, envName], { env: childEnv, encoding: "utf8" });
if (child.status !== 0) {
  console.error("[verify-env-injection] child failed");
  process.exit(1);
}
console.log(`${envName}: ${child.stdout.trim()}`);
