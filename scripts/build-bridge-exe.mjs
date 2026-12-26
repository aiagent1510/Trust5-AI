#!/usr/bin/env node
// Build trustfive-bridge.exe for Windows x64.
// 1. esbuild bundles packages/bridge/src/index.js (ESM, node:sqlite external) to CJS.
// 2. @yao-pkg/pkg wraps the CJS bundle with a pinned Node runtime.
// Both tools are pinned in versions.lock.json and run with npx (not runtime deps).

import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const lock = JSON.parse(readFileSync(join(root, "versions.lock.json"), "utf8"));
const outDir = join(root, "apps", "desktop", "src-tauri", "resources", "bridge");
const buildDir = join(root, "build", "bridge");
const bundle = join(buildDir, "trustfive-bridge.cjs");
const exe = join(outDir, "trustfive-bridge.exe");

mkdirSync(buildDir, { recursive: true });
mkdirSync(outDir, { recursive: true });

const npx = process.platform === "win32" ? "npx.cmd" : "npx";
console.log(`[build-bridge] Bundling with esbuild ${lock.esbuild}...`);
execFileSync(
  npx,
  [
    "--yes",
    `esbuild@${lock.esbuild}`,
    join(root, "packages", "bridge", "src", "index.js"),
    "--bundle",
    "--platform=node",
    "--format=cjs",
    "--target=node24",
    "--external:node:*",
    `--outfile=${bundle}`,
  ],
  { cwd: root, stdio: "inherit" },
);

if (!existsSync(bundle)) throw new Error("esbuild did not create the bridge bundle");
console.log(`[build-bridge] Packaging exe with @yao-pkg/pkg ${lock.pkg}...`);
execFileSync(
  npx,
  [
    "--yes",
    `@yao-pkg/pkg@${lock.pkg}`,
    bundle,
    "--targets",
    "node24-win-x64",
    "--output",
    exe,
  ],
  { cwd: root, stdio: "inherit" },
);

if (!existsSync(exe) || statSync(exe).size < 100000) {
  throw new Error("pkg did not create trustfive-bridge.exe");
}
copyFileSync(join(root, "packages", "bridge", "trustfive-bridge.json.template"), join(outDir, "trustfive-bridge.json.template"));
console.log(`[build-bridge] OK: ${exe}`);
