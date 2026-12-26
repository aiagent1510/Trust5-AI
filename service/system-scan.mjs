// PC / Laptop System Scanner for the local Trust5 service.
//
// Uses the read-only scanner from the Trust5 Companion
// (tools/trust5-companion/src/systemScan.js, the same code as the GitHub
// PC-SYSTEM-SCANNER feature). It inventories only the computer it runs on:
// CPU, memory, GPU, disks, local AI model services on fixed loopback ports,
// known installed AI/dev apps, developer tools and network interfaces.
// It does not read keys, passwords, cookies, environment values or documents.

import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createSystemScanner } = require("../tools/trust5-companion/src/systemScan.js");

export const SYSTEM_SCAN_SCOPE = "This computer only. No network discovery, credential inspection, file-content scanning or remote access is performed.";

/**
 * Run one read-only system scan. `options.scanner` lets tests inject a fake
 * scanner; every other option is passed to createSystemScanner (os, fs,
 * fetch, execFile, scanStorage, platform, env).
 */
export async function runSystemScan(options = {}) {
  const opts = options && typeof options === "object" ? { ...options } : {};
  const scanner = opts.scanner || createSystemScanner(opts);
  if (!scanner || typeof scanner.scan !== "function") throw new Error("System scanner is not available.");
  const result = await scanner.scan();
  if (!result || typeof result !== "object") throw new Error("System scan returned no data.");
  return result;
}
