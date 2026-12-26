// Native host bridge: lets the extension start the local helper from a Scan
// click. The Windows registry/.cmd path is checked with fakes here; the helper
// start script itself is run for real on this machine.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  NATIVE_HELPER_HOST_NAME,
  STORE_EXTENSION_ID,
  buildNativeHostManifest,
  registerNativeHelperHost,
} from "../service/native-host-register.mjs";
import {
  HELPER_NATIVE_HOST,
  startHelperViaNative,
  ensureHelperRunning,
} from "../src/common/native-helper.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const EXT = "abcdefghijklmnopabcdefghijklmnop";

test("native host manifest names only the paired extension", () => {
  const manifest = buildNativeHostManifest({
    extensionId: EXT,
    hostPath: "C:\\Users\\me\\AppData\\Local\\Trust5\\Trust5-Native-Host.cmd",
  });
  assert.equal(manifest.name, NATIVE_HELPER_HOST_NAME);
  assert.equal(manifest.type, "stdio");
  assert.deepEqual(manifest.allowed_origins, [`chrome-extension://${EXT}/`]);
  assert.equal(buildNativeHostManifest({ extensionId: "bad", hostPath: "x" }), null);
  assert.equal(buildNativeHostManifest({ extensionId: EXT, hostPath: "" }), null);
  const withStore = buildNativeHostManifest({ extensionId: EXT, extensionIds: [STORE_EXTENSION_ID], hostPath: "C:\\Trust5\\Trust5-Native-Host.cmd" });
  assert.deepEqual(withStore.allowed_origins, [`chrome-extension://${EXT}/`, `chrome-extension://${STORE_EXTENSION_ID}/`]);
});

test("Windows registration writes the manifest and per-user Chrome/Edge keys", () => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-native-"));
  try {
    const calls = [];
    const ok = registerNativeHelperHost({
      extensionId: EXT,
      dataDir: dir,
      rootDir: root,
      platform: "win32",
      run: (cmd, args, opts) => calls.push({ cmd, args, opts }),
    });
    assert.equal(ok, true);
    const manifest = JSON.parse(readFileSync(join(dir, `${NATIVE_HELPER_HOST_NAME}.json`), "utf8"));
    assert.equal(manifest.name, NATIVE_HELPER_HOST_NAME);
    assert.ok(manifest.path.endsWith("Trust5-Native-Host.cmd"));
    assert.deepEqual(manifest.allowed_origins, [`chrome-extension://${EXT}/`]);
    const keys = calls.map((c) => c.args[1]);
    assert.ok(keys.some((k) => k.includes("Google\\Chrome\\NativeMessagingHosts")));
    assert.ok(keys.some((k) => k.includes("Microsoft\\Edge\\NativeMessagingHosts")));
    for (const c of calls) {
      assert.equal(c.cmd, "reg.exe");
      assert.ok(c.args.every((a) => !String(a).includes("HKLM")), "only per-user registry keys");
      assert.equal(c.opts.windowsHide, true);
    }
    // Bad id or non-Windows does nothing.
    let badCalls = 0;
    assert.equal(registerNativeHelperHost({
      extensionId: "nope",
      dataDir: dir,
      rootDir: root,
      platform: "win32",
      run: () => { badCalls += 1; },
    }), false);
    assert.equal(registerNativeHelperHost({
      extensionId: EXT,
      dataDir: dir,
      rootDir: root,
      platform: "linux",
      run: () => { badCalls += 1; },
    }), false);
    assert.equal(badCalls, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("startHelperViaNative resolves true only on an ok native reply", async () => {
  const makeRuntime = (handler) => {
    let disconnected = 0;
    let listener = null;
    const port = {
      onMessage: { addListener: (fn) => { listener = fn; } },
      onDisconnect: { addListener: () => {} },
      postMessage: () => {},
      disconnect: () => { disconnected += 1; },
    };
    const runtime = {
      lastError: null,
      connectNative: (name) => {
        assert.equal(name, HELPER_NATIVE_HOST);
        queueMicrotask(() => handler(listener));
        return port;
      },
    };
    return { runtime, getDisconnected: () => disconnected };
  };
  const ok = makeRuntime((listener) => queueMicrotask(() => listener({ ok: true })));
  assert.equal(await startHelperViaNative({ runtime: ok.runtime, timeoutMs: 1000 }), true);
  assert.equal(ok.getDisconnected(), 1);

  const missing = {
    connectNative: () => { throw new Error("host not found"); },
  };
  assert.equal(await startHelperViaNative({ runtime: missing, timeoutMs: 1000 }), false);
  assert.equal(await startHelperViaNative({ runtime: {}, timeoutMs: 1000 }), false);
});

test("ensureHelperRunning wakes a stopped local helper but never a remote one", async () => {
  const health = (okRef) => async (url) => {
    if (url.endsWith("/health") && okRef.value) {
      return { ok: true, async json() { return { ok: true, service: "trust5-service" }; } };
    }
    return { ok: false, async json() { return {}; } };
  };
  const up = { value: true };
  let started = 0;
  const r1 = await ensureHelperRunning({
    fetchImpl: health(up),
    startNative: async () => { started += 1; return true; },
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.started, false);
  assert.equal(started, 0);

  const down = { value: false };
  const r2 = await ensureHelperRunning({
    saved: { baseUrl: "http://127.0.0.1:47800", token: "old-token-1234567890" },
    fetchImpl: health(down),
    startNative: async () => { started += 1; down.value = true; return true; },
    waitMs: 1000,
    pollMs: 1,
    wait: async () => {},
  });
  assert.equal(r2.ok, true);
  assert.equal(r2.started, true);
  assert.equal(started, 1);

  const r3 = await ensureHelperRunning({
    fetchImpl: health({ value: false }),
    startNative: async () => false,
  });
  assert.equal(r3.ok, false);

  let remoteStarted = 0;
  const r4 = await ensureHelperRunning({
    saved: { baseUrl: "https://remote.example", token: "tok-123" },
    fetchImpl: health({ value: false }),
    startNative: async () => { remoteStarted += 1; return true; },
  });
  assert.equal(r4.ok, false);
  assert.equal(r4.reason, "not-local");
  assert.equal(remoteStarted, 0);
});

test("native-helper starts the helper and replies with a framed ok message", async () => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-native-start-"));
  const port = 47931;
  let pid = 0;
  try {
    const child = spawn(process.execPath, [join(root, "service/native-helper.mjs")], {
      cwd: root,
      env: {
        ...process.env,
        TRUST5_PORT: String(port),
        TRUST5_DATA_DIR: dir,
        TRUST5_NATIVE_REPORT_PID: "1",
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let buf = Buffer.alloc(0);
    const reply = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("native helper timed out")), 15000);
      child.stdout.on("data", (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        if (buf.length >= 4) {
          const len = buf.readUInt32LE(0);
          if (buf.length >= 4 + len) {
            clearTimeout(timer);
            resolve(JSON.parse(buf.subarray(4, 4 + len).toString("utf8")));
          }
        }
      });
      child.on("error", reject);
      child.on("exit", (code) => {
        if (buf.length < 4) {
          clearTimeout(timer);
          reject(new Error(`native helper exited ${code} with no frame`));
        }
      });
    });
    pid = Number(reply.pid) || 0;
    assert.equal(reply.ok, true);
    assert.equal(reply.alreadyRunning, false);
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    const health = await res.json();
    assert.equal(health.service, "trust5-service");
    assert.ok(pid > 0, "test-hook pid was reported");
  } finally {
    if (pid) {
      try { process.kill(pid, "SIGTERM"); } catch { /* already gone */ }
    }
    await new Promise((r) => setTimeout(r, 200));
    rmSync(dir, { recursive: true, force: true });
  }
});
