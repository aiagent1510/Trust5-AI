// Run 24/7: helper watchdog state, tick decisions, Chrome launch arguments,
// log trimming, helper /run247 routes and bridge wiring. No real Chrome.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  RUN247_LOG_MAX,
  RUN247_PID_FILE,
  chromeArgs,
  chromeExtensionUrl,
  findChrome,
  logRun247,
  pidAlive,
  readRun247,
  run247Tick,
  spawnWatchdog,
  watchdogPid,
  writeRun247,
} from "../service/run247.mjs";
import { createService } from "../service/server.mjs";
import { handleBridgeMessage } from "../service/trustfive-bridge.mjs";
import { setHelperRun247, getHelperRun247 } from "../src/common/trustfive-bridge-client.js";

const STORE_ID = "kephadopoalnodjmibogekilhfcoahbg";

function tmpDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "trust5-run247-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("run247 state file: off by default, roundtrip, invalid file is off", (t) => {
  const dir = tmpDir(t);
  assert.deepEqual(readRun247(dir), { enabled: false, port: 0, updatedAt: 0 });
  const saved = writeRun247(dir, { enabled: true, port: 47800, now: 1234 });
  assert.deepEqual(saved, { enabled: true, port: 47800, updatedAt: 1234 });
  assert.deepEqual(readRun247(dir), saved);
  writeFileSync(join(dir, "run247.json"), "not json");
  assert.equal(readRun247(dir).enabled, false);
  writeRun247(dir, { enabled: false, port: 47800, now: 2345 });
  assert.equal(readRun247(dir).enabled, false);
});

test("run247Tick: does nothing when off, restarts a dead helper, opens Chrome when closed", async (t) => {
  const dir = tmpDir(t);
  const logs = [];
  const base = { dataDir: dir, log: (l) => logs.push(l), now: 1000 };

  const off = await run247Tick({ ...base, state: { enabled: false } });
  assert.equal(off.action, "disabled");

  const calls = { helper: 0, launch: 0 };
  const down = await run247Tick({
    ...base,
    state: { enabled: true },
    helperHealthy: async () => false,
    ensureHelper: async () => {
      calls.helper += 1;
      return true;
    },
    chrome: { managed: true, running: () => false, launch: () => (calls.launch += 1) > 0 },
  });
  assert.deepEqual(down.actions, ["helper-started", "chrome-started"]);
  assert.equal(calls.helper, 1);
  assert.equal(calls.launch, 1);
  assert.match(logs[0], /24\/7 check: helper-started, chrome-started/);

  const up = await run247Tick({
    ...base,
    state: { enabled: true },
    helperHealthy: async () => true,
    ensureHelper: async () => false,
    chrome: { managed: true, running: () => true, launch: () => false },
    log: () => {},
  });
  assert.equal(up.action, "idle");
  assert.deepEqual(up.actions, []);

  // Non-Windows: Chrome is not managed, only the helper is checked.
  const noChrome = await run247Tick({
    ...base,
    state: { enabled: true },
    helperHealthy: async () => true,
    chrome: { managed: false, running: () => false, launch: () => false },
    log: () => {},
  });
  assert.equal(noChrome.action, "idle");
});

test("Chrome URL and launch arguments point at the Trust5 panel tab", (t) => {
  const dir = tmpDir(t);
  assert.equal(chromeExtensionUrl(dir), `chrome-extension://${STORE_ID}/src/sidepanel/sidepanel.html?layout=panel`);
  writeFileSync(join(dir, "extension-id.txt"), "ffbhpfbnjblaomhnaokegekcbaglbolb\n");
  assert.equal(chromeExtensionUrl(dir), "chrome-extension://ffbhpfbnjblaomhnaokegekcbaglbolb/src/sidepanel/sidepanel.html?layout=panel");
  writeFileSync(join(dir, "extension-id.txt"), "../bad id");
  assert.match(chromeExtensionUrl(dir), new RegExp(`^chrome-extension://${STORE_ID}/`), "a bad id falls back to the store id");
  assert.deepEqual(chromeArgs(dir), ["--new-window", chromeExtensionUrl(dir)]);
});

test("findChrome picks the first existing Windows browser path", () => {
  const env = { PROGRAMFILES: "C:\\PF", LOCALAPPDATA: "C:\\LA", APPDATA: "C:\\A" };
  const seen = [];
  const existsImpl = (p) => {
    seen.push(p);
    return p.endsWith("chrome.exe") && seen.length === 1;
  };
  const found = findChrome(env, "win32", existsImpl);
  assert.match(found, /Google[\\/]Chrome[\\/]Application[\\/]chrome\.exe$/);
  assert.equal(findChrome(env, "linux", () => true), "", "only Windows paths are searched");
  assert.equal(findChrome({}, "win32", () => false), "");
});

test("logRun247 trims the file instead of growing without limit", (t) => {
  const dir = tmpDir(t);
  const long = "x".repeat(250);
  logRun247(dir, `marker-zero ${long}`, 1_800_000_000_000);
  for (let i = 0; i < 1000; i++) logRun247(dir, `line-${i} ${long}`, 1_800_000_000_001 + i);
  const size = statSync(join(dir, "run247.log")).size;
  assert.ok(size <= RUN247_LOG_MAX + 400, `size ${size}`);
  const text = readFileSync(join(dir, "run247.log"), "utf8");
  assert.match(text, /line-999 /, "the newest line is kept");
  assert.equal(text.includes("marker-zero"), false, "the oldest lines are dropped");
});

test("watchdog: starts detached once, skips when its pid is alive", (t) => {
  const dir = tmpDir(t);
  assert.equal(watchdogPid(dir), 0);
  const spawns = [];
  const fakeSpawn = (entry, args, opts) => {
    spawns.push({ entry, args, opts });
    return { pid: 4242 };
  };
  const first = spawnWatchdog({ dataDir: dir, port: 47999, rootDir: "C:\\Trust5", spawnImpl: fakeSpawn });
  assert.deepEqual(first, { started: true, running: true, pid: 4242 });
  assert.equal(spawns.length, 1);
  assert.match(spawns[0].entry, /run247\.mjs$/);
  assert.deepEqual(spawns[0].args, ["--daemon"]);
  assert.equal(spawns[0].opts.env.TRUST5_DATA_DIR, dir);
  assert.equal(spawns[0].opts.env.TRUST5_PORT, "47999");
  assert.equal(spawns[0].opts.env.TRUST5_ROOT, "C:\\Trust5");
  // A live pid in the pid file means a watchdog is already running.
  writeFileSync(join(dir, RUN247_PID_FILE), String(process.pid));
  assert.equal(watchdogPid(dir), process.pid);
  const second = spawnWatchdog({ dataDir: dir, port: 47999, spawnImpl: fakeSpawn });
  assert.equal(second.started, false);
  assert.equal(second.running, true);
  assert.equal(spawns.length, 1, "no second watchdog");
  // A dead pid is ignored and a new watchdog starts.
  writeFileSync(join(dir, RUN247_PID_FILE), "999999999");
  assert.equal(pidAlive(999999999), false);
  const third = spawnWatchdog({ dataDir: dir, port: 47999, spawnImpl: fakeSpawn });
  assert.equal(third.started, true);
  assert.equal(spawns.length, 2);
  assert.equal(pidAlive(0), false);
});

test("helper routes: GET and POST /run247 write the switch and start the watchdog", async (t) => {
  const dir = tmpDir(t);
  const spawns = [];
  const spawn2 = (opts) => {
    spawns.push(opts);
    return { started: true, running: true, pid: 777 };
  };
  const boot = async () => {
    const app = createService({ dataDir: dir, token: "tok", run247Deps: { spawnWatchdog: spawn2 } });
    const info = await app.listen(0);
    t.after(() => app.close().catch(() => {}));
    const api = async (method, path, body) => {
      const res = await fetch(`${info.url}${path}`, {
        method,
        headers: { authorization: "Bearer tok", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, body: await res.json() };
    };
    return { app, api, info };
  };

  let svc = await boot();
  const initial = await svc.api("GET", "/run247");
  assert.equal(initial.status, 200);
  assert.equal(initial.body.run247.enabled, false);
  assert.equal(spawns.length, 0, "no watchdog while the switch is off");
  assert.equal(typeof initial.body.chromeAutoStart, "boolean");

  const on = await svc.api("POST", "/run247", { enabled: true });
  assert.equal(on.status, 200);
  assert.equal(on.body.run247.enabled, true);
  assert.equal(on.body.run247.port, svc.info.port);
  assert.equal(on.body.watchdog.started, true);
  assert.equal(spawns.length, 1);
  assert.equal(spawns[0].port, svc.info.port);
  assert.equal(spawns[0].dataDir, dir);
  assert.equal(readRun247(dir).enabled, true);

  // Off again: saved, no new watchdog spawn.
  const off = await svc.api("POST", "/run247", { enabled: false });
  assert.equal(off.body.run247.enabled, false);
  assert.equal(readRun247(dir).enabled, false);

  // Helper starts again after a reboot with the switch on: watchdog comes back.
  await svc.app.close();
  writeRun247(dir, { enabled: true, port: svc.info.port });
  const before = spawns.length;
  svc = await boot();
  assert.equal(spawns.length, before + 1, "listen() restarts the watchdog for an enabled switch");
});

test("bridge and extension client: setRun247 and getRun247 are wired", async () => {
  const calls = [];
  const deps = {
    ensureHelper: async () => true,
    helperRequest: async (path, opts = {}) => {
      calls.push({ path, method: opts.method || "GET", body: opts.body });
      return { ok: true, status: 200, body: { run247: { enabled: true, port: 47800 }, watchdog: { started: true, pid: 9 }, chromeAutoStart: true } };
    },
  };
  const set = await handleBridgeMessage({ id: 1, type: "setRun247", enabled: true }, deps);
  assert.equal(set.ok, true);
  assert.equal(set.run247.enabled, true);
  assert.deepEqual(calls[0], { path: "/run247", method: "POST", body: { enabled: true } });
  const got = await handleBridgeMessage({ id: 2, type: "getRun247" }, deps);
  assert.equal(got.ok, true);
  assert.equal(got.run247.port, 47800);
  assert.deepEqual(calls[1], { path: "/run247", method: "GET", body: undefined });
  const noHelper = await handleBridgeMessage({ type: "setRun247", enabled: true }, { ensureHelper: async () => false });
  assert.equal(noHelper.ok, false);
  assert.equal(noHelper.helper, false);

  const sent = [];
  const runtime = {
    connectNative: () => {
      let listener = null;
      return {
        onMessage: { addListener: (fn) => { listener = fn; } },
        onDisconnect: { addListener: () => {} },
        postMessage: (msg) => {
          sent.push(msg);
          queueMicrotask(() => listener({ ok: true, run247: { enabled: msg.enabled === true } }));
        },
        disconnect: () => {},
      };
    },
  };
  const res = await setHelperRun247(true, { runtime });
  assert.equal(res.ok, true);
  assert.deepEqual(sent[0], { type: "setRun247", enabled: true });
  await setHelperRun247(false, { runtime });
  assert.deepEqual(sent[1], { type: "setRun247", enabled: false });
  await getHelperRun247({ runtime });
  assert.deepEqual(sent[2], { type: "getRun247" });
});
