// Trust5 shared-vault bridge: native host registration, protocol handler and
// a real framed stdio session against the local helper service.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  NATIVE_BRIDGE_HOST_NAME,
  NATIVE_BRIDGE_CMD,
  buildNativeBridgeManifest,
  registerNativeBridgeHost,
  registerNativeHosts,
} from "../service/native-host-register.mjs";
import { handleBridgeMessage } from "../service/trustfive-bridge.mjs";
import { createService } from "../service/server.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const EXT = "abcdefghijklmnopabcdefghijklmnop";
const EXT2 = "ponmlkjihgfedcbaponmlkjihgfedcba";

test("bridge host manifest lists exact paired extension ids only", () => {
  const manifest = buildNativeBridgeManifest({
    extensionId: EXT,
    extensionIds: [EXT2, "bad", EXT],
    hostPath: "C:\\Trust5\\Trust5-Bridge-Host.cmd",
  });
  assert.equal(manifest.name, NATIVE_BRIDGE_HOST_NAME);
  assert.equal(manifest.name, "co.uk.trustfive.bridge");
  assert.equal(manifest.type, "stdio");
  assert.deepEqual(manifest.allowed_origins, [
    `chrome-extension://${EXT}/`,
    `chrome-extension://${EXT2}/`,
  ]);
  assert.equal(buildNativeBridgeManifest({ extensionId: "bad", hostPath: "x" }), null);
  assert.equal(buildNativeBridgeManifest({ extensionId: EXT, hostPath: "" }), null);
});

test("Windows registration writes both manifests and per-user Chrome/Edge/Chromium keys", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-bridge-reg-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  const opts = {
    extensionId: EXT,
    dataDir: dir,
    rootDir: root,
    platform: "win32",
    run: (cmd, args, o) => calls.push({ cmd, args, o }),
  };
  const result = registerNativeHosts(opts);
  assert.deepEqual(result, { helper: true, bridge: true });
  const helperManifest = JSON.parse(readFileSync(join(dir, "com.trust5.helper.json"), "utf8"));
  const bridgeManifest = JSON.parse(readFileSync(join(dir, "co.uk.trustfive.bridge.json"), "utf8"));
  assert.ok(helperManifest.path.endsWith("Trust5-Native-Host.cmd"));
  assert.ok(bridgeManifest.path.endsWith(NATIVE_BRIDGE_CMD));
  assert.deepEqual(bridgeManifest.allowed_origins, [`chrome-extension://${EXT}/`]);
  const keys = calls.map((c) => c.args[1]);
  for (const key of [
    "HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\co.uk.trustfive.bridge",
    "HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\co.uk.trustfive.bridge",
    "HKCU\\Software\\Chromium\\NativeMessagingHosts\\co.uk.trustfive.bridge",
    "HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.trust5.helper",
  ]) assert.ok(keys.includes(key), `registered ${key}`);
  for (const c of calls) {
    assert.equal(c.cmd, "reg.exe");
    assert.ok(c.args.every((a) => !String(a).includes("HKLM")));
    assert.equal(c.o.windowsHide, true);
  }
  // Non-Windows and missing launcher do nothing.
  let count = 0;
  assert.equal(registerNativeBridgeHost({ ...opts, platform: "linux", run: () => { count += 1; } }), false);
  assert.equal(count, 0);
});

test("bridge protocol handler maps requests to helper routes and never echoes secrets", async () => {
  const calls = [];
  const deps = {
    ensureHelper: async () => true,
    helperHealth: async () => true,
    helperRequest: async (path, opts = {}) => {
      calls.push({ path, opts });
      if (path === "/bridge/providers") return { ok: true, status: 200, body: { providers: [{ id: "openai", apiKey: "sk-secret-value-123456" }], vault: { exists: true, locked: false } } };
      if (path === "/providers" && opts.method === "POST") return { ok: true, status: 200, body: { provider: { id: opts.body.id, hasKey: true } } };
      if (path.startsWith("/providers/") && opts.method === "DELETE") return { ok: true, status: 200, body: { removed: "openai" } };
      if (path === "/scanner/run") return { ok: true, status: 200, body: { ok: true, working: [], vaultSaved: 0 } };
      if (path === "/vault/unlock") return { ok: true, status: 200, body: { locked: false } };
      if (path === "/health") return { ok: true, status: 200, body: { ok: true, service: "trust5-service", version: "0.1.0", vault: { exists: true, locked: false } } };
      return { ok: false, status: 404, error: "not found" };
    },
  };
  const providers = await handleBridgeMessage({ type: "getProviders" }, deps);
  assert.equal(providers.ok, true);
  assert.equal(providers.count, 1);
  assert.equal(calls.at(-1).path, "/bridge/providers");

  const saved = await handleBridgeMessage({
    type: "saveProvider",
    provider: { id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", apiKey: "sk-secret-value-123456", evil: "drop-me" },
  }, deps);
  assert.equal(saved.ok, true);
  const saveCall = calls.find((c) => c.path === "/providers");
  assert.equal(saveCall.opts.body.evil, undefined, "unknown fields are dropped");
  assert.ok(!JSON.stringify(saved).includes("sk-secret-value-123456"), "reply never repeats the key");

  const removed = await handleBridgeMessage({ type: "removeProvider", providerId: "openai" }, deps);
  assert.equal(removed.ok, true);
  assert.equal(calls.find((c) => c.opts.method === "DELETE").path, "/providers/openai");

  const scan = await handleBridgeMessage({ type: "scan", input: { scanPc: true } }, deps);
  assert.equal(scan.ok, true);
  const scanCall = calls.find((c) => c.path === "/scanner/run");
  assert.equal(scanCall.opts.body.saveToVault, true);

  const unlocked = await handleBridgeMessage({ type: "unlockVault", passphrase: "my-long-secret-passphrase" }, deps);
  assert.equal(unlocked.ok, true);
  assert.ok(!JSON.stringify(unlocked).includes("my-long-secret-passphrase"));

  const status = await handleBridgeMessage({ type: "status" }, deps);
  assert.equal(status.ok, true);
  assert.equal(status.vault.locked, false);

  const bad = await handleBridgeMessage({ type: "nope" }, deps);
  assert.equal(bad.ok, false);
  assert.match(bad.error, /Unknown bridge request/);
});

test("scanner saveToVault writes working keys into the shared vault; bridge route needs the token", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-bridge-vault-"));
  const KEY = "sk-proj-bridgeeeeeeeeeeeeeeeeeeeeeeee1111";
  const app = createService({
    dataDir: dir,
    token: "bridge-test-token",
    autoVault: true,
    scannerDeps: {
      scanLocal: async () => ({ filesRead: 1, candidates: [{ value: KEY, providers: ["openai"], varNames: ["OPENAI_API_KEY"], hits: 1, sources: ["test/.env"] }] }),
      testKeys: async () => [{ value: KEY, status: "working", providerTested: "openai", providers: ["openai"], sources: ["test/.env"], models: ["gpt-bridge"], httpStatus: 200 }],
    },
  });
  const info = await app.listen(0);
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
  const headers = { authorization: "Bearer bridge-test-token", "content-type": "application/json" };
  const scan = await fetch(`${info.url}/scanner/run`, {
    method: "POST",
    headers,
    body: JSON.stringify({ roots: [root], test: true, delayMs: 0, saveToVault: true }),
  }).then((r) => r.json());
  assert.equal(scan.ok, true);
  assert.equal(scan.vaultSaved, 1);
  assert.equal(scan.working[0].value, KEY, "the extension still receives the working key from the scanner");
  const list = await fetch(`${info.url}/providers`, { headers }).then((r) => r.json());
  const openai = list.providers.find((p) => p.id === "openai");
  assert.ok(openai);
  assert.equal(openai.hasKey, true);
  assert.equal(openai.models.includes("gpt-bridge"), true);
  assert.ok(!JSON.stringify(list).includes(KEY));
  assert.equal(app.vault.getProviderSecret("openai").apiKey, KEY);
  assert.ok(!readFileSync(join(dir, "vault.json"), "utf8").includes(KEY));
  assert.equal((await fetch(`${info.url}/bridge/providers`)).status, 401, "full provider route needs the bearer token");
  const full = await fetch(`${info.url}/bridge/providers`, { headers }).then((r) => r.json());
  assert.equal(full.providers.find((p) => p.id === "openai").apiKey, KEY);
});

test("native bridge speaks framed native messaging against the real helper", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-bridge-spawn-"));
  // No explicit token: the helper writes token.txt, which the bridge reads.
  const app = createService({ dataDir: dir, autoVault: true });
  const info = await app.listen(0);
  const port = new URL(info.url).port;
  const KEY = "sk-proj-spawnbridgeeeeeeeeeeeeeeeeeee2222";
  const child = spawn(process.execPath, [join(root, "service/trustfive-bridge.mjs")], {
    cwd: root,
    env: { ...process.env, TRUST5_PORT: port, TRUST5_DATA_DIR: dir, TRUST5_ROOT: root },
    stdio: ["pipe", "pipe", "pipe"],
  });
  t.after(async () => {
    try { child.kill("SIGTERM"); } catch { /* gone */ }
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let buf = Buffer.alloc(0);
  const replies = [];
  let waiter = null;
  child.stdout.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 4) {
      const len = buf.readUInt32LE(0);
      if (buf.length < 4 + len) break;
      replies.push(JSON.parse(buf.subarray(4, 4 + len).toString("utf8")));
      buf = buf.subarray(4 + len);
    }
    if (waiter) { const w = waiter; waiter = null; w(); }
  });
  const send = (msg) => {
    const data = Buffer.from(JSON.stringify(msg));
    const header = Buffer.alloc(4);
    header.writeUInt32LE(data.length, 0);
    child.stdin.write(Buffer.concat([header, data]));
  };
  const waitFor = async (n, timeoutMs = 5000) => {
    const deadline = Date.now() + timeoutMs;
    while (replies.length < n) {
      if (Date.now() > deadline) throw new Error(`bridge reply timeout (${replies.length}/${n})`);
      await new Promise((r) => { waiter = r; setTimeout(r, 100); });
    }
    return replies;
  };

  send({ id: "1", type: "status" });
  let got = await waitFor(1);
  assert.equal(got[0].ok, true);
  assert.equal(got[0].helper, true);
  assert.equal(got[0].vault.locked, false);
  assert.ok(!JSON.stringify(got[0]).includes(app.token), "status never leaks the helper token");

  send({ id: "2", type: "saveProvider", provider: { id: "groq", name: "Groq", kind: "openai", baseUrl: "https://api.groq.com/openai/v1", apiKey: KEY, models: ["llama-test"] } });
  got = await waitFor(2);
  assert.equal(got[1].ok, true);
  assert.ok(!JSON.stringify(got[1]).includes(KEY));

  send({ id: "3", type: "getProviders" });
  got = await waitFor(3);
  assert.equal(got[2].ok, true);
  assert.equal(got[2].providers.find((p) => p.id === "groq").apiKey, KEY);
  assert.equal(got[2].providers.find((p) => p.id === "groq").models[0], "llama-test");

  child.stdin.end();
  await new Promise((r) => setTimeout(r, 200));
});
