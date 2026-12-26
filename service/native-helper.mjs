// Chrome native messaging host: starts the Trust5 helper when the extension
// calls connectNative("com.trust5.helper"). Chrome starts this script through
// Trust5-Native-Host.cmd. The host only starts service/server.mjs (if it is
// not already healthy), replies with one framed JSON message, and exits.
// Stdout is reserved for native messaging frames: never log to stdout here.

import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { resolveDataDir } from "./data-dir.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const rootDir = dirname(here);
const port = Number(process.env.TRUST5_PORT || 47800);
const healthUrl = `http://127.0.0.1:${port}/health`;
const dataDir = resolveDataDir({ rootDir });

function log(line) {
  try {
    mkdirSync(dataDir, { recursive: true });
    appendFileSync(join(dataDir, "helper.log"), `${new Date().toISOString()} native-host: ${line}\n`);
  } catch {
    /* logging is best effort */
  }
}

async function healthy(timeoutMs = 1200) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch { /* ignore */ } }, timeoutMs);
  try {
    const res = await fetch(healthUrl, { cache: "no-store", signal: ctrl.signal });
    if (!res.ok) return false;
    const body = await res.json();
    return !!(body && body.ok === true && body.service === "trust5-service");
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function writeFrame(payload, code = 0) {
  const data = Buffer.from(JSON.stringify(payload));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(data.length, 0);
  const frame = Buffer.concat([header, data]);
  try {
    process.stdout.write(frame, () => setTimeout(() => process.exit(code), 150));
  } catch {
    process.exit(code);
  }
}

async function main() {
  if (await healthy()) {
    writeFrame({ ok: true, alreadyRunning: true });
    return;
  }
  let childPid = 0;
  try {
    const child = spawn(process.execPath, ["service/server.mjs"], {
      cwd: rootDir,
      env: { ...process.env, TRUST5_PORT: String(port), TRUST5_DATA_DIR: dataDir },
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    childPid = child.pid || 0;
    child.on("error", (e) => log(`spawn error: ${e && e.message ? e.message : e}`));
    child.unref();
  } catch (e) {
    log(`could not start helper: ${e && e.message ? e.message : e}`);
    writeFrame({ ok: false, error: "Could not start the Trust5 helper." }, 1);
    return;
  }
  const deadline = Date.now() + 9000;
  while (Date.now() < deadline) {
    if (await healthy(800)) {
      const reply = { ok: true, alreadyRunning: false };
      if (process.env.TRUST5_NATIVE_REPORT_PID === "1") reply.pid = childPid;
      writeFrame(reply);
      return;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  log("helper did not become healthy within 9 seconds");
  writeFrame({ ok: false, error: "The Trust5 helper did not start." }, 1);
}

main().catch((e) => {
  log(`unexpected error: ${e && e.message ? e.message : e}`);
  writeFrame({ ok: false, error: "The Trust5 helper could not start." }, 1);
});
