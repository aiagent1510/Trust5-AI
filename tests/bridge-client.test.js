// Extension side of the Trust5 native bridge: request/reply framing with an
// injected chrome.runtime, missing host, disconnect and helper functions.
import test from "node:test";
import assert from "node:assert/strict";
import {
  BRIDGE_NATIVE_HOST,
  callNativeBridge,
  getSharedVaultProviders,
  saveSharedVaultProvider,
  removeSharedVaultProvider,
  scanWithSharedVault,
  getSharedVaultStatus,
} from "../src/common/trustfive-bridge-client.js";

function fakeRuntime(handler) {
  let disconnected = 0;
  let posted = null;
  let listener = null;
  const port = {
    onMessage: { addListener: (fn) => { listener = fn; } },
    onDisconnect: { addListener: (fn) => { port._disconnect = fn; } },
    postMessage: (msg) => { posted = msg; },
    disconnect: () => { disconnected += 1; },
  };
  const runtime = {
    lastError: null,
    connectNative: (name) => {
      assert.equal(name, BRIDGE_NATIVE_HOST);
      assert.equal(name, "co.uk.trustfive.bridge");
      if (handler) queueMicrotask(() => handler(listener, msg));
      let msg;
      const orig = port.postMessage;
      port.postMessage = (m) => { msg = m; orig(m); };
      return port;
    },
  };
  return {
    runtime,
    port,
    get disconnected() { return disconnected; },
    get posted() { return posted; },
  };
}

test("callNativeBridge returns the native reply and disconnects", async () => {
  const fake = fakeRuntime((listener, msg) => listener({ ok: true, echo: msg }));
  const reply = await callNativeBridge({ type: "getProviders" }, { runtime: fake.runtime });
  assert.deepEqual(reply, { ok: true, echo: { type: "getProviders" } });
  assert.equal(fake.disconnected, 1);
});

test("helper functions post the expected bridge request types", async () => {
  const seen = [];
  const runtime = {
    lastError: null,
    connectNative: () => {
      let listener;
      return {
        onMessage: { addListener: (fn) => { listener = fn; } },
        onDisconnect: { addListener: () => {} },
        postMessage: (msg) => { seen.push(msg); queueMicrotask(() => listener({ ok: true })); },
        disconnect: () => {},
      };
    },
  };
  await getSharedVaultProviders({ runtime });
  await saveSharedVaultProvider({ id: "openai", apiKey: "sk-test-123456" }, { runtime });
  await removeSharedVaultProvider("openai", { runtime });
  await scanWithSharedVault({ scanPc: true }, { runtime });
  await getSharedVaultStatus({ runtime });
  assert.deepEqual(seen.map((m) => m.type), ["getProviders", "saveProvider", "removeProvider", "scan", "status"]);
  assert.equal(seen[3].saveToVault, true);
  assert.ok(!JSON.stringify(seen[0]).includes("sk-test-123456"));
});

test("missing host, disconnect and bad runtime resolve false without throwing", async () => {
  assert.equal((await callNativeBridge({ type: "ping" }, { runtime: {} })).ok, false);
  assert.equal((await callNativeBridge({ type: "ping" }, { runtime: null })).unavailable, true);
  const failing = { connectNative: () => { throw new Error("host not found"); } };
  const bad = await callNativeBridge({ type: "ping" }, { runtime: failing });
  assert.equal(bad.ok, false);
  assert.equal(bad.unavailable, true);

  const disc = await new Promise((resolve) => {
    const port = {
      onMessage: { addListener: () => {} },
      onDisconnect: { addListener: (fn) => queueMicrotask(() => fn()) },
      postMessage: () => {},
      disconnect: () => {},
    };
    const runtime = { lastError: null, connectNative: () => port };
    callNativeBridge({ type: "ping" }, { runtime }).then(resolve);
  });
  assert.equal(disc.ok, false);
  assert.equal(disc.disconnected, true);
});
