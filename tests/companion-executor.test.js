import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createDesktopExecutor, validateAction, actionFingerprint } = require("../tools/trust5-companion/src/desktopExecutor.js");
const { createWindowsDesktopDriver } = require("../tools/trust5-companion/src/desktopDriverWindows.js");
const { createServer } = require("../tools/trust5-companion/src/server.js");

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-executor-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeDriver(overrides = {}) {
  const state = { sensitive: false, changeOnInput: true, failInput: null, failSnapshot: false, failCapture: null, calls: [] };
  const snap = { activeWindow: { pid: 42, process: "notepad", title: "notes.txt" }, sensitiveField: false, cursor: { x: 0, y: 0 }, fingerprint: "win-1" };
  let version = 1;
  const bump = () => { version += 1; snap.fingerprint = "win-" + version; };
  Object.assign(state, overrides);
  return {
    state, snap,
    async snapshot() {
      if (state.failSnapshot) throw new Error("snapshot failed");
      snap.sensitiveField = state.sensitive;
      return JSON.parse(JSON.stringify(snap));
    },
    async captureScreen() {
      state.calls.push(["capture"]);
      if (state.failCapture) throw new Error(state.failCapture);
      return { imageBase64: "iVBORw0KGgo=", width: 1024, height: 768 };
    },
    async typeText(text) {
      state.calls.push(["typeText", text]);
      if (state.failInput) throw new Error(state.failInput);
      if (state.changeOnInput) bump();
      return { ok: true };
    },
    async pressKey(key) {
      state.calls.push(["pressKey", key]);
      if (state.changeOnInput) bump();
      return { ok: true };
    },
    async click(x, y) {
      state.calls.push(["click", x, y]);
      snap.cursor = { x, y };
      if (state.changeOnInput) bump();
      return { ok: true };
    },
    async moveMouse(x, y) {
      state.calls.push(["moveMouse", x, y]);
      snap.cursor = { x, y };
      return { ok: true };
    },
  };
}

function clock(start = 1_000_000) {
  let value = start;
  const now = () => value;
  now.advance = (ms) => { value += ms; };
  return now;
}

async function runApproved(executor, action, options = {}) {
  const queued = executor.queueAction(action, options);
  executor.approveAction(queued.id, "allow_once");
  return executor.executeAction(queued.id);
}

test("executor requires explicit consent before capture or input", async () => {
  const driver = makeDriver();
  const executor = createDesktopExecutor({ driver, platform: "win32" });
  await assert.rejects(executor.capture(), (error) => error.code === "CONSENT_REQUIRED");
  assert.throws(() => executor.grantConsent({}), (error) => error.code === "VALIDATION_ERROR");
  assert.throws(() => executor.grantConsent({ consent: false }), (error) => error.code === "VALIDATION_ERROR");
  assert.equal(driver.state.calls.length, 0);

  const consent = executor.grantConsent({ consent: true });
  assert.equal(consent.active, true);
  const capture = await executor.capture();
  assert.equal(capture.ok, true);
  assert.equal(capture.width, 1024);
  assert.deepEqual(driver.state.calls, [["capture"]]);

  const queued = executor.queueAction({ type: "type_text", text: "hello" });
  executor.approveAction(queued.id, "allow_once");
  executor.revokeConsent();
  assert.equal(executor.getConsent().active, false);
  await assert.rejects(executor.executeAction(queued.id), (error) => error.code === "CONSENT_REQUIRED");
  assert.deepEqual(driver.state.calls, [["capture"]]);

  executor.grantConsent({ consent: true });
  const result = await executor.executeAction(queued.id);
  assert.equal(result.status, "done");
  assert.deepEqual(driver.state.calls.at(-1), ["typeText", "hello"]);
});

test("queued input without approval or with a deny decision never runs", async () => {
  const driver = makeDriver();
  const executor = createDesktopExecutor({ driver, platform: "win32" });
  executor.grantConsent({ consent: true });

  const unapproved = executor.queueAction({ type: "type_text", text: "no approval" });
  assert.equal(unapproved.status, "pending_approval");
  await assert.rejects(executor.executeAction(unapproved.id), (error) => error.code === "APPROVAL_REQUIRED");
  assert.equal(executor.listActions().find((a) => a.id === unapproved.id).status, "pending_approval");
  assert.equal(executor.history({ limit: 1 })[0].status, "denied");
  // The user can still decide the action after a refused attempt.
  const late = executor.queueAction({ type: "type_text", text: "late approval" });
  await assert.rejects(executor.executeAction(late.id), (error) => error.code === "APPROVAL_REQUIRED");
  executor.approveAction(late.id, "allow_once");
  assert.equal((await executor.executeAction(late.id)).status, "done");
  driver.state.calls = [];

  const denied = executor.queueAction({ type: "click", x: 10, y: 20 });
  const decided = executor.approveAction(denied.id, "deny");
  assert.equal(decided.status, "denied");
  await assert.rejects(executor.executeAction(denied.id), (error) => error.code === "APPROVAL_DENIED");
  assert.equal(driver.state.calls.some(([name]) => name !== "snapshot"), false);
  assert.throws(() => executor.approveAction(unapproved.id, "allow_everything"), (error) => error.code === "VALIDATION_ERROR");
  assert.throws(() => executor.approveAction("act_missing", "allow_once"), (error) => error.code === "NOT_FOUND");
});

test("allow-once approval runs exactly one action and verifies it", async () => {
  const driver = makeDriver();
  const executor = createDesktopExecutor({ driver, platform: "win32" });
  executor.grantConsent({ consent: true });

  const queued = executor.queueAction({ type: "click", x: 120, y: 240 }, { taskId: "task_one" });
  const approved = executor.approveAction(queued.id, "allow_once");
  assert.equal(approved.status, "approved");
  const done = await executor.executeAction(queued.id);
  assert.equal(done.status, "done");
  assert.equal(done.result.verified, true);
  assert.equal(done.result.ok, true);
  assert.deepEqual(driver.state.calls.filter(([name]) => name === "click"), [["click", 120, 240]]);

  await assert.rejects(executor.executeAction(queued.id), (error) => error.code === "CONFLICT");
  assert.throws(() => executor.approveAction(queued.id, "allow_once"), (error) => error.code === "CONFLICT");
  assert.equal(driver.state.calls.filter(([name]) => name === "click").length, 1);
});

test("expired approvals and approvals for a different action are denied", async () => {
  const now = clock();
  const driver = makeDriver();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-executor-"));
  try {
    const filePath = path.join(dir, "executor.json");
    const executor = createDesktopExecutor({ driver, platform: "win32", now, filePath, approvalTtlMs: 5000 });
    executor.grantConsent({ consent: true });

    const first = executor.queueAction({ type: "key", key: "ENTER" });
    executor.approveAction(first.id, "allow_once");
    now.advance(6000);
    await assert.rejects(executor.executeAction(first.id), (error) => error.code === "APPROVAL_REQUIRED" && /expired/i.test(error.message));
    assert.equal(driver.state.calls.some(([name]) => name === "pressKey"), false);

    // An approval for one action does not authorise another action.
    const second = executor.queueAction({ type: "key", key: "TAB" });
    const other = executor.queueAction({ type: "key", key: "ESC" });
    executor.approveAction(second.id, "allow_once");
    await assert.rejects(executor.executeAction(other.id), (error) => error.code === "APPROVAL_REQUIRED");
    assert.equal(driver.state.calls.some(([name]) => name === "pressKey"), false);

    // A stored approval whose fingerprint was changed no longer matches its action.
    const third = executor.queueAction({ type: "key", key: "ENTER" });
    executor.approveAction(third.id, "allow_once");
    const saved = JSON.parse(fs.readFileSync(filePath, "utf8"));
    saved.approvals[third.id].fingerprint = actionFingerprint({ type: "key", key: "TAB" });
    fs.writeFileSync(filePath, JSON.stringify(saved));
    const reloaded = createDesktopExecutor({ driver, platform: "win32", now, filePath });
    await assert.rejects(reloaded.executeAction(third.id), (error) => error.code === "APPROVAL_REQUIRED" && /different action/i.test(error.message));
    assert.equal(driver.state.calls.some(([name]) => name === "pressKey"), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("executor caps actions per minute and per task", async () => {
  const now = clock();
  const driver = makeDriver();
  const executor = createDesktopExecutor({ driver, platform: "win32", now, maxPerMinute: 2, maxPerTask: 2 });
  executor.grantConsent({ consent: true });

  await runApproved(executor, { type: "move_mouse", x: 1, y: 1 }, { taskId: "task_a" });
  await runApproved(executor, { type: "move_mouse", x: 2, y: 2 }, { taskId: "task_a" });
  // A fresh task is still stopped by the per-minute limit.
  await assert.rejects(runApproved(executor, { type: "move_mouse", x: 3, y: 3 }, { taskId: "task_c" }), (error) => error.code === "RATE_LIMITED" && /per minute/i.test(error.message));
  assert.equal(driver.state.calls.filter(([name]) => name === "moveMouse").length, 2);

  // After a minute the per-minute window clears, but task_a is still at its limit.
  now.advance(61_000);
  await assert.rejects(runApproved(executor, { type: "move_mouse", x: 4, y: 4 }, { taskId: "task_a" }), (error) => error.code === "RATE_LIMITED" && /task/i.test(error.message));
  await runApproved(executor, { type: "move_mouse", x: 5, y: 5 }, { taskId: "task_b" });
  assert.equal(driver.state.calls.filter(([name]) => name === "moveMouse").length, 3);
});

test("input into a password field is refused", async () => {
  const driver = makeDriver({ sensitive: true });
  const executor = createDesktopExecutor({ driver, platform: "win32" });
  executor.grantConsent({ consent: true });
  const queued = executor.queueAction({ type: "type_text", text: "hunter2" });
  executor.approveAction(queued.id, "allow_once");
  await assert.rejects(executor.executeAction(queued.id), (error) => error.code === "SENSITIVE_FIELD");
  assert.equal(driver.state.calls.some(([name]) => name === "typeText"), false);
  const record = executor.listActions().find((a) => a.id === queued.id);
  assert.equal(record.status, "refused");
  assert.equal(executor.history({ limit: 1 })[0].status, "refused");
});

test("driver failure is reported as failed and is not retried", async () => {
  const driver = makeDriver({ failInput: "window closed" });
  const executor = createDesktopExecutor({ driver, platform: "win32" });
  executor.grantConsent({ consent: true });
  const queued = executor.queueAction({ type: "type_text", text: "hello" });
  executor.approveAction(queued.id, "allow_once");
  await assert.rejects(executor.executeAction(queued.id), (error) => error.code === "ACTION_FAILED" && /window closed/.test(error.message));
  assert.equal(driver.state.calls.filter(([name]) => name === "typeText").length, 1);
  const record = executor.listActions().find((a) => a.id === queued.id);
  assert.equal(record.status, "failed");
  await assert.rejects(executor.executeAction(queued.id), (error) => error.code === "CONFLICT");
});

test("an action that ran without a visible change is unverified, not success", async () => {
  const driver = makeDriver({ changeOnInput: false });
  const executor = createDesktopExecutor({ driver, platform: "win32" });
  executor.grantConsent({ consent: true });
  const unverified = await runApproved(executor, { type: "key", key: "ENTER" });
  assert.equal(unverified.status, "unverified");
  assert.equal(unverified.result.ok, false);
  assert.equal(unverified.result.verified, false);
  assert.match(unverified.result.reason, /No visible change/i);

  const click = await runApproved(executor, { type: "click", x: 5, y: 6 });
  assert.equal(click.status, "unverified");
  assert.equal(click.result.verified, false);
  assert.equal(executor.history({ limit: 2 }).every((entry) => entry.verified === false), true);
});

test("history is bounded and never stores typed text", async () => {
  const driver = makeDriver();
  const executor = createDesktopExecutor({ driver, platform: "win32", historyLimit: 3 });
  executor.grantConsent({ consent: true });
  const secret = "correct horse battery staple";
  const done = await runApproved(executor, { type: "type_text", text: secret });
  assert.equal(done.status, "done");
  assert.equal(JSON.stringify(executor.history()).includes(secret), false);
  assert.equal(JSON.stringify(executor.listActions()).includes(secret), false);

  await executor.capture();
  await executor.capture();
  await executor.capture();
  const history = executor.history();
  assert.equal(history.length, 3);
  assert.equal(executor.status().limits.historyLimit, 3);
});

test("action validation rejects unsafe or malformed input", () => {
  assert.throws(() => validateAction(null), (error) => error.code === "VALIDATION_ERROR");
  assert.throws(() => validateAction({ type: "shell" }), (error) => error.code === "VALIDATION_ERROR");
  assert.throws(() => validateAction({ type: "type_text", text: "" }), (error) => error.code === "VALIDATION_ERROR");
  assert.throws(() => validateAction({ type: "type_text", text: "x".repeat(2001) }), (error) => error.code === "VALIDATION_ERROR");
  assert.throws(() => validateAction({ type: "type_text", text: "bad\u0007bell" }), (error) => error.code === "VALIDATION_ERROR");
  assert.throws(() => validateAction({ type: "key", key: "WIN_R" }), (error) => error.code === "VALIDATION_ERROR");
  assert.throws(() => validateAction({ type: "click", x: -1, y: 5 }), (error) => error.code === "VALIDATION_ERROR");
  assert.throws(() => validateAction({ type: "move_mouse", x: 5.5, y: 5 }), (error) => error.code === "VALIDATION_ERROR");
  assert.deepEqual(validateAction({ type: "key", key: "ctrl_a" }), { type: "key", key: "CTRL_A" });

  const executor = createDesktopExecutor({ driver: makeDriver(), platform: "win32" });
  assert.throws(() => executor.queueAction({ type: "type_text", text: "ok" }, { taskId: "bad task id!" }), (error) => error.code === "VALIDATION_ERROR");
});

test("executor state persists with private file permissions", async (t) => {
  const dir = tempDir(t);
  const filePath = path.join(dir, "executor.json");
  const driver = makeDriver();
  const first = createDesktopExecutor({ driver, platform: "win32", filePath });
  first.grantConsent({ consent: true });
  const queued = first.queueAction({ type: "type_text", text: "persist me" });
  first.approveAction(queued.id, "allow_once");
  if (process.platform !== "win32") assert.equal(fs.statSync(filePath).mode & 0o777, 0o600);

  const second = createDesktopExecutor({ driver, platform: "win32", filePath });
  assert.equal(second.getConsent().active, true);
  assert.equal(second.listActions()[0].id, queued.id);
  const done = await second.executeAction(queued.id);
  assert.equal(done.status, "done");
});

test("stop-all revokes consent and cancels waiting actions", async () => {
  const driver = makeDriver();
  const executor = createDesktopExecutor({ driver, platform: "win32" });
  executor.grantConsent({ consent: true });
  const waiting = executor.queueAction({ type: "move_mouse", x: 3, y: 4 });
  executor.approveAction(waiting.id, "allow_once");
  const stopped = executor.stopAll();
  assert.equal(stopped.cancelled, 1);
  assert.equal(stopped.consent.active, false);
  assert.equal(executor.listActions()[0].status, "cancelled");
  await assert.rejects(executor.executeAction(waiting.id), (error) => error.code === "CONFLICT");
  assert.equal(driver.state.calls.some(([name]) => name === "moveMouse"), false);
});

test("Windows driver refuses to run on other platforms", async () => {
  const driver = createWindowsDesktopDriver({ platform: "linux" });
  await assert.rejects(driver.snapshot(), (error) => error.code === "UNSUPPORTED");
  await assert.rejects(driver.captureScreen(), (error) => error.code === "UNSUPPORTED");
  await assert.rejects(driver.typeText("hello"), (error) => error.code === "UNSUPPORTED");
  await assert.rejects(driver.pressKey("ENTER"), (error) => error.code === "UNSUPPORTED");
  await assert.rejects(driver.click(1, 2), (error) => error.code === "UNSUPPORTED");
  await assert.rejects(driver.moveMouse(1, 2), (error) => error.code === "UNSUPPORTED");
  const windowsDriver = createWindowsDesktopDriver({ platform: "win32" });
  await assert.rejects(windowsDriver.pressKey("NOT_A_KEY"), (error) => error.code === "VALIDATION_ERROR");
});

test("HTTP executor routes require auth, consent and a single-use approval", async (t) => {
  const dir = tempDir(t);
  const token = "executor-route-test-token-0123456789abcdef";
  const driver = makeDriver();
  const executor = createDesktopExecutor({ driver, platform: "win32", filePath: path.join(dir, "executor.json") });
  const server = createServer({
    token, extensionId: "trust5-test-extension", autoStartWorker: false, platform: "linux",
    desktopExecutor: executor, devicePairingFile: path.join(dir, "devices.json"),
    desktopExecutorFile: path.join(dir, "executor.json"),
    providerVaultFile: path.join(dir, "provider.vault.json"),
    profilePortableVaultFile: path.join(dir, "profile.vault.json"),
    secretVaultFile: path.join(dir, "secrets.dpapi"),
    recoveryJournalFile: path.join(dir, "recovery.json"),
    projectStoreFile: path.join(dir, "projects.dpapi"),
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = "http://127.0.0.1:" + server.address().port;
  const headers = { Authorization: "Bearer " + token, Origin: "chrome-extension://trust5-test-extension", "Content-Type": "application/json" };
  const call = (route, options = {}) => fetch(base + route, { ...options, headers: options.headers || headers });

  assert.equal((await fetch(base + "/v1/desktop-executor/status")).status, 401);
  assert.equal((await call("/v1/desktop-executor/capture", { method: "POST" })).status, 403);
  assert.equal((await call("/v1/desktop-executor/consent", { method: "POST", body: JSON.stringify({ consent: true }) })).status, 200);
  assert.equal((await call("/v1/desktop-executor/capture", { method: "POST" })).status, 200);

  const queuedResponse = await call("/v1/desktop-executor/actions", { method: "POST", body: JSON.stringify({ action: { type: "type_text", text: "route hello" }, taskId: "task_http" }) });
  assert.equal(queuedResponse.status, 201);
  const { action } = await queuedResponse.json();
  assert.equal(action.status, "pending_approval");

  const early = await call("/v1/desktop-executor/actions/" + action.id + "/execute", { method: "POST" });
  assert.equal(early.status, 403);
  const approve = await call("/v1/desktop-executor/actions/" + action.id + "/approve", { method: "POST", body: JSON.stringify({ decision: "allow_once" }) });
  assert.equal(approve.status, 200);
  const executed = await call("/v1/desktop-executor/actions/" + action.id + "/execute", { method: "POST" });
  assert.equal(executed.status, 200);
  const { action: done } = await executed.json();
  assert.equal(done.status, "done");
  assert.equal(done.result.verified, true);

  const history = await (await call("/v1/desktop-executor/history")).json();
  assert.equal(history.history.some((entry) => entry.id === action.id), true);
  assert.equal(JSON.stringify(history).includes("route hello"), false);

  assert.equal((await call("/v1/desktop-executor/consent", { method: "DELETE" })).status, 200);
  assert.equal((await call("/v1/desktop-executor/capture", { method: "POST" })).status, 403);
});
