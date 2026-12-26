// Connect tools: detection, setup through the bundled router rules, and undo.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { listConnectTools, setupConnectTool, routerSettings } from "../tools/connect-tools.mjs";
import { createService } from "../service/server.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "trust5-connect-tools-"));
const KEY = "fllm-test-connect-key-1234567890";

function prepareRoot() {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, ".env"), `FREE_LLM_ROUTER_API_KEY=${KEY}\n`);
  return dir;
}

test("routerSettings reads the local key and port without exposing the key", () => {
  const dir = prepareRoot();
  const home = tmp();
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ api_key: "older-key", port: 4123 }));
  const r = routerSettings(dir, { FREE_LLM_HOME: home, HOME: home });
  assert.equal(r.configured, true);
  assert.equal(r.port, 4123);
  assert.equal(r.v1, "http://127.0.0.1:4123/v1");
  assert.equal(JSON.stringify({ configured: r.configured, bundled: r.bundled, port: r.port, v1: r.v1 }).includes(KEY), false);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});

test("listConnectTools detects installed and configured tools and never returns the key", () => {
  const dir = prepareRoot();
  fs.mkdirSync(path.join(dir, "tools", "free-llm-router", "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "tools", "free-llm-router", "src", "setup.js"), "// stub\n");
  const home = tmp();
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(home, ".claude", "settings.json"), JSON.stringify({ env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:4000", ANTHROPIC_AUTH_TOKEN: KEY } }));
  const env = { HOME: home, USERPROFILE: home, FREE_LLM_HOME: path.join(home, "ff") };
  const spawnSyncImpl = (cmd, [name]) => ({
    status: ["claude", "codex"].includes(name) ? 0 : 1,
    stdout: ["claude", "codex"].includes(name) ? `/fake/bin/${name}\n` : "",
  });
  const list = listConnectTools({ rootDir: dir, env, platform: "linux", spawnSyncImpl });
  assert.equal(list.router.configured, true);
  assert.equal(list.router.baseUrl, "http://127.0.0.1:4000/v1");
  const byId = Object.fromEntries(list.tools.map((t) => [t.id, t]));
  assert.equal(byId.claude.installed, true);
  assert.equal(byId.claude.configured, true);
  assert.equal(byId.claude.canSetup, true);
  assert.equal(byId.codex.installed, true);
  assert.equal(byId.codex.configured, false);
  assert.equal(byId.qwen.installed, false);
  assert.equal(byId.qwen.setup?.canSetup, undefined);
  assert.equal(byId.qwen.canSetup, false);
  assert.equal(byId.qwen.launchOnly, true);
  assert.equal(JSON.stringify(list).includes(KEY), false, "key is not in the tool list");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});

test("connect-tools CLI configures Claude Code and removes it again without printing the key", () => {
  const dir = prepareRoot();
  const home = tmp();
  const ffhome = path.join(home, "ff");
  const baseEnv = { ...process.env, HOME: home, USERPROFILE: home, FREE_LLM_HOME: ffhome };
  const run = (...args) => spawnSync(process.execPath, [path.join(root, "tools", "connect-tools.mjs"), ...args, "--root", dir], { encoding: "utf8", env: baseEnv });

  const add = run("setup", "claude");
  assert.equal(add.status, 0, add.stderr);
  assert.equal(add.stdout.includes(KEY), false, "key is not printed");
  assert.equal(add.stderr.includes(KEY), false);
  const settings = JSON.parse(fs.readFileSync(path.join(home, ".claude", "settings.json"), "utf8"));
  assert.equal(settings.env.ANTHROPIC_BASE_URL, "http://127.0.0.1:4000");
  assert.equal(settings.env.ANTHROPIC_AUTH_TOKEN, KEY);
  assert.equal(settings.env.ANTHROPIC_DEFAULT_SONNET_MODEL, "auto:coding");

  const list = run("list", "--json");
  assert.equal(list.status, 0, list.stderr);
  assert.equal(list.stdout.includes(KEY), false);
  assert.equal(JSON.parse(list.stdout).tools.find((t) => t.id === "claude").configured, true);

  const remove = run("setup", "claude", "--remove");
  assert.equal(remove.status, 0, remove.stderr);
  const after = JSON.parse(fs.readFileSync(path.join(home, ".claude", "settings.json"), "utf8"));
  assert.equal(after.env, undefined);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});

test("helper service exposes Connect tools with auth and CORS, and never returns a key", async () => {
  const dir = tmp();
  const calls = [];
  const app = createService({
    dataDir: dir,
    token: "helper-test-token",
    toolsApi: {
      list: () => ({ router: { configured: true, bundled: true, port: 4000, baseUrl: "http://127.0.0.1:4000/v1", dashboardUrl: "http://127.0.0.1:4000", note: "ready" }, tools: [{ id: "claude", name: "Claude Code", installed: true, configured: false, canSetup: true }], note: "test" }),
      setup: (id, args) => { calls.push({ id, args }); return { ok: true, id, name: "Claude Code", configured: !args.remove, note: args.remove ? "Removed." : "Connected.", file: "/home/me/.claude/settings.json" }; },
    },
  });
  const info = await app.listen(0);
  try {
    const origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
    assert.equal((await fetch(`${info.url}/tools`)).status, 401);
    const pre = await fetch(`${info.url}/tools/setup`, { method: "OPTIONS", headers: { origin } });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get("access-control-allow-origin"), origin);
    assert.match(pre.headers.get("access-control-allow-headers") || "", /authorization/);
    const headers = { authorization: "Bearer helper-test-token" };
    const list = await (await fetch(`${info.url}/tools`, { headers })).json();
    assert.equal(list.ok, true);
    assert.equal(list.router.baseUrl, "http://127.0.0.1:4000/v1");
    assert.equal(JSON.stringify(list).includes(KEY), false);
    const postHeaders = { ...headers, "content-type": "application/json" };
    const post = await fetch(`${info.url}/tools/setup`, { method: "POST", headers: postHeaders, body: JSON.stringify({ id: "claude" }) });
    assert.equal(post.status, 200);
    assert.equal((await post.json()).configured, true);
    assert.equal(calls[0].id, "claude");
    assert.equal(calls[0].args.remove, false);
    const undo = await fetch(`${info.url}/tools/setup`, { method: "POST", headers: postHeaders, body: JSON.stringify({ id: "claude", remove: true }) });
    assert.equal((await undo.json()).configured, false);
    assert.equal(calls[1].args.remove, true);
    assert.equal((await fetch(`${info.url}/tools/setup`, { method: "POST", headers: postHeaders, body: JSON.stringify({}) })).status, 400);
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("setupConnectTool refuses tools with no automatic setup and missing router key", () => {
  const dir = tmp();
  assert.throws(() => setupConnectTool("qwen", { rootDir: dir, env: { FREE_LLM_HOME: path.join(dir, "ff") } }), /cannot be configured automatically/);
  assert.throws(() => setupConnectTool("claude", { rootDir: dir, env: { FREE_LLM_HOME: path.join(dir, "ff") } }), /Start Trust5 local AI once/);
  fs.rmSync(dir, { recursive: true, force: true });
});
