#!/usr/bin/env node
// Fail the build if any pinned version drifts from versions.lock.json.
// Run: node scripts/verify-pins.mjs [--online]
// --online also checks the Node SHA-256 against nodejs.org SHASUMS256.txt.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const errors = [];

function readText(rel) {
  const file = join(root, rel);
  if (!existsSync(file)) {
    errors.push(`missing file: ${rel}`);
    return "";
  }
  return readFileSync(file, "utf8");
}

function readJson(rel) {
  const text = readText(rel);
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch (e) {
    errors.push(`invalid JSON in ${rel}: ${e.message}`);
    return null;
  }
}

function extensionIdFromKey(key) {
  const der = Buffer.from(String(key || ""), "base64");
  const hex = createHash("sha256").update(der).digest("hex").slice(0, 32);
  return [...hex].map((ch) => String.fromCharCode(97 + parseInt(ch, 16))).join("");
}

const lock = readJson("versions.lock.json");
if (!lock) {
  console.error("[verify-pins] versions.lock.json is missing or invalid.");
  process.exit(1);
}

function expect(cond, message) {
  if (!cond) errors.push(message);
}

expect(/^\d+\.\d+\.\d+$/.test(String(lock.node || "")), "versions.lock.json node pin must be an exact version");
expect(/^[a-f0-9]{64}$/.test(String(lock.nodeSha256 || "")), "versions.lock.json nodeSha256 must be 64 lowercase hex characters");
expect(lock.nsis === "bundled", "versions.lock.json nsis must be \"bundled\"");
expect(lock.windowsTarget === "x86_64-pc-windows-msvc", "versions.lock.json windowsTarget must be x86_64-pc-windows-msvc");
expect(/^[a-p]{32}$/.test(String(lock.extensionId || "")), "versions.lock.json extensionId must be 32 lowercase a-p characters");

// Root extension manifest and the apps/extension copy.
const rootManifest = readJson("manifest.json");
if (rootManifest) {
  expect(rootManifest.version === lock.extensionVersion, `manifest.json version ${rootManifest.version} != versions.lock.json ${lock.extensionVersion}`);
  const perms = Array.isArray(rootManifest.permissions) ? rootManifest.permissions : [];
  expect(perms.includes("nativeMessaging"), "manifest.json must include nativeMessaging permission");
  expect(perms.includes("storage"), "manifest.json must include storage permission");
  expect(rootManifest.key, "manifest.json must include a fixed key so the extension id is stable");
  if (rootManifest.key) {
    const derived = extensionIdFromKey(rootManifest.key);
    expect(derived === lock.extensionId, `manifest.json key derives ${derived}, not versions.lock.json extensionId ${lock.extensionId}`);
  }
}
const copyManifest = readJson("apps/extension/manifest.json");
if (copyManifest) {
  expect(copyManifest.version === (rootManifest && rootManifest.version), "apps/extension/manifest.json version differs from root manifest.json");
  expect(copyManifest.key === (rootManifest && rootManifest.key), "apps/extension/manifest.json key differs from root manifest.json");
  const perms = Array.isArray(copyManifest.permissions) ? copyManifest.permissions : [];
  expect(perms.includes("nativeMessaging"), "apps/extension/manifest.json must include nativeMessaging");
}

// Tauri frontend package pins.
const desktopPkg = readJson("apps/desktop/package.json");
if (desktopPkg) {
  expect(desktopPkg.version === lock.agentVersion, `apps/desktop/package.json version ${desktopPkg.version} != ${lock.agentVersion}`);
  expect(desktopPkg.dependencies?.["@tauri-apps/api"] === lock.tauriApi, `@tauri-apps/api pin ${desktopPkg.dependencies?.["@tauri-apps/api"]} != ${lock.tauriApi}`);
  expect(desktopPkg.devDependencies?.["@tauri-apps/cli"] === lock.tauriCli, `@tauri-apps/cli pin ${desktopPkg.devDependencies?.["@tauri-apps/cli"]} != ${lock.tauriCli}`);
}

// Cargo exact pins.
const cargo = readText("apps/desktop/src-tauri/Cargo.toml");
if (cargo) {
  expect(cargo.includes(`version = "${lock.agentVersion}"`), `Cargo.toml package version must be ${lock.agentVersion}`);
  expect(new RegExp(`tauri\\s*=\\s*\\{\\s*version\\s*=\\s*"=${lock.tauriCrate.replace(/\./g, "\\.")}"`).test(cargo), `Cargo.toml tauri crate must be pinned to =${lock.tauriCrate}`);
  expect(new RegExp(`tauri-build\\s*=\\s*\\{\\s*version\\s*=\\s*"=${lock.tauriCrate.replace(/\./g, "\\.")}"`).test(cargo), `Cargo.toml tauri-build must be pinned to =${lock.tauriCrate}`);
}

// Tauri config.
const conf = readJson("apps/desktop/src-tauri/tauri.conf.json");
if (conf) {
  expect(conf.productName === lock.productName, `tauri.conf.json productName must be ${lock.productName}`);
  expect(conf.version === lock.agentVersion, `tauri.conf.json version must be ${lock.agentVersion}`);
  expect(conf.identifier === "co.uk.trustfive.agent", "tauri.conf.json identifier must be co.uk.trustfive.agent");
  expect(Array.isArray(conf.bundle?.targets) && conf.bundle.targets.includes("nsis"), "tauri.conf.json must target nsis");
  expect(Array.isArray(conf.bundle?.externalBin) && conf.bundle.externalBin.includes("binaries/node"), "tauri.conf.json must bundle binaries/node sidecar");
  const resources = Array.isArray(conf.bundle?.resources) ? conf.bundle.resources : [];
  expect(resources.some((r) => String(r).includes("resources/scanner")), "tauri.conf.json must bundle resources/scanner");
  expect(resources.some((r) => String(r).includes("resources/bridge")), "tauri.conf.json must bundle resources/bridge");
  expect(conf.bundle?.windows?.nsis?.installMode === "currentUser", "tauri.conf.json must use currentUser NSIS install");
}

// Extension id in bridge, hooks and Rust.
const bridgeConfig = readText("packages/bridge/src/config.js");
expect(bridgeConfig.includes(`DEFAULT_EXTENSION_ID = "${lock.extensionId}"`), "packages/bridge/src/config.js DEFAULT_EXTENSION_ID does not match versions.lock.json");
const hooks = readText("apps/desktop/src-tauri/windows/hooks.nsh");
expect(hooks.includes(`chrome-extension://${lock.extensionId}/`), "hooks.nsh TF_EXT_ID does not match versions.lock.json extensionId");
expect(hooks.includes(lock.bridgeHost), "hooks.nsh must use the bridge host name from versions.lock.json");
expect(!hooks.includes("__EXTENSION_ID__"), "hooks.nsh must not contain __EXTENSION_ID__");
const rustLib = readText("apps/desktop/src-tauri/src/lib.rs");
expect(rustLib.includes(`EXPECTED_EXTENSION_ID: &str = "${lock.extensionId}"`), "Rust EXPECTED_EXTENSION_ID does not match versions.lock.json");

// Templates keep placeholders; built manifests must not.
const template = readText("packages/bridge/trustfive-bridge.json.template");
expect(template.includes("__EXTENSION_ID__"), "bridge manifest template must contain __EXTENSION_ID__");
expect(template.includes("__BRIDGE_EXE_ABSOLUTE_PATH__"), "bridge manifest template must contain __BRIDGE_EXE_ABSOLUTE_PATH__");

function scanBuiltManifests(dir) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    let st;
    try { st = statSync(full); } catch { continue; }
    if (st.isDirectory()) {
      if (name === "target" || name === "node_modules" || name === ".git") continue;
      scanBuiltManifests(full);
    } else if (name === "trustfive-bridge.json") {
      const text = readFileSync(full, "utf8");
      if (text.includes("__EXTENSION_ID__") || text.includes("__BRIDGE_EXE_ABSOLUTE_PATH__")) {
        errors.push(`built manifest still contains a placeholder: ${full}`);
      }
    }
  }
}
scanBuiltManifests(join(root, "apps"));

if (process.argv.includes("--online")) {
  try {
    const res = await fetch(`https://nodejs.org/dist/v${lock.node}/SHASUMS256.txt`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    const line = text.split(/\r?\n/).find((l) => l.endsWith(`node-v${lock.node}-win-x64.zip`));
    const sha = line ? line.split(/\s+/)[0] : "";
    expect(sha === lock.nodeSha256, `nodeSha256 does not match nodejs.org SHASUMS256.txt for v${lock.node}`);
  } catch (e) {
    errors.push(`online SHA-256 check failed: ${e.message}`);
  }
}

if (errors.length) {
  for (const error of errors) console.error(`[verify-pins] FAIL: ${error}`);
  process.exit(1);
}
console.log(`[verify-pins] OK: Node ${lock.node}, Tauri ${lock.tauriCrate}, extension ${lock.extensionId}`);
