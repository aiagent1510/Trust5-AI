// Register per-user Windows native messaging hosts so the Trust5 extension
// can start the local helper and use the Trust5 bridge. The helper host starts
// the local helper. The bridge host reads the shared vault and passes provider
// data between the helper, the desktop app and the extension.
//
// Chrome requires an exact extension id in allowed_origins (no wildcards), so
// the helper registers the id it receives during /pair. The registry writes
// are per-user (HKCU) and need no admin rights.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { STORE_EXTENSION_ID } from "../tools/extension-id.mjs";

export { STORE_EXTENSION_ID };
export const NATIVE_HELPER_HOST_NAME = "com.trust5.helper";
export const NATIVE_HELPER_CMD = "Trust5-Native-Host.cmd";
export const NATIVE_BRIDGE_HOST_NAME = "co.uk.trustfive.bridge";
export const NATIVE_BRIDGE_CMD = "Trust5-Bridge-Host.cmd";

const EXTENSION_ID_RE = /^[a-p]{32}$/;

function validId(value) {
  return EXTENSION_ID_RE.test(String(value || ""));
}

function validIds(extensionId, extensionIds) {
  const list = [];
  for (const id of [extensionId, ...(Array.isArray(extensionIds) ? extensionIds : [])]) {
    const s = String(id || "").trim();
    if (validId(s) && !list.includes(s)) list.push(s);
  }
  return list;
}

export function buildNativeHostManifest({ extensionId, extensionIds = [], hostPath }) {
  const ids = validIds(extensionId, extensionIds);
  if (!ids.length || !hostPath) return null;
  return {
    name: NATIVE_HELPER_HOST_NAME,
    description: "Trust5 helper starter",
    path: String(hostPath),
    type: "stdio",
    allowed_origins: ids.map((id) => `chrome-extension://${id}/`),
  };
}

export function buildNativeBridgeManifest({ extensionId, extensionIds = [], hostPath }) {
  const ids = validIds(extensionId, extensionIds);
  if (!ids.length || !hostPath) return null;
  return {
    name: NATIVE_BRIDGE_HOST_NAME,
    description: "Trust5 shared-vault bridge",
    path: String(hostPath),
    type: "stdio",
    allowed_origins: ids.map((id) => `chrome-extension://${id}/`),
  };
}

const registryKeys = (hostName) => [
  `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${hostName}`,
  `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${hostName}`,
  `HKCU\\Software\\Chromium\\NativeMessagingHosts\\${hostName}`,
];

const REGISTRY_KEYS = registryKeys(NATIVE_HELPER_HOST_NAME);
const BRIDGE_REGISTRY_KEYS = registryKeys(NATIVE_BRIDGE_HOST_NAME);

function registerHost({
  extensionId,
  extensionIds,
  dataDir,
  rootDir,
  platform = process.platform,
  run = execFileSync,
  exists = existsSync,
  mkdir = (dir) => mkdirSync(dir, { recursive: true }),
  write = writeFileSync,
  hostName,
  cmdName,
  keys,
  buildManifest,
}) {
  if (platform !== "win32") return false;
  if (!validIds(extensionId, extensionIds).length || !dataDir || !rootDir) return false;
  try {
    const hostPath = resolve(rootDir, cmdName);
    if (!exists(hostPath)) return false;
    const manifest = buildManifest({ extensionId, extensionIds, hostPath });
    if (!manifest) return false;
    mkdir(dataDir);
    const manifestPath = resolve(dataDir, `${hostName}.json`);
    write(manifestPath, JSON.stringify(manifest, null, 2), { mode: 0o600 });
    for (const key of keys) {
      run(
        "reg.exe",
        ["add", key, "/ve", "/t", "REG_SZ", "/d", manifestPath, "/f"],
        { stdio: "ignore", windowsHide: true },
      );
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Write the helper host manifest and register it for the current Windows user.
 * Returns true only when the manifest was written and every registry write
 * succeeded. Never throws. Does nothing outside Windows or when the launcher
 * file is missing (for example a partial copy).
 */
export function registerNativeHelperHost(opts = {}) {
  return registerHost({
    ...opts,
    hostName: NATIVE_HELPER_HOST_NAME,
    cmdName: NATIVE_HELPER_CMD,
    keys: REGISTRY_KEYS,
    buildManifest: buildNativeHostManifest,
  });
}

/**
 * Register the Trust5 shared-vault bridge host for one or more extension ids.
 * Same safety rules as the helper host: per-user registry only, exact ids only.
 */
export function registerNativeBridgeHost(opts = {}) {
  return registerHost({
    ...opts,
    hostName: NATIVE_BRIDGE_HOST_NAME,
    cmdName: NATIVE_BRIDGE_CMD,
    keys: BRIDGE_REGISTRY_KEYS,
    buildManifest: buildNativeBridgeManifest,
  });
}

/** Register both hosts. Returns { helper, bridge }. */
export function registerNativeHosts(opts = {}) {
  return {
    helper: registerNativeHelperHost(opts),
    bridge: registerNativeBridgeHost(opts),
  };
}
