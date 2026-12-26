import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { syncProviders, BRIDGE_NATIVE_HOST } from "../src/common/native-bridge.js";

const root = resolve(".");
const lock = JSON.parse(readFileSync(resolve(root, "versions.lock.json"), "utf8"));

function fakeRuntime(onMessage) {
  const state = { host: "", sent: null, disconnected: false, messageListener: null, disconnectListener: null };
  return {
    state,
    runtime: {
      lastError: { message: "Specified native messaging host not found." },
      connectNative(host) {
        state.host = host;
        return {
          onMessage: { addListener(fn) { state.messageListener = fn; } },
          onDisconnect: { addListener(fn) { state.disconnectListener = fn; } },
          postMessage(msg) {
            state.sent = msg;
            if (onMessage) onMessage(msg, state.messageListener, state);
          },
          disconnect() { state.disconnected = true; },
        };
      },
    },
  };
}

test("native bridge syncProviders stores tfProviders from a providers reply", async () => {
  const data = [{ id: "openai", provider: "openai", apiKey: "test-key-shape" }];
  const fake = fakeRuntime((msg, listener, state) => {
    if (msg.type === "getProviders") listener({ type: "providers", data });
  });
  let stored = null;
  const result = await syncProviders({
    runtime: fake.runtime,
    storage: { set(obj, cb) { stored = obj; cb?.(); } },
  });
  assert.equal(fake.state.host, BRIDGE_NATIVE_HOST);
  assert.deepEqual(fake.state.sent, { type: "getProviders" });
  assert.deepEqual(result, data);
  assert.deepEqual(stored, { tfProviders: data });
  assert.equal(fake.state.disconnected, true);
});

test("native bridge syncProviders accepts the legacy providers array and rejects errors", async () => {
  const fake = fakeRuntime((msg, listener) => {
    if (msg.type === "getProviders") listener({ type: "providers", providers: [{ id: "anthropic" }] });
  });
  let stored = null;
  const data = await syncProviders({ runtime: fake.runtime, storage: { set(obj, cb) { stored = obj; cb?.(); } } });
  assert.deepEqual(data, [{ id: "anthropic" }]);
  assert.deepEqual(stored, { tfProviders: [{ id: "anthropic" }] });

  const errorFake = fakeRuntime((_msg, listener) => listener({ type: "error", message: "unknown_type" }));
  await assert.rejects(() => syncProviders({ runtime: errorFake.runtime }), /unknown_type/);
});

test("native bridge syncProviders times out instead of hanging", async () => {
  const fake = fakeRuntime(() => {});
  await assert.rejects(() => syncProviders({ runtime: fake.runtime, timeoutMs: 200 }), /bridge_timeout/);
  assert.equal(fake.state.disconnected, true);
});

test("fixed extension id matches the manifest key and all Agent pins", () => {
  const manifest = JSON.parse(readFileSync(resolve(root, "manifest.json"), "utf8"));
  const copy = JSON.parse(readFileSync(resolve(root, "apps/extension/manifest.json"), "utf8"));
  const der = Buffer.from(manifest.key, "base64");
  const hex = createHash("sha256").update(der).digest("hex").slice(0, 32);
  const id = [...hex].map((ch) => String.fromCharCode(97 + parseInt(ch, 16))).join("");
  assert.equal(id, lock.extensionId);
  assert.equal(copy.key, manifest.key);
  assert.equal(copy.version, manifest.version);
  assert.ok(manifest.permissions.includes("nativeMessaging"));
  assert.ok(copy.permissions.includes("nativeMessaging"));
  assert.ok(existsSync(resolve(root, "apps/extension/src/common/native-bridge.js")));
  assert.ok(existsSync(resolve(root, "apps/extension/src/common/trustfive-bridge-client.js")));
  assert.ok(readFileSync(resolve(root, "apps/extension/src/common/auto-scan.js"), "utf8").includes("reply.data"));
});

test("verify-pins and prepare-node --check pass", () => {
  const pins = spawnSync(process.execPath, ["scripts/verify-pins.mjs"], { cwd: root, encoding: "utf8" });
  assert.equal(pins.status, 0, pins.stderr);
  assert.ok(pins.stdout.includes("[verify-pins] OK"));
  const node = spawnSync(process.execPath, ["scripts/prepare-node.mjs", "--check"], { cwd: root, encoding: "utf8" });
  assert.equal(node.status, 0, node.stderr);
  assert.ok(node.stdout.includes(lock.nodeSha256));
});

test("installer hooks cover every Chromium browser, vault removal and MCP cleanup", () => {
  const hooks = readFileSync(resolve(root, "apps/desktop/src-tauri/windows/hooks.nsh"), "utf8");
  for (const key of [
    "Software\\Google\\Chrome\\NativeMessagingHosts",
    "Software\\Microsoft\\Edge\\NativeMessagingHosts",
    "Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts",
    "Software\\Chromium\\NativeMessagingHosts",
  ]) {
    assert.ok(hooks.includes(key), key);
  }
  assert.ok(hooks.includes(`chrome-extension://${lock.extensionId}/`));
  assert.equal(hooks.includes("__EXTENSION_ID__"), false);
  assert.ok(hooks.includes('RMDir /r "$APPDATA\\TrustFive"'));
  assert.ok(hooks.includes("remove-mcp"));
  const verify = readFileSync(resolve(root, "scripts/verify-uninstall.ps1"), "utf8");
  assert.ok(verify.includes("%APPDATA%\\TrustFive"));
  assert.ok(verify.includes("NativeMessagingHosts"));
  assert.ok(verify.includes("remove-mcp-entries.ps1"));
});

test("Tauri config, brand assets and portable templates match the specification", () => {
  const conf = JSON.parse(readFileSync(resolve(root, "apps/desktop/src-tauri/tauri.conf.json"), "utf8"));
  assert.equal(conf.productName, "TrustFive Agent");
  assert.equal(conf.identifier, "co.uk.trustfive.agent");
  assert.equal(conf.version, "0.1.0");
  assert.equal(conf.build.frontendDist, "../dist");
  assert.equal(conf.build.devUrl, "http://localhost:1420");
  assert.deepEqual(conf.bundle.targets, ["nsis"]);
  assert.deepEqual(conf.bundle.externalBin, ["binaries/node"]);
  assert.equal(conf.bundle.windows.nsis.installMode, "currentUser");
  assert.ok(existsSync(resolve(root, "brand/icon.ico")));
  assert.ok(existsSync(resolve(root, "brand/installer-header.bmp")));
  assert.ok(existsSync(resolve(root, "apps/desktop/brand/icon.ico")));
  for (const name of ["install-bridge.cmd", "uninstall-bridge.cmd", "start.cmd"]) {
    const text = readFileSync(resolve(root, "scripts/templates", name), "utf8");
    if (name === "install-bridge.cmd") assert.ok(text.includes("__EXTENSION_ID__"));
  }
  const portable = readFileSync(resolve(root, "scripts/build-portable-zip.ps1"), "utf8");
  assert.ok(portable.includes("TrustFive-Portable-$Version.zip"));
  assert.ok(portable.includes("__EXTENSION_ID__"));
  assert.ok(portable.includes("install-bridge.cmd"));
  const bridgeTemplate = JSON.parse(readFileSync(resolve(root, "apps/desktop/src-tauri/resources/bridge/trustfive-bridge.json.template"), "utf8"));
  assert.equal(bridgeTemplate.path, "__BRIDGE_EXE_ABSOLUTE_PATH__");
  assert.deepEqual(bridgeTemplate.allowed_origins, ["chrome-extension://__EXTENSION_ID__/"]);
});

test("frontend and workflow files have the required safety and flow hooks", () => {
  const html = readFileSync(resolve(root, "apps/desktop/src/index.html"), "utf8");
  const js = readFileSync(resolve(root, "apps/desktop/src/main.js"), "utf8");
  for (const id of ["status-node", "status-bridge", "status-vault", "status-extension", "root-list", "save-consent", "run-scan", "open-extension", "done-panel", "launch-check"]) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  assert.ok(js.includes("Connected to TrustFive"));
  assert.ok(js.includes("setInterval(refreshStatus, 2000)"));
  assert.ok(js.includes("reset_vault"));
  const workflow = readFileSync(resolve(root, ".github/workflows/agent-release.yml"), "utf8");
  assert.ok(workflow.includes("windows-latest"));
  assert.ok(workflow.includes("verify-pins.mjs --online"));
  assert.ok(workflow.includes("build-installer.ps1"));
  assert.ok(workflow.includes("signtool") || workflow.includes("WINDOWS_CERTIFICATE_BASE64"));
  assert.ok(workflow.includes("TrustFive-Portable-*.zip"));
});
