#!/usr/bin/env node
// Scanner sidecar entry point.
// Usage: node src/index.js --port 0
// Prints "READY <port>" as the first stdout line, then serves the loopback API.

import process from "node:process";
import { startScannerServer } from "./server.js";

function argValue(name, fallback = "") {
  const i = process.argv.indexOf(name);
  if (i >= 0 && i + 1 < process.argv.length) return process.argv[i + 1];
  const prefix = `${name}=`;
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : fallback;
}

const port = Number(argValue("--port", "0")) || 0;
const dataDir = argValue("--data-dir", "") || undefined;

async function main() {
  try {
    const started = await startScannerServer({ port, dataDir });
    process.stdout.write(`READY ${started.port}\n`);
    const shutdown = async () => {
      try { await started.close(); } catch { /* ignore */ }
      process.exit(0);
    };
    process.on("SIGTERM", shutdown);
    process.on("SIGINT", shutdown);
    process.stdin.on("end", shutdown);
    process.stdin.resume();
  } catch (e) {
    // Never print paths that could contain secrets or a full stack trace.
    process.stderr.write(`scanner failed to start: ${String((e && e.code) || (e && e.name) || "error")}\n`);
    process.exit(1);
  }
}

main();
