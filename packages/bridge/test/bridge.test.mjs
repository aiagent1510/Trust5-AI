import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { openVault } from "../../vault/src/vault.mjs";
import { encodeFrame, createFrameReader } from "../src/index.js";
import { DEFAULT_EXTENSION_ID, STORE_EXTENSION_ID, MAX_MESSAGE_BYTES, verifyCaller, resolveAllowedIds } from "../src/config.js";
import { FAKE_OPENAI, FAKE_ANTHROPIC } from "../../scanner/test/helpers.mjs";

function makeBridge(dataDir, extraEnv = {}) {
  return spawn(process.execPath, [resolve("packages/bridge/src/index.js")], {
    cwd: resolve("."),
    env: { ...process.env, TRUST5_DATA_DIR: dataDir, ...extraEnv },
    stdio: ["pipe", "pipe", "pipe"],
  });
}

function nextFrame(child, timeoutMs = 5000) {
  return new Promise((resolvePromise, reject) => {
    let buffer = Buffer.alloc(0);
    const timer = setTimeout(() => { cleanup(); reject(new Error("frame timeout")); }, timeoutMs);
    const decoder = createFrameReader({
      onMessage: (msg) => { cleanup(); resolvePromise(msg); },
      onOversized: () => { cleanup(); reject(new Error("oversized reply")); },
    });
    const onData = (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      decoder(chunk);
    };
    const onExit = (code) => { cleanup(); reject(new Error(`bridge exited early code=${code}`)); };
    function cleanup() {
      clearTimeout(timer);
      child.stdout.off("data", onData);
      child.off("exit", onExit);
    }
    child.stdout.on("data", onData);
    child.on("exit", onExit);
    if (buffer.length) decoder(buffer);
  });
}

function onceExit(child, timeoutMs = 5000) {
  return new Promise((resolvePromise, reject) => {
    if (child.exitCode !== null) return resolvePromise(child.exitCode);
    const timer = setTimeout(() => reject(new Error("exit timeout")), timeoutMs);
    child.once("exit", (code) => { clearTimeout(timer); resolvePromise(code); });
  });
}

test("frame encoding uses 4-byte little-endian length and decodes multiple messages", () => {
  const frame = encodeFrame({ type: "ping" });
  assert.equal(frame.readUInt32LE(0), frame.length - 4);
  assert.deepEqual(JSON.parse(frame.subarray(4).toString("utf8")), { type: "ping" });
  const got = [];
  const read = createFrameReader({ onMessage: (m) => got.push(m) });
  read(frame);
  read(encodeFrame({ type: "second" }));
  assert.deepEqual(got, [{ type: "ping" }, { type: "second" }]);
});

test("caller verification accepts allowlisted ids and rejects mismatches", () => {
  const allowed = resolveAllowedIds({});
  assert.ok(allowed.includes(DEFAULT_EXTENSION_ID));
  assert.ok(allowed.includes(STORE_EXTENSION_ID));
  assert.equal(verifyCaller({ env: { CHROME_EXTENSION_ID: DEFAULT_EXTENSION_ID }, allowedIds: allowed }).ok, true);
  assert.equal(verifyCaller({ argv: [`chrome-extension://${DEFAULT_EXTENSION_ID}/`], allowedIds: allowed }).ok, true);
  const bad = verifyCaller({ env: { CHROME_EXTENSION_ID: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" }, allowedIds: allowed });
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, "caller_not_allowed");
});

test("bridge returns providers, records bridge_connections, and handles unknown types", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "tf-bridge-"));
  try {
    const vault = openVault({ dataDir });
    vault.saveProvider({ provider: "openai", value: FAKE_OPENAI });
    vault.saveProvider({ provider: "anthropic", value: FAKE_ANTHROPIC });
    vault.close();

    const child = makeBridge(dataDir, { CHROME_EXTENSION_ID: DEFAULT_EXTENSION_ID });
    let stderr = "";
    child.stderr.on("data", (d) => { stderr += d; });

    child.stdin.write(encodeFrame({ type: "unknown-request" }));
    const unknown = await nextFrame(child);
    assert.equal(unknown.type, "error");
    assert.equal(unknown.ok, false);
    assert.equal(unknown.message, "unknown_type");

    child.stdin.write(encodeFrame({ type: "getProviders" }));
    const reply = await nextFrame(child);
    assert.equal(reply.type, "providers");
    assert.equal(reply.ok, true);
    assert.equal(reply.count, 2);
    assert.equal(reply.data.length, 2);
    assert.equal(reply.providers.length, 2);
    const openai = reply.data.find((p) => p.provider === "openai");
    assert.equal(openai.apiKey, FAKE_OPENAI);
    assert.equal(openai.baseUrl, "https://api.openai.com/v1");
    assert.equal(openai.id, "openai");
    const anthropic = reply.data.find((p) => p.provider === "anthropic");
    assert.equal(anthropic.apiStyle, "anthropic");
    assert.ok(reply.data.every((p) => p.lowConfidence === false && p.keyHash.length === 16));

    const done = onceExit(child);
    child.stdin.end();
    assert.equal(await done, 0, stderr);

    const check = openVault({ dataDir });
    const connections = check.listBridgeConnections({ extensionId: DEFAULT_EXTENSION_ID });
    assert.equal(connections.length, 1);
    check.close();

    const logs = join(dataDir, "logs");
    assert.ok(existsSync(logs));
    const names = (await import("node:fs")).readdirSync(logs);
    for (const name of names) {
      const text = readFileSync(join(logs, name), "utf8");
      assert.ok(!text.includes(FAKE_OPENAI));
      assert.ok(!text.includes(FAKE_ANTHROPIC));
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("caller mismatch exits non-zero without a response", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "tf-bridge-mismatch-"));
  try {
    const child = makeBridge(dataDir, { CHROME_EXTENSION_ID: "cccccccccccccccccccccccccccccccc" });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stdin.write(encodeFrame({ type: "getProviders" }));
    const code = await onceExit(child);
    assert.notEqual(code, 0);
    assert.equal(out, "");
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("oversized message is rejected and exits non-zero", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "tf-bridge-big-"));
  try {
    const child = makeBridge(dataDir, { CHROME_EXTENSION_ID: DEFAULT_EXTENSION_ID });
    const header = Buffer.alloc(4);
    header.writeUInt32LE(MAX_MESSAGE_BYTES + 1, 0);
    const replyPromise = nextFrame(child);
    const exitPromise = onceExit(child);
    child.stdin.write(header);
    const reply = await replyPromise;
    assert.equal(reply.type, "error");
    assert.equal(reply.message, "message_too_large");
    assert.notEqual(await exitPromise, 0);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
