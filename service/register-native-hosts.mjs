#!/usr/bin/env node
// Register the per-user Trust5 native messaging hosts from the command line.
//   node service/register-native-hosts.mjs [extension-id]
// Without an argument it reads .service-data/extension-id.txt (saved by /pair).
// This is for the portable zip and for repair after moving the Trust5 folder.

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { registerNativeHosts, STORE_EXTENSION_ID } from "./native-host-register.mjs";
import { resolveDataDir } from "./data-dir.mjs";

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));
const dataDir = resolveDataDir({ rootDir });
const idFile = join(dataDir, "extension-id.txt");

let extensionId = String(process.argv[2] || "").trim();
if (!/^[a-p]{32}$/.test(extensionId)) {
  extensionId = "";
  try { extensionId = readFileSync(idFile, "utf8").trim(); } catch { /* not paired yet */ }
}
// Always allow the official Chrome Web Store id too, so the store extension
// can wake the helper even before its first pairing.
if (!/^[a-p]{32}$/.test(extensionId)) extensionId = STORE_EXTENSION_ID;
if (process.platform !== "win32") {
  console.error("Native messaging host registration is for Windows. On this system nothing was changed.");
  process.exit(1);
}
mkdirSync(dataDir, { recursive: true });
const result = registerNativeHosts({ extensionId, extensionIds: [STORE_EXTENSION_ID], dataDir, rootDir });
console.log(JSON.stringify({
  helper: result.helper,
  bridge: result.bridge,
  extensionId,
  manifestDir: dataDir,
  note: result.helper && result.bridge ? "Native helper and bridge hosts are registered for this Windows user." : "One or more hosts could not be registered. Check that the Trust5 launcher .cmd files are in the Trust5 folder.",
}));
process.exit(result.helper && result.bridge ? 0 : 1);
