// Trust5 startup path: one wrapper starts the helper and Companion, makes the
// Companion's local pairing secret, and verifies health for both and the
// scanner. The Companion tests here run the real server on a test port.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  pairWithLocalCompanion,
  companionCandidates,
  isLoopbackCompanionUrl,
  DEFAULT_COMPANION_URL,
  COMPANION_PAIR_HEADER,
  COMPANION_EXTENSION_ID_HEADER,
} from "../src/common/companion-pair.js";
import { ensureCompanionSecret, startTrust5Stack } from "../service/startup-wrapper.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const EXT = "abcdefghijklmnopabcdefghijklmnop";

async function waitFor(check, ms = 10000, poll = 150) {
  const end = Date.now() + ms;
  do {
    try {
      const value = await check();
      if (value) return value;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, poll));
  } while (Date.now() < end);
  return null;
}

function killTree(pid) {
  if (!pid) return;
  try { process.kill(pid, "SIGTERM"); } catch { /* gone */ }
}

test("Companion pairing uses loopback, the custom header and the extension id", async () => {
  assert.equal(isLoopbackCompanionUrl("http://127.0.0.1:43127"), true);
  assert.equal(isLoopbackCompanionUrl("https://remote.example"), false);
  assert.deepEqual(companionCandidates({}), [DEFAULT_COMPANION_URL]);
  assert.deepEqual(companionCandidates({ baseUrl: "http://127.0.0.1:43130/" }), ["http://127.0.0.1:43130", DEFAULT_COMPANION_URL]);
  assert.deepEqual(companionCandidates({ baseUrl: "https://remote.example" }), [], "never pair with a remote Companion");

  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, headers: opts.headers });
    return {
      ok: true,
      async json() {
        return { ok: true, service: "trust5-companion", baseUrl: "http://127.0.0.1:43127", token: "c".repeat(64), scanner: { connected: true, endpoint: "/v1/system/scan" } };
      },
    };
  };
  const paired = await pairWithLocalCompanion({ extensionId: EXT, fetchImpl });
  assert.equal(paired.token, "c".repeat(64));
  assert.equal(paired.scanner.connected, true);
  assert.equal(calls[0].url, `${DEFAULT_COMPANION_URL}/v1/pair`);
  assert.equal(calls[0].headers[COMPANION_PAIR_HEADER], "1");
  assert.equal(calls[0].headers[COMPANION_EXTENSION_ID_HEADER], EXT);
  const none = await pairWithLocalCompanion({ fetchImpl: async () => ({ ok: false, status: 403, async json() { return {}; } }) });
  assert.equal(none, null);
});

test("companion secret is generated once and kept private", () => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-secret-"));
  try {
    const first = ensureCompanionSecret({ dataDir: dir });
    assert.equal(first.created, true);
    assert.equal(first.token.length, 64);
    assert.equal(existsSync(first.filePath), true);
    const second = ensureCompanionSecret({ dataDir: dir });
    assert.equal(second.created, false);
    assert.equal(second.token, first.token);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Companion starts with no token env, pairs automatically and reports scanner connected", async () => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-companion-auto-"));
  const port = 47953;
  const base = `http://127.0.0.1:${port}`;
  const env = { ...process.env, TRUST5_DATA_DIR: dir, TRUST5_COMPANION_PORT: String(port), TRUST5_AUTO_START_WORKER: "0" };
  delete env.TRUST5_COMPANION_TOKEN;
  delete env.TRUST5_EXTENSION_ID;
  const child = spawn(process.execPath, [join(root, "tools/trust5-companion/src/server.js")], {
    cwd: join(root, "tools/trust5-companion"),
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  child.stdout.on("data", (c) => { stdout += c; });
  try {
    const health = await waitFor(async () => {
      const res = await fetch(`${base}/v1/health`);
      return res.ok ? res.json() : null;
    });
    assert.ok(health, "Companion became healthy with no token environment variable");
    assert.equal(health.authenticated, true);
    assert.equal(health.scanner.connected, true);
    assert.equal(health.scanner.endpoint, "/v1/system/scan");

    const secret = readFileSync(join(dir, "pairing-secret.txt"), "utf8").trim();
    assert.equal(secret.length, 64);
    assert.equal(stdout.includes(secret), false, "pairing secret must not be printed");

    const forbidden = await fetch(`${base}/v1/pair`);
    assert.equal(forbidden.status, 403);
    const pairRes = await fetch(`${base}/v1/pair`, {
      headers: { [COMPANION_PAIR_HEADER]: "1", [COMPANION_EXTENSION_ID_HEADER]: EXT },
    });
    assert.equal(pairRes.status, 200);
    const paired = await pairRes.json();
    assert.equal(paired.ok, true);
    assert.equal(paired.service, "trust5-companion");
    assert.equal(paired.token, secret);
    assert.equal(paired.scanner.connected, true);
    assert.equal(readFileSync(join(dir, "extension-id.txt"), "utf8").trim(), EXT);

    // After pairing, the extension origin is allowed and the scanner route
    // works with the generated token.
    const origin = `chrome-extension://${EXT}`;
    const authedHealth = await fetch(`${base}/v1/health`, { headers: { Origin: origin } });
    assert.equal(authedHealth.status, 200);
    assert.equal(authedHealth.headers.get("access-control-allow-origin"), origin);
    const scanRes = await fetch(`${base}/v1/system/scan`, {
      headers: { Origin: origin, Authorization: `Bearer ${secret}` },
    });
    assert.equal(scanRes.status, 200);
    const scan = await scanRes.json();
    assert.equal(scan.scan.schemaVersion, 1);
  } finally {
    killTree(child.pid);
    await new Promise((r) => setTimeout(r, 250));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Trust5 startup wrapper starts helper and Companion and verifies health", async () => {
  const helperDir = mkdtempSync(join(tmpdir(), "trust5-wrap-helper-"));
  const companionDir = mkdtempSync(join(tmpdir(), "trust5-wrap-comp-"));
  const helperPort = 47954;
  const companionPort = 47955;
  const result = await startTrust5Stack({
    rootDir: root,
    env: {
      ...process.env,
      TRUST5_PORT: String(helperPort),
      TRUST5_COMPANION_PORT: String(companionPort),
      TRUST5_DATA_DIR: helperDir,
      TRUST5_COMPANION_DATA_DIR: companionDir,
    },
  });
  try {
    assert.equal(result.ok, true, result.error || "startup failed");
    assert.equal(result.helper.ok, true);
    assert.equal(result.helper.scanner, true);
    assert.equal(result.companion.ok, true);
    assert.equal(result.companion.scanner, true);
    const secret = readFileSync(join(companionDir, "pairing-secret.txt"), "utf8").trim();
    assert.equal(secret.length, 64);
    assert.equal(JSON.stringify(result).includes(secret), false, "wrapper result never contains the secret");
    const helperHealth = await (await fetch(`http://127.0.0.1:${helperPort}/health`)).json();
    assert.equal(helperHealth.service, "trust5-service");
    assert.equal(helperHealth.scanner, true);
    const companionHealth = await (await fetch(`http://127.0.0.1:${companionPort}/v1/health`)).json();
    assert.equal(companionHealth.service, "trust5-companion");
    assert.equal(companionHealth.scanner.connected, true);
    assert.equal(companionHealth.authenticated, true);
  } finally {
    killTree(result.pids.helper);
    killTree(result.pids.companion);
    await new Promise((r) => setTimeout(r, 250));
    rmSync(helperDir, { recursive: true, force: true });
    rmSync(companionDir, { recursive: true, force: true });
  }
});
