#!/usr/bin/env node
// Download Node.js for Windows x64, verify SHA-256 against versions.lock.json
// and nodejs.org SHASUMS256.txt, then place node.exe in the Tauri binaries dir.
// Run: node scripts/prepare-node.mjs [--check]
// --check validates the lock and prints the URLs without downloading.

import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const lock = JSON.parse(readFileSync(join(root, "versions.lock.json"), "utf8"));
const version = lock.node;
const zipName = `node-v${version}-win-x64.zip`;
const baseUrl = `https://nodejs.org/dist/v${version}`;
const cacheDir = join(root, ".cache", "node");
const zipPath = join(cacheDir, zipName);
const shasumsPath = join(cacheDir, "SHASUMS256.txt");
const outDir = join(root, "apps", "desktop", "src-tauri", "binaries");
const outFile = join(outDir, "node-x86_64-pc-windows-msvc.exe");

function sha256File(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function fail(message) {
  console.error(`[prepare-node] FAIL: ${message}`);
  process.exit(1);
}

if (!/^\d+\.\d+\.\d+$/.test(version)) fail("versions.lock.json node is not an exact version");
if (!/^[a-f0-9]{64}$/.test(lock.nodeSha256)) fail("versions.lock.json nodeSha256 is invalid");

if (process.argv.includes("--check")) {
  console.log(`[prepare-node] OK: ${zipName} sha256=${lock.nodeSha256}`);
  console.log(`[prepare-node] URL: ${baseUrl}/${zipName}`);
  process.exit(0);
}

async function download(url, dest) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} returned HTTP ${res.status}`);
  const data = Buffer.from(await res.arrayBuffer());
  writeFileSync(dest, data);
  return data;
}

mkdirSync(cacheDir, { recursive: true });

if (!existsSync(shasumsPath)) {
  console.log(`[prepare-node] Downloading SHASUMS256.txt for Node ${version}...`);
  await download(`${baseUrl}/SHASUMS256.txt`, shasumsPath);
}
const shasums = readFileSync(shasumsPath, "utf8");
const line = shasums.split(/\r?\n/).find((l) => l.trim().endsWith(`  ${zipName}`) || l.trim().endsWith(` ${zipName}`));
const expectedLine = line ? line.trim().split(/\s+/)[0] : "";
if (!expectedLine) fail(`SHASUMS256.txt has no entry for ${zipName}`);
if (expectedLine !== lock.nodeSha256) fail(`versions.lock.json sha ${lock.nodeSha256} != SHASUMS256.txt ${expectedLine}`);

if (!existsSync(zipPath) || sha256File(zipPath) !== lock.nodeSha256) {
  console.log(`[prepare-node] Downloading ${zipName}...`);
  await download(`${baseUrl}/${zipName}`, zipPath);
}
const actual = sha256File(zipPath);
if (actual !== lock.nodeSha256) fail(`downloaded ${zipName} sha256 ${actual} != ${lock.nodeSha256}`);

const extractDir = join(cacheDir, `extract-${process.pid}`);
rmSync(extractDir, { recursive: true, force: true });
mkdirSync(extractDir, { recursive: true });
try {
  if (process.platform === "win32") {
    execFileSync("powershell.exe", ["-NoLogo", "-NoProfile", "-Command", `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`], { stdio: "inherit" });
  } else {
    execFileSync("unzip", ["-q", "-o", zipPath, "-d", extractDir], { stdio: "inherit" });
  }
  const extracted = join(extractDir, `node-v${version}-win-x64`, "node.exe");
  if (!existsSync(extracted) || statSync(extracted).size < 1024 * 1024) fail(`node.exe missing or too small in ${zipName}`);
  mkdirSync(outDir, { recursive: true });
  copyFileSync(extracted, outFile);
  console.log(`[prepare-node] OK: ${outFile}`);
} finally {
  rmSync(extractDir, { recursive: true, force: true });
}
