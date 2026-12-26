import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createDevicePairing, CAPABILITIES } = require("../tools/trust5-companion/src/devicePairing.js");
const { createServer } = require("../tools/trust5-companion/src/server.js");

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-pairing-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function clock(start = 5_000_000) {
  let value = start;
  const now = () => value;
  now.advance = (ms) => { value += ms; };
  return now;
}

function makePairing(t, options = {}) {
  const dir = tempDir(t);
  const filePath = options.filePath || path.join(dir, "devices.json");
  let codes = 0;
  let tokens = 0;
  const pairing = createDevicePairing({
    filePath,
    now: options.now,
    pairingTtlMs: options.pairingTtlMs,
    offlineAfterMs: options.offlineAfterMs,
    historyLimit: options.historyLimit,
    codeGenerator: options.codeGenerator || (() => "PAIR" + String(++codes).padStart(4, "0") + "XY"),
    tokenGenerator: options.tokenGenerator || (() => "t5dev_secret_" + String(++tokens).padStart(4, "0") + "_" + "z".repeat(40)),
  });
  return { pairing, filePath, dir };
}

test("pairing code is short-lived, single use and stored only as a hash", async (t) => {
  const now = clock();
  const { pairing, filePath } = makePairing(t, { now });
  const created = pairing.createPairingCode({ capabilities: ["screen", "files"], name: "Laptop" });
  assert.equal(created.name, "Laptop");
  assert.deepEqual(created.capabilities, ["screen", "files"]);
  assert.equal(created.expiresAt, now() + 5 * 60 * 1000);

  const onDisk = fs.readFileSync(filePath, "utf8");
  assert.equal(onDisk.includes(created.code), false);
  assert.equal(JSON.parse(onDisk).pairingCodes[0].hashCode.length, 64);
  assert.equal(pairing.listPairingCodes()[0].code, undefined);

  const redeemed = pairing.redeemPairingCode({ code: created.code.toLowerCase(), name: "Work laptop" });
  assert.equal(redeemed.device.name, "Work laptop");
  assert.deepEqual(redeemed.device.capabilities, ["screen", "files"]);
  assert.equal(redeemed.device.status, "online");
  assert.equal(fs.readFileSync(filePath, "utf8").includes(redeemed.token), false);

  assert.throws(() => pairing.redeemPairingCode({ code: created.code }), (error) => error.code === "PAIRING_INVALID");

  const expiredCode = pairing.createPairingCode({ capabilities: ["screen"] });
  now.advance(5 * 60 * 1000 + 1);
  assert.throws(() => pairing.redeemPairingCode({ code: expiredCode.code }), (error) => error.code === "PAIRING_INVALID");
  assert.throws(() => pairing.redeemPairingCode({ code: "NOT-A-CODE" }), (error) => error.code === "PAIRING_INVALID");
  assert.throws(() => pairing.redeemPairingCode({}), (error) => error.code === "PAIRING_INVALID");
});

test("two pairing stores on one file do not overwrite each other", async (t) => {
  const dir = tempDir(t);
  const filePath = path.join(dir, "devices.json");
  const makeStore = (prefix) => {
    let n = 0;
    return createDevicePairing({
      filePath,
      codeGenerator: () => prefix + String(++n).padStart(4, "0") + "AB",
      tokenGenerator: () => "t5dev_" + prefix + String(++n).padStart(4, "0") + "_" + "q".repeat(40),
    });
  };
  const first = makeStore("A");
  const second = makeStore("B"); // holds a stale copy of the empty file
  const codeA = first.createPairingCode({ capabilities: ["screen"] });
  const codeB = second.createPairingCode({ capabilities: ["files"] });

  // Neither write dropped the other store's pairing code.
  const reader = createDevicePairing({ filePath });
  assert.deepEqual(
    reader.listPairingCodes().map((c) => c.id).sort(),
    [codeA.id, codeB.id].sort(),
  );

  // A stale store still sees devices paired by the other store and keeps them.
  const redeemedA = first.redeemPairingCode({ code: codeA.code });
  assert.equal(second.getDevice(redeemedA.device.id).name, redeemedA.device.name);
  const redeemedB = second.redeemPairingCode({ code: codeB.code });
  assert.notEqual(redeemedA.device.id, redeemedB.device.id);
  assert.equal(reader.listDevices().length, 2);
  assert.equal(reader.verifyToken(redeemedA.token).id, redeemedA.device.id);
  assert.equal(reader.verifyToken(redeemedB.token).id, redeemedB.device.id);

  // A revoke through one store is seen by the other at once.
  second.revokeDevice(redeemedA.device.id);
  assert.equal(first.verifyToken(redeemedA.token), null);
  assert.equal(first.listDevices().filter((d) => d.status === "revoked").length, 1);

  // No leftover temp files in the folder.
  assert.equal(fs.readdirSync(dir).filter((name) => name.endsWith(".tmp")).length, 0);
});

test("pairing validates capabilities and defaults to least privilege", async (t) => {
  const { pairing } = makePairing(t);
  assert.throws(() => pairing.createPairingCode({ capabilities: [] }), (error) => error.code === "VALIDATION_ERROR");
  assert.throws(() => pairing.createPairingCode({ capabilities: ["root"] }), (error) => error.code === "VALIDATION_ERROR");
  assert.throws(() => pairing.createPairingCode({ capabilities: "screen" }), (error) => error.code === "VALIDATION_ERROR");
  const created = pairing.createPairingCode({});
  assert.deepEqual(created.capabilities, ["screen"]);
  assert.deepEqual(CAPABILITIES, ["screen", "mouse_keyboard", "files", "update"]);
});

test("device tokens work, are hashed at rest and survive a reload", async (t) => {
  const now = clock();
  const { pairing, filePath } = makePairing(t, { now });
  const code = pairing.createPairingCode({ capabilities: ["screen", "update"] });
  const { device, token } = pairing.redeemPairingCode({ code: code.code });
  assert.equal(pairing.verifyToken(token).id, device.id);
  assert.equal(pairing.verifyToken("t5dev_wrong"), null);
  assert.equal(pairing.verifyToken(""), null);

  const saved = JSON.parse(fs.readFileSync(filePath, "utf8"));
  assert.equal(JSON.stringify(saved).includes(token), false);
  assert.equal(saved.devices[0].hashToken.length, 64);

  const reloaded = createDevicePairing({ filePath, now });
  assert.equal(reloaded.verifyToken(token).id, device.id);
  assert.equal(reloaded.getDevice(device.id).status, "online");
});

test("revoke stops access at once and revoke-all clears every device", async (t) => {
  const now = clock();
  const { pairing } = makePairing(t, { now });
  const first = pairing.redeemPairingCode({ code: pairing.createPairingCode({ capabilities: ["screen"] }).code });
  const second = pairing.redeemPairingCode({ code: pairing.createPairingCode({ capabilities: ["screen"] }).code });

  const revoked = pairing.revokeDevice(first.device.id);
  assert.equal(revoked.status, "revoked");
  assert.equal(pairing.verifyToken(first.token), null);
  assert.equal(pairing.touch(first.token), null);
  assert.throws(() => pairing.authorize(first.token, "screen"), (error) => error.code === "DEVICE_UNAUTHORIZED");
  assert.equal(pairing.verifyToken(second.token).id, second.device.id);
  assert.equal(pairing.touch(second.token).status, "online");

  assert.equal(pairing.revokeAll(), 1);
  assert.equal(pairing.verifyToken(second.token), null);
  assert.equal(pairing.listDevices().every((device) => device.status === "revoked"), true);
  assert.equal(pairing.revokeAll(), 0);
  assert.throws(() => pairing.revokeDevice("dev_missing"), (error) => error.code === "NOT_FOUND");
});

test("capabilities are enforced per device", async (t) => {
  const { pairing } = makePairing(t);
  const { device, token } = pairing.redeemPairingCode({ code: pairing.createPairingCode({ capabilities: ["screen"] }).code });
  assert.equal(pairing.authorize(token, "screen").id, device.id);
  assert.throws(() => pairing.authorize(token, "files"), (error) => error.code === "FORBIDDEN" && /files/.test(error.message));
  assert.throws(() => pairing.authorize(token, "mouse_keyboard"), (error) => error.code === "FORBIDDEN");
  assert.throws(() => pairing.authorize(token, "root"), (error) => error.code === "VALIDATION_ERROR");
  assert.throws(() => pairing.authorize("t5dev_wrong", "screen"), (error) => error.code === "DEVICE_UNAUTHORIZED");
});

test("device health is derived from last seen time", async (t) => {
  const now = clock();
  const { pairing } = makePairing(t, { now, offlineAfterMs: 60_000 });
  const { device, token } = pairing.redeemPairingCode({ code: pairing.createPairingCode({ capabilities: ["files"] }).code });
  assert.equal(pairing.getDevice(device.id).status, "online");
  now.advance(60_001);
  assert.equal(pairing.getDevice(device.id).status, "offline");
  assert.equal(pairing.touch(token).status, "online");
  assert.equal(pairing.getDevice(device.id).lastSeenAt, now());
  pairing.revokeDevice(device.id);
  assert.equal(pairing.getDevice(device.id).status, "revoked");
});

test("rotating a token invalidates the old token at once", async (t) => {
  const { pairing, filePath } = makePairing(t);
  const { device, token: oldToken } = pairing.redeemPairingCode({ code: pairing.createPairingCode({ capabilities: ["screen", "files"] }).code });
  const rotated = pairing.rotateToken(device.id);
  assert.notEqual(rotated.token, oldToken);
  assert.equal(pairing.verifyToken(oldToken), null);
  assert.equal(pairing.verifyToken(rotated.token).id, device.id);
  assert.deepEqual(rotated.device.capabilities, ["screen", "files"]);
  assert.equal(fs.readFileSync(filePath, "utf8").includes(rotated.token), false);
  assert.equal(fs.readFileSync(filePath, "utf8").includes(oldToken), false);

  pairing.revokeDevice(device.id);
  assert.throws(() => pairing.rotateToken(device.id), (error) => error.code === "CONFLICT");
  assert.throws(() => pairing.rotateToken("dev_missing"), (error) => error.code === "NOT_FOUND");
});

test("execution history is recorded per device and bounded", async (t) => {
  const now = clock();
  const { pairing } = makePairing(t, { now, historyLimit: 3 });
  const first = pairing.redeemPairingCode({ code: pairing.createPairingCode({ capabilities: ["screen", "files"] }).code });
  const second = pairing.redeemPairingCode({ code: pairing.createPairingCode({ capabilities: ["screen"] }).code });

  for (let i = 1; i <= 4; i += 1) {
    pairing.recordExecution(first.device.id, { capability: "screen", action: "capture " + i, outcome: "done" });
  }
  const history = pairing.getHistory(first.device.id);
  assert.equal(history.length, 3);
  assert.deepEqual(history.map((entry) => entry.action), ["capture 2", "capture 3", "capture 4"]);
  assert.equal(history[0].at, now());
  assert.deepEqual(pairing.getHistory(second.device.id), []);
  assert.throws(() => pairing.recordExecution(first.device.id, { capability: "root", action: "x" }), (error) => error.code === "VALIDATION_ERROR");
  assert.throws(() => pairing.recordExecution(first.device.id, { capability: "screen", action: "" }), (error) => error.code === "VALIDATION_ERROR");
  assert.throws(() => pairing.recordExecution("dev_missing", { capability: "screen", action: "x" }), (error) => error.code === "NOT_FOUND");
  assert.throws(() => pairing.getHistory("dev_missing"), (error) => error.code === "NOT_FOUND");
});

test("HTTP pairing routes: create, pair, capability check, revoke, rotate", async (t) => {
  const dir = tempDir(t);
  const token = "pairing-route-test-token-0123456789abcdef";
  const server = createServer({
    token, extensionId: "trust5-test-extension", autoStartWorker: false, platform: "linux",
    devicePairingFile: path.join(dir, "devices.json"),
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
  const admin = { Authorization: "Bearer " + token, Origin: "chrome-extension://trust5-test-extension", "Content-Type": "application/json" };
  const call = (route, options = {}) => fetch(base + route, { ...options, headers: options.headers || admin });
  const self = (deviceToken, route, options = {}) => fetch(base + route, {
    ...options,
    headers: { Authorization: "Bearer " + deviceToken, Origin: "chrome-extension://trust5-test-extension", "Content-Type": "application/json" },
  });

  assert.equal((await fetch(base + "/v1/devices")).status, 401);
  assert.equal((await fetch(base + "/v1/devices/pair", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 401);
  assert.equal((await self("t5dev_wrong", "/v1/devices/self")).status, 401);

  const created = await call("/v1/devices/pairing-codes", { method: "POST", body: JSON.stringify({ name: "Studio PC", capabilities: ["screen", "files"] }) });
  assert.equal(created.status, 201);
  const { pairingCode } = await created.json();
  assert.equal(pairingCode.code.length, 12);
  assert.equal(fs.readFileSync(path.join(dir, "devices.json"), "utf8").includes(pairingCode.code), false);

  const paired = await call("/v1/devices/pair", { method: "POST", body: JSON.stringify({ code: pairingCode.code, name: "Studio PC" }) });
  assert.equal(paired.status, 201);
  const { device, token: deviceToken } = await paired.json();
  assert.deepEqual(device.capabilities, ["screen", "files"]);
  assert.equal((await call("/v1/devices/pair", { method: "POST", body: JSON.stringify({ code: pairingCode.code }) })).status, 400);

  const list = await (await call("/v1/devices")).json();
  assert.equal(list.devices.length, 1);
  assert.equal(list.devices[0].status, "online");
  assert.equal(JSON.stringify(list).includes(deviceToken), false);

  const whoami = await self(deviceToken, "/v1/devices/self");
  assert.equal(whoami.status, 200);
  assert.equal((await whoami.json()).device.id, device.id);
  assert.equal((await self(deviceToken, "/v1/devices/self/heartbeat", { method: "POST" })).status, 200);

  const allowed = await self(deviceToken, "/v1/devices/self/executions", { method: "POST", body: JSON.stringify({ capability: "screen", action: "screenshot", outcome: "done" }) });
  assert.equal(allowed.status, 200);
  const allowedBody = await allowed.json();
  assert.equal(allowedBody.entry.capability, "screen");
  const denied = await self(deviceToken, "/v1/devices/self/executions", { method: "POST", body: JSON.stringify({ capability: "update", action: "install-update", outcome: "done" }) });
  assert.equal(denied.status, 403);
  const detail = await (await call("/v1/devices/" + device.id)).json();
  assert.equal(detail.history.some((entry) => entry.outcome === "done" && entry.action === "screenshot"), true);
  assert.equal(detail.history.some((entry) => entry.outcome === "denied" && entry.action === "install-update"), true);

  const rotated = await call("/v1/devices/" + device.id + "/rotate-token", { method: "POST" });
  assert.equal(rotated.status, 200);
  const { token: newToken } = await rotated.json();
  assert.equal((await self(deviceToken, "/v1/devices/self")).status, 401);
  assert.equal((await self(newToken, "/v1/devices/self")).status, 200);

  const revoked = await call("/v1/devices/" + device.id + "/revoke", { method: "POST" });
  assert.equal(revoked.status, 200);
  assert.equal((await revoked.json()).device.status, "revoked");
  assert.equal((await self(newToken, "/v1/devices/self")).status, 401);
  assert.equal((await call("/v1/devices/dev_missing")).status, 404);
  assert.equal((await call("/v1/devices/dev_missing/revoke", { method: "POST" })).status, 404);

  const extra = await call("/v1/devices/pairing-codes", { method: "POST", body: JSON.stringify({ capabilities: ["screen"] }) });
  const { pairingCode: secondCode } = await extra.json();
  const second = await (await call("/v1/devices/pair", { method: "POST", body: JSON.stringify({ code: secondCode.code }) })).json();
  const revokeAll = await call("/v1/devices/revoke-all", { method: "POST" });
  assert.equal(revokeAll.status, 200);
  assert.equal((await revokeAll.json()).revoked, 1);
  assert.equal((await self(second.token, "/v1/devices/self")).status, 401);
});
