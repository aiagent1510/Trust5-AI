// Unit tests for the local AI startup helper (router + optional ngrok).
// These use fake fetch/spawn so they run without network, ngrok, or a PC.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseEnvFile,
  loadLocalEnv,
  BAZAARLINK_MODEL_PRIORITY,
  builtinKeyPath,
  extensionDir,
  dropLegacyLlm7Provider,
  findRouterKey,
  preferBazaarLink,
  readRouterConfigKey,
  writeBuiltinRouterKey,
  redact,
  routerBranding,
  stopRunningRouter,
  checkReadyModels,
  startLocalRouter,
  ngrokDownloadInfo,
  findNgrok,
  startNgrokTunnel,
  tunnelFromApi,
  routerHasProviderKeys,
  routerProviderSlugs,
  sanitizeNgrokEnv,
  sanitizeRouterEnv,
  runStartup,
} from "../tools/start-local-ai.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (name) => fs.readFileSync(path.join(root, name), "utf8");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "trust5-local-ai-"));

function resp(status, json) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return json; },
    async text() { return JSON.stringify(json); },
  };
}

const fakeSleep = async () => {};

test("parseEnvFile reads simple KEY=VALUE lines and skips comments", () => {
  const env = parseEnvFile("# comment\nA=one\nB = \"two words\"\nC='three'\nnot a line\n=empty\nD=\n");
  assert.deepEqual(env, { A: "one", B: "two words", C: "three", D: "" });
});

test("loadLocalEnv fills missing values from .env but keeps real environment values", () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, ".env"), "NGROK_AUTHTOKEN=from-file\nFREE_LLM_ROUTER_API_KEY=file-key\n");
  const env = loadLocalEnv(dir, { NGROK_AUTHTOKEN: "from-env" });
  assert.equal(env.NGROK_AUTHTOKEN, "from-env");
  assert.equal(env.FREE_LLM_ROUTER_API_KEY, "file-key");
});

test("findRouterKey prefers env, then builtin-key.json, then router config", () => {
  const dir = tmp();
  assert.equal(findRouterKey(dir, { FREE_LLM_ROUTER_API_KEY: "env-key", FREE_LLM_HOME: path.join(dir, "none") }), "env-key");
  fs.mkdirSync(path.join(dir, "src", "common"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "common", "builtin-key.json"), JSON.stringify({ apiKey: "browser-key", aimlapiKey: "x" }));
  assert.equal(findRouterKey(dir, { FREE_LLM_HOME: path.join(dir, "none") }), "browser-key");
  const home = path.join(dir, "ff");
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ api_key: "router-key" }));
  const dir2 = tmp();
  assert.equal(findRouterKey(dir2, { FREE_LLM_HOME: home }), "router-key");
  assert.equal(readRouterConfigKey({ FREE_LLM_HOME: home }), "router-key");
});

test("writeBuiltinRouterKey updates the router key, copies the AI/ML key and drops an old LLM7 key", () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, "src", "common"), { recursive: true });
  const file = path.join(dir, "src", "common", "builtin-key.json");
  fs.writeFileSync(file, JSON.stringify({ aimlapiKey: "old-aiml-value", llm7Key: "old-llm7-value-12345" }));
  const env = { LLM7_API_KEY: "llm7-test-key-12345678", AIMLAPI_API_KEY: "aiml-test-key-12345678" };
  assert.equal(writeBuiltinRouterKey(dir, "fllm-test", env), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { aimlapiKey: "aiml-test-key-12345678", apiKey: "fllm-test" });
  assert.equal(writeBuiltinRouterKey(dir, "fllm-test", env), false, "second write is a no-op");
});

test("redact removes secrets from status text", () => {
  const text = redact("failed with key fllm-secret123 and token tok_secret", ["fllm-secret123", "tok_secret"]);
  assert.equal(text.includes("fllm-secret123"), false);
  assert.equal(text.includes("tok_secret"), false);
  assert.match(text, /\*\*\*/);
});

test("checkReadyModels reports ready count and handles wrong key", async () => {
  const ok = await checkReadyModels(4000, "k", async () => resp(200, { data: [{ id: "auto" }, { id: "model-a" }] }));
  assert.equal(ok.ready, true);
  assert.equal(ok.count, 2);
  const none = await checkReadyModels(4000, "k", async () => resp(200, { data: [] }));
  assert.equal(none.ready, false);
  assert.equal(none.count, 0);
  const bad = await checkReadyModels(4000, "k", async () => resp(401, { error: { message: "bad key" } }));
  assert.equal(bad.authFailed, true);
  assert.equal(bad.ready, false);
});

test("startLocalRouter does not spawn when the router is already healthy", async () => {
  let spawned = 0;
  const r = await startLocalRouter({
    rootDir: root,
    env: {},
    fetchImpl: async () => resp(200, { ok: true }),
    spawnImpl: () => { spawned++; return { pid: 1, unref() {}, on() {} }; },
  });
  assert.equal(r.running, true);
  assert.equal(r.started, false);
  assert.equal(spawned, 0);
});

test("routerBranding tells the Trust5 dashboard from an old blue Free-LLM Router", async () => {
  const page = (html) => async (url) => {
    assert.match(String(url), /\/$/);
    return { ok: true, status: 200, async text() { return html; } };
  };
  assert.equal(await routerBranding(4000, page("<title>Trust5 LM Router</title>")), "trust5");
  assert.equal(await routerBranding(4000, page("<title>Free-LLM Router</title>")), "upstream");
  assert.equal(await routerBranding(4000, async () => { throw new Error("offline"); }), null);
});

test("stopRunningRouter only stops a node process that names the Free-LLM router", () => {
  let seen = null;
  const run = stopRunningRouter(4000, {
    platform: "win32",
    spawnSyncImpl: (cmd, args) => {
      seen = { cmd, args };
      return { status: 0, stdout: "stopped\r\n" };
    },
  });
  assert.equal(run, "stopped");
  assert.equal(seen.cmd, "powershell.exe");
  const script = seen.args[seen.args.length - 1];
  assert.match(script, /Get-NetTCPConnection/);
  assert.match(script, /free-llm/);
  assert.match(script, /Stop-Process/);
  assert.ok(script.includes("'^node(\\.exe)?$'"), "node.exe matches with one regex backslash");
  assert.ok(!script.includes("'^node(\\\\.exe)?$'"), "no double-escaped regex that misses node.exe");
  assert.match(script, /netstat\.exe/, "falls back to netstat when Get-NetTCPConnection fails");
  assert.equal(stopRunningRouter(4000, { platform: "linux" }), "unsupported");
});

test("startLocalRouter replaces an old blue Free-LLM Router with the Trust5 version", async () => {
  const dir = tmp();
  const entry = path.join(dir, "tools", "free-llm-router", "bin", "free-llm.js");
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(entry, "// stub\n");
  let phase = "old";
  let stopped = 0;
  let spawned = 0;
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.endsWith("/health")) return resp(phase === "down" ? 503 : 200, { ok: phase !== "down" });
    if (u.endsWith("/")) {
      return {
        ok: true,
        status: 200,
        async text() {
          return phase === "old" ? "<title>Free-LLM Router</title>" : "<title>Trust5 LM Router</title>";
        },
      };
    }
    return resp(404, {});
  };
  const r = await startLocalRouter({
    rootDir: dir,
    env: { FREE_LLM_HOME: path.join(dir, "ffhome") },
    key: "fllm-test-key",
    fetchImpl,
    stopRouterImpl: () => { stopped++; phase = "down"; return "stopped"; },
    spawnImpl: () => { spawned++; phase = "new"; return { pid: 5151, unref() {}, on() {} }; },
    pollMs: 1,
    sleepImpl: fakeSleep,
  });
  assert.equal(stopped, 1);
  assert.equal(spawned, 1);
  assert.equal(r.running, true);
  assert.equal(r.started, true);
});

test("startLocalRouter keeps already-green Trust5 router running", async () => {
  const dir = tmp();
  let spawned = 0;
  let stopped = 0;
  const r = await startLocalRouter({
    rootDir: dir,
    env: {},
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.endsWith("/health")) return resp(200, { ok: true });
      if (u.endsWith("/")) return { ok: true, status: 200, async text() { return "<title>Trust5 LM Router</title>"; } };
      return resp(404, {});
    },
    stopRouterImpl: () => { stopped++; return "stopped"; },
    spawnImpl: () => { spawned++; return { pid: 1, unref() {}, on() {} }; },
  });
  assert.equal(r.running, true);
  assert.equal(r.started, false);
  assert.equal(stopped, 0);
  assert.equal(spawned, 0);
});

test("startLocalRouter spawns with the router key in the environment and waits for health", async () => {
  const dir = tmp();
  const entry = path.join(dir, "tools", "free-llm-router", "bin", "free-llm.js");
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(entry, "// stub\n");
  let calls = 0;
  let seen = null;
  const r = await startLocalRouter({
    rootDir: dir,
    env: { PATH: process.env.PATH, FREE_LLM_HOME: path.join(dir, "ffhome"), FREE_LLM_KEY_BAZAARLINK: "sk-bl-test-123456", LLM7_API_KEY: "lm7-old-paid-key-123", FREE_LLM_KEY_LLM7_IO: "lm7-old-paid-key-123", NGROK_AUTHTOKEN: "ngrok-secret-123" },
    key: "fllm-env-key",
    fetchImpl: async () => { calls++; return resp(calls >= 2 ? 200 : 503, { ok: calls >= 2 }); },
    spawnImpl: (cmd, args, opts) => { seen = { cmd, args, opts }; return { pid: 4242, unref() {}, on() {} }; },
    pollMs: 1,
    sleepImpl: fakeSleep,
  });
  assert.equal(r.running, true);
  assert.equal(r.started, true);
  assert.ok(seen);
  assert.equal(seen.args[0], entry);
  assert.equal(seen.args[1], "start");
  assert.equal(seen.opts.env.FREE_LLM_API_KEY, "fllm-env-key");
  assert.equal(seen.opts.env.FREE_LLM_KEY_BAZAARLINK, "sk-bl-test-123456", "router provider keys from .env pass to the router");
  assert.equal(seen.opts.env.LLM7_API_KEY, undefined, "old LLM7 key is not passed to the router");
  assert.equal(seen.opts.env.FREE_LLM_KEY_LLM7_IO, undefined, "old LLM7 provider env key is not passed to the router");
  assert.equal(seen.opts.env.NGROK_AUTHTOKEN, undefined, "ngrok token is not passed to the router");
  assert.equal(seen.opts.env.FREE_LLM_PORT, "4000");
  assert.equal(seen.opts.env.FREE_LLM_HOST, "127.0.0.1");
  assert.equal(seen.opts.detached, true);
  assert.equal(seen.opts.windowsHide, true);
  assert.equal(fs.existsSync(path.join(dir, ".service-data", "free-llm-router.log")), true);
});

test("startLocalRouter reports a clear error when the router does not become healthy", async () => {
  const dir = tmp();
  const entry = path.join(dir, "tools", "free-llm-router", "bin", "free-llm.js");
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(entry, "// stub\n");
  const r = await startLocalRouter({
    rootDir: dir,
    env: {},
    key: "k",
    fetchImpl: async () => { throw new Error("refused"); },
    spawnImpl: () => ({ pid: 1, unref() {}, on() {} }),
    pollMs: 1,
    waitMs: 5,
    sleepImpl: fakeSleep,
  });
  assert.equal(r.running, false);
  assert.match(r.error, /did not start/);
});

test("ngrok helpers pick the right download, find a local binary, and read the tunnel URL", async () => {
  assert.equal(ngrokDownloadInfo("win32", "x64").filename, "ngrok-v3-stable-windows-amd64.zip");
  assert.equal(ngrokDownloadInfo("linux", "x64").filename, "ngrok-v3-stable-linux-amd64.tgz");
  assert.equal(ngrokDownloadInfo("darwin", "arm64").filename, "ngrok-v3-stable-darwin-arm64.zip");
  const dir = tmp();
  const bin = path.join(dir, "tools", "ngrok", "ngrok");
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  fs.writeFileSync(bin, "stub");
  assert.equal(findNgrok(dir, {}, "linux", () => ({ status: 1 })), bin);
  const url = await tunnelFromApi(4000, async () => resp(200, {
    tunnels: [
      { public_url: "https://other.ngrok-free.app", config: { addr: "http://127.0.0.1:9999" } },
      { public_url: "https://muse.ngrok-free.app", config: { addr: "http://127.0.0.1:4000" } },
    ],
  }));
  assert.equal(url, "https://muse.ngrok-free.app");
  const noMatch = await tunnelFromApi(4001, async () => resp(200, { tunnels: [] }));
  assert.equal(noMatch, "");
});

test("startNgrokTunnel skips without a token and passes the token in the environment only", async () => {
  const dir = tmp();
  let seen = null;
  const skipped = await startNgrokTunnel({ rootDir: dir, env: {}, port: 4000, ngrokPath: "/bin/true" });
  assert.equal(skipped.skipped, true);

  let polls = 0;
  let tunnelResponse = null;
  const env = {
    PATH: "/usr/bin:/bin",
    NGROK_AUTHTOKEN: "tok-secret-123",
    FREE_LLM_KEY_BAZAARLINK: "sk-bl-private-123",
    FREE_LLM_ROUTER_API_KEY: "fllm-private-123",
  };
  const r = await startNgrokTunnel({
    rootDir: dir,
    env,
    port: 4000,
    ngrokPath: "/usr/bin/ngrok",
    fetchImpl: async (url) => {
      if (url.includes("/api/tunnels")) {
        polls++;
        if (polls === 2) tunnelResponse = { tunnels: [{ public_url: "https://demo.ngrok-free.app", config: { addr: "http://127.0.0.1:4000" } }] };
        if (!tunnelResponse) throw new Error("not up");
        return resp(200, tunnelResponse);
      }
      return resp(404, {});
    },
    spawnImpl: (cmd, args, opts) => { seen = { cmd, args, opts }; return { pid: 77, unref() {}, on() {} }; },
    pollMs: 1,
    sleepImpl: fakeSleep,
  });
  assert.equal(r.running, true);
  assert.equal(r.url, "https://demo.ngrok-free.app");
  assert.deepEqual(seen.args, ["http", "4000"]);
  assert.equal(seen.opts.env.NGROK_AUTHTOKEN, "tok-secret-123");
  assert.equal(seen.opts.env.PATH, env.PATH, "ngrok keeps PATH");
  assert.equal(seen.opts.env.FREE_LLM_KEY_BAZAARLINK, undefined, "ngrok does not get provider keys");
  assert.equal(seen.opts.env.NGROK_AUTHTOKEN, "tok-secret-123");
  assert.equal(seen.opts.env.FREE_LLM_ROUTER_API_KEY, undefined, "ngrok does not get the router key");
  assert.equal(seen.args.join(" ").includes("tok-secret-123"), false, "token must not be on the command line");
  assert.equal(fs.readFileSync(path.join(dir, ".service-data", "ngrok-url.txt"), "utf8").trim(), "https://demo.ngrok-free.app");
  assert.equal(fs.readFileSync(path.join(dir, ".service-data", "ngrok-url.txt"), "utf8").includes("tok-secret-123"), false);
});

test("runStartup reports router not ready when no free provider key is set, without leaking keys", async () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, "src", "common"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "common", "builtin-key.json"), JSON.stringify({ apiKey: "fllm-secret-key" }));
  const entry = path.join(dir, "tools", "free-llm-router", "bin", "free-llm.js");
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(entry, "// stub\n");
  let calls = 0;
  const fetchImpl = async (url) => {
    if (url.endsWith("/health")) { calls++; return resp(calls >= 2 ? 200 : 503, { ok: calls >= 2 }); }
    if (url.includes("/v1/models")) return resp(200, { data: [] });
    throw new Error("unexpected " + url);
  };
  const r = await runStartup({
    rootDir: dir,
    env: { FREE_LLM_ROUTER_API_KEY: "fllm-secret-key", FREE_LLM_HOME: path.join(dir, "ffhome"), NGROK_AUTHTOKEN: "" },
    port: 4000,
    tunnel: false,
    quiet: true,
    fetchImpl,
    spawnImpl: () => ({ pid: 9, unref() {}, on() {} }),
    pollMs: 1,
    sleepImpl: fakeSleep,
  });
  assert.equal(r.ok, true);
  assert.equal(r.ready, false);
  assert.match(r.lines.join("\n"), /Add a free provider key in the router dashboard/);
  assert.equal(r.lines.join("\n").includes("fllm-secret-key"), false);
});

test("Windows startup files start setup, local AI stack, and the installer payload includes it", () => {
  const start = read("Start-Trust5.cmd");
  assert.match(start, /tools\\setup-local-ai\.mjs/);
  assert.match(start, /tools\\start-local-ai\.mjs/);
  assert.match(start, /call "%~dp0Scan-Trust5\.cmd"/);
  const hidden = read("Run-Helper-Hidden.vbs");
  assert.match(hidden, /tools\\start-local-ai\.mjs/);
  assert.match(hidden, /service\\startup-wrapper\.mjs/);
  const startup = read("Trust5-Startup.cmd");
  assert.match(startup, /tools\\setup-local-ai\.mjs/);
  assert.match(startup, /tools\\start-local-ai\.mjs/);
  assert.match(startup, /startup-wrapper\.mjs/);
  const installCmd = read("Install-Trust5.cmd");
  assert.match(installCmd, /tools\\setup-local-ai\.mjs/);
  const installPs = read("Install-Trust5.ps1");
  assert.match(installPs, /Join-Path \$Source "\.env"/);
  const installer = read("platform/scripts/build-installer.mjs");
  assert.match(installer, /free-llm-router/);
  assert.match(installer, /start-local-ai\.mjs/);
  const gitignore = read(".gitignore");
  assert.match(gitignore, /^\.env$/m);
  assert.match(gitignore, /^tools\/ngrok\/$/m);
  const example = read(".env.example");
  for (const name of ["FREE_LLM_ROUTER_API_KEY", "AIMLAPI_API_KEY", "NGROK_AUTHTOKEN", "FREE_LLM_KEY_BAZAARLINK", "FREE_LLM_KEY_AI_HORDE"]) assert.match(example, new RegExp("^" + name + "=$", "m"));
});
test("routerHasProviderKeys is false for guest mode and lists enabled provider keys", () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ providers: {} }));
  assert.equal(routerHasProviderKeys({ FREE_LLM_HOME: dir }), false);
  assert.deepEqual(routerProviderSlugs({ FREE_LLM_HOME: dir }), []);
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ providers: { groq: { enabled: true, keys: [{ value: "enc:v1:x" }] }, bazaarlink: { enabled: true, keys: [{ value: "enc:v1:y" }] } } }));
  assert.equal(routerHasProviderKeys({ FREE_LLM_HOME: dir }), true);
  assert.deepEqual(routerProviderSlugs({ FREE_LLM_HOME: dir }), ["bazaarlink", "groq"]);
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ providers: { groq: { enabled: false, keys: [{ value: "enc:v1:x" }] } } }));
  assert.equal(routerHasProviderKeys({ FREE_LLM_HOME: dir }), false);
  assert.equal(routerHasProviderKeys({ FREE_LLM_HOME: path.join(dir, "missing") }), false);
});

test("preferBazaarLink puts BazaarLink models first and keeps user chain entries after them", () => {
  const dir = tmp();
  const home = path.join(dir, "ffhome");
  assert.equal(preferBazaarLink({ FREE_LLM_HOME: home }), false, "no key and no config: no change");
  assert.equal(fs.existsSync(path.join(home, "config.json")), false);
  fs.mkdirSync(home, { recursive: true });
  const file = path.join(home, "config.json");
  fs.writeFileSync(file, JSON.stringify({ api_key: "fllm-k", providers: { bazaarlink: { enabled: true, keys: [{ value: "enc:v1:x" }] }, "ai-horde": { enabled: true, keys: [{ value: "enc:v1:y" }] } }, chain: ["groq-cloud/openai/gpt-oss-120b"] }));
  assert.equal(preferBazaarLink({ FREE_LLM_HOME: home }), true);
  const chain = JSON.parse(fs.readFileSync(file, "utf8")).chain;
  assert.deepEqual(chain.slice(0, BAZAARLINK_MODEL_PRIORITY.length), [...BAZAARLINK_MODEL_PRIORITY]);
  assert.equal(chain[chain.length - 1], "groq-cloud/openai/gpt-oss-120b");
  assert.equal(preferBazaarLink({ FREE_LLM_HOME: home }), false, "second call is a no-op");
  const home2 = path.join(dir, "ffhome2");
  assert.equal(preferBazaarLink({ FREE_LLM_HOME: home2, FREE_LLM_KEY_BAZAARLINK: "sk-bl-env-only" }), true, "env key creates the chain preference");
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home2, "config.json"), "utf8")).chain, [...BAZAARLINK_MODEL_PRIORITY]);
});

test("legacy LLM7 is removed from router env and router config, other providers stay", async () => {
  const clean = sanitizeRouterEnv({ LLM7_API_KEY: "a", FREE_LLM_KEY_LLM7_IO: "b", FREE_LLM_KEY_BAZAARLINK: "c", PATH: "p" });
  assert.deepEqual(clean, { FREE_LLM_KEY_BAZAARLINK: "c", PATH: "p" });
  const dir = tmp();
  const home = path.join(dir, "ffhome");
  fs.mkdirSync(home, { recursive: true });
  const cfgFile = path.join(home, "config.json");
  fs.writeFileSync(cfgFile, JSON.stringify({ api_key: "fllm-k", providers: { "llm7-io": { enabled: true, keys: [{ value: "enc:v1:x" }] }, bazaarlink: { enabled: true, keys: [{ value: "enc:v1:y" }] } } }));
  assert.equal(dropLegacyLlm7Provider({ FREE_LLM_HOME: home }), true);
  const cfg = JSON.parse(fs.readFileSync(cfgFile, "utf8"));
  assert.equal("llm7-io" in cfg.providers, false);
  assert.equal("bazaarlink" in cfg.providers, true);
  assert.equal(dropLegacyLlm7Provider({ FREE_LLM_HOME: home }), false, "second cleanup is a no-op");
  fs.mkdirSync(path.join(dir, "tools", "free-llm-router", "bin"), { recursive: true });
  fs.writeFileSync(path.join(dir, "tools", "free-llm-router", "bin", "free-llm.js"), "// stub\n");
  fs.writeFileSync(cfgFile, JSON.stringify({ api_key: "fllm-k", providers: { "llm7-io": { enabled: true, keys: [{ value: "enc:v1:x" }] } } }));
  let health = 0;
  const r = await startLocalRouter({
    rootDir: dir,
    env: { FREE_LLM_HOME: home, LLM7_API_KEY: "old-paid-key" },
    key: "fllm-k",
    fetchImpl: async () => { health++; return resp(health >= 2 ? 200 : 503, { ok: health >= 2 }); },
    spawnImpl: () => ({ pid: 5, unref() {}, on() {} }),
    pollMs: 1,
    sleepImpl: fakeSleep,
  });
  assert.equal(r.running, true);
  assert.equal(r.removedLlm7, true);
  assert.equal("llm7-io" in JSON.parse(fs.readFileSync(cfgFile, "utf8")).providers, false);
});

test("installed layout writes and reads the key file inside extension/", () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, "extension", "src", "common"), { recursive: true });
  fs.writeFileSync(path.join(dir, "extension", "manifest.json"), "{}");
  assert.equal(extensionDir(dir), path.join(dir, "extension"));
  const file = path.join(dir, "extension", "src", "common", "builtin-key.json");
  assert.equal(builtinKeyPath(dir), file);
  assert.equal(writeBuiltinRouterKey(dir, "fllm-installed-key", {}), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { apiKey: "fllm-installed-key" });
  assert.equal(findRouterKey(dir, { FREE_LLM_HOME: path.join(dir, "none") }), "fllm-installed-key");
  assert.equal(fs.existsSync(path.join(dir, "src", "common", "builtin-key.json")), false, "root src is not used in installed layout");
});

test("runStartup with no .env lets the router make the local key and syncs the extension file", async () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, "extension", "src", "common"), { recursive: true });
  fs.writeFileSync(path.join(dir, "extension", "manifest.json"), "{}");
  const home = path.join(dir, "ffhome");
  fs.mkdirSync(home, { recursive: true });
  const entry = path.join(dir, "tools", "free-llm-router", "bin", "free-llm.js");
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(entry, "// stub\n");
  const generated = "fllm-made-by-router-1234567890";
  let health = 0;
  let authHeader = "";
  const fetchImpl = async (url, opts) => {
    if (url.endsWith("/health")) { health++; return resp(health >= 2 ? 200 : 503, { ok: health >= 2 }); }
    if (url.includes("/v1/models")) { authHeader = opts?.headers?.authorization || ""; return resp(200, { data: [{ id: "auto" }, { id: "m" }] }); }
    throw new Error("unexpected " + url);
  };
  const r = await runStartup({
    rootDir: dir,
    env: { FREE_LLM_HOME: home, NGROK_AUTHTOKEN: "" },
    port: 4000,
    tunnel: false,
    quiet: true,
    fetchImpl,
    spawnImpl: () => {
      fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ api_key: generated, providers: {} }));
      return { pid: 9, unref() {}, on() {} };
    },
    pollMs: 1,
    sleepImpl: fakeSleep,
  });
  assert.equal(r.ok, true);
  assert.equal(r.ready, true);
  assert.equal(authHeader, "Bearer " + generated);
  const file = path.join(dir, "extension", "src", "common", "builtin-key.json");
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { apiKey: generated });
  assert.match(r.lines.join("\n"), /Extension key file updated/);
  assert.match(r.lines.join("\n"), /free guest mode/);
  assert.equal(r.lines.join("\n").includes(generated), false, "router key must not be logged");
});

test("router status lists AI Horde as a custom provider key when its env key is set", () => {
  const env = sanitizeRouterEnv({ FREE_LLM_KEY_AI_HORDE: "0000000000", FREE_LLM_KEY_BAZAARLINK: "sk-bl-key" });
  assert.equal(env.FREE_LLM_KEY_AI_HORDE, "0000000000", "AI Horde public key is passed to the router");
  assert.equal(env.FREE_LLM_KEY_BAZAARLINK, "sk-bl-key");
});

test("runStartup reports free guest mode when the router has no provider keys", async () => {
  const dir = tmp();
  const home = path.join(dir, "ffhome");
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ api_key: "fllm-test-key-12345678", providers: {} }));
  fs.mkdirSync(path.join(dir, "src", "common"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "common", "builtin-key.json"), JSON.stringify({ apiKey: "fllm-test-key-12345678" }));
  const entry = path.join(dir, "tools", "free-llm-router", "bin", "free-llm.js");
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(entry, "// stub\n");
  let calls = 0;
  const fetchImpl = async (url) => {
    if (url.endsWith("/health")) { calls++; return resp(calls >= 2 ? 200 : 503, { ok: calls >= 2 }); }
    if (url.includes("/v1/models")) return resp(200, { data: [{ id: "auto" }, { id: "model-a" }] });
    throw new Error("unexpected " + url);
  };
  const r = await runStartup({
    rootDir: dir,
    env: { FREE_LLM_HOME: home, FREE_LLM_ROUTER_API_KEY: "fllm-test-key-12345678" },
    port: 4000,
    tunnel: false,
    quiet: true,
    fetchImpl,
    spawnImpl: () => ({ pid: 9, unref() {}, on() {} }),
    pollMs: 1,
    sleepImpl: fakeSleep,
  });
  assert.equal(r.ok, true);
  assert.equal(r.ready, true);
  assert.match(r.lines.join("\n"), /free guest mode/);
});
