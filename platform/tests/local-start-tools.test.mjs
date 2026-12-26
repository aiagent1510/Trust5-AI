// One-click local AI apps, hardware-fit model search and Connect tools routes.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry } from "../src/registry.mjs";
import { startPlatformServer } from "../src/server.mjs";
import {
  findLocalAppBinary,
  pickBestInstalledModel,
  recommendedOllamaTag,
  startLocalApp,
} from "../src/local-integrations.mjs";
import { searchHuggingFaceModels } from "../src/huggingface.mjs";

const GB = 1024 ** 3;
const SHA = "a".repeat(64);
const ok = (json) => ({ ok: true, status: 200, json: async () => json });
const bad = (status = 503) => ({ ok: false, status, json: async () => ({}) });

test("pickBestInstalledModel uses the largest installed model that fits this PC", () => {
  const models = [{ id: "qwen2.5-coder:14b" }, { id: "qwen2.5-coder:7b" }, { id: "llama3.2:3b" }];
  const small = { ramBytes: 8 * GB, gpu: { vramBytes: 0 } };
  assert.equal(pickBestInstalledModel(models, small).modelId, "qwen2.5-coder:7b");
  const big = { ramBytes: 32 * GB, gpu: { vramBytes: 0 } };
  assert.equal(pickBestInstalledModel(models, big).modelId, "qwen2.5-coder:14b");
  const tiny = { ramBytes: 4 * GB, gpu: { vramBytes: 0 } };
  assert.equal(pickBestInstalledModel(models, tiny).modelId, "llama3.2:3b");
  assert.equal(pickBestInstalledModel([], big), null);
  assert.equal(recommendedOllamaTag(big), "qwen2.5-coder:14b");
  assert.equal(recommendedOllamaTag(small), "qwen2.5-coder:7b");
  assert.equal(recommendedOllamaTag(tiny), "qwen2.5-coder:3b");
  assert.equal(recommendedOllamaTag({ ramBytes: 2 * GB }), "qwen2.5-coder:1.5b");
});

test("findLocalAppBinary finds Windows Ollama and LM Studio CLI, then PATH", () => {
  const env = { LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local", ProgramFiles: "C:\\Program Files", PATH: "C:\\Windows" };
  const home = "C:\\Users\\me";
  const ollamaPath = "C:\\Users\\me\\AppData\\Local\\Programs\\Ollama\\ollama.exe";
  const ollama = findLocalAppBinary("ollama", {
    platform: "win32", env, home,
    existsSyncImpl: (p) => p === ollamaPath,
    spawnSyncImpl: () => ({ status: 1, stdout: "" }),
  });
  assert.deepEqual(ollama, { path: ollamaPath, kind: "cli" });

  const lmsPath = "C:\\Users\\me\\.lmstudio\\bin\\lms.exe";
  const lms = findLocalAppBinary("lm-studio", {
    platform: "win32", env, home,
    existsSyncImpl: (p) => p === lmsPath,
    spawnSyncImpl: () => ({ status: 1, stdout: "" }),
  });
  assert.deepEqual(lms, { path: lmsPath, kind: "cli" });

  const viaPath = findLocalAppBinary("ollama", {
    platform: "linux", env: { PATH: "/usr/bin" }, home: "/home/me",
    existsSyncImpl: () => false,
    spawnSyncImpl: (cmd, [name]) => ({ status: name === "ollama" ? 0 : 1, stdout: "/usr/local/bin/ollama\n" }),
  });
  assert.deepEqual(viaPath, { path: "/usr/local/bin/ollama", kind: "cli" });
  assert.equal(findLocalAppBinary("ollama", { platform: "linux", env: {}, home: "/home/me", existsSyncImpl: () => false, spawnSyncImpl: () => ({ status: 1, stdout: "" }) }), null);
});

test("startLocalApp uses a running app without spawning, picks a fitting model and exposes no secrets", async () => {
  let spawned = 0;
  const r = await startLocalApp("ollama", {
    hardware: { ramBytes: 8 * GB, gpu: { vramBytes: 0 } },
    fetchImpl: async () => ok({ data: [{ id: "qwen2.5-coder:14b" }, { id: "qwen2.5-coder:7b" }] }),
    spawnImpl: () => { spawned++; return { pid: 1, unref() {}, on() {} }; },
    spawnSyncImpl: () => ({ status: 1, stdout: "" }),
    existsSyncImpl: () => false,
  });
  assert.equal(r.ok, true);
  assert.equal(r.running, true);
  assert.equal(r.started, false);
  assert.equal(r.chosenModel, "qwen2.5-coder:7b");
  assert.equal(r.baseUrl, "http://127.0.0.1:11434/v1");
  assert.equal(spawned, 0);
});

test("startLocalApp returns a clear install hint when Ollama is missing", async () => {
  let spawned = 0;
  const r = await startLocalApp("ollama", {
    fetchImpl: async () => bad(),
    spawnImpl: () => { spawned++; return { pid: 1, unref() {}, on() {} }; },
    spawnSyncImpl: () => ({ status: 1, stdout: "" }),
    existsSyncImpl: () => false,
    platform: "linux", home: "/home/me", env: {},
  });
  assert.equal(r.ok, false);
  assert.match(r.error, /not found/);
  assert.equal(r.installUrl, "https://ollama.com/download");
  assert.equal(spawned, 0);
});

test("startLocalApp starts Ollama with no Trust5 secrets and pulls a fitting model when none is installed", async () => {
  const ollamaPath = "C:\\Users\\me\\AppData\\Local\\Programs\\Ollama\\ollama.exe";
  const calls = [];
  let probe = 0;
  const r = await startLocalApp("ollama", {
    hardware: { ramBytes: 16 * GB, gpu: { vramBytes: 0 } },
    platform: "win32",
    home: "C:\\Users\\me",
    env: {
      LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local",
      PATH: "C:\\Windows",
      FREE_LLM_KEY_BAZAARLINK: "sk-private-test-123",
      NGROK_AUTHTOKEN: "ngrok-private-test-123",
    },
    existsSyncImpl: (p) => p === ollamaPath,
    spawnSyncImpl: () => ({ status: 1, stdout: "" }),
    fetchImpl: async () => {
      probe++;
      if (probe === 1) return bad();
      return ok({ data: [] }); // running, but no models installed yet
    },
    spawnImpl: (cmd, args, opts) => { calls.push({ cmd, args, opts }); return { pid: 4000 + calls.length, unref() {}, on() {} }; },
    sleepImpl: async () => {},
    pollMs: 50,
    waitMs: 200,
  });
  assert.equal(r.ok, true);
  assert.equal(r.running, true);
  assert.equal(r.started, true);
  assert.equal(calls.length, 2, "starts the server, then pulls a model");
  assert.equal(calls[0].cmd, ollamaPath);
  assert.deepEqual(calls[0].args, ["serve"]);
  assert.equal(calls[0].opts.detached, true);
  assert.equal(calls[0].opts.env.FREE_LLM_KEY_BAZAARLINK, undefined, "no provider key passed to Ollama");
  assert.equal(calls[0].opts.env.NGROK_AUTHTOKEN, undefined, "no ngrok token passed to Ollama");
  assert.equal(calls[0].opts.env.PATH, "C:\\Windows");
  assert.deepEqual(calls[1].args, ["pull", "qwen2.5-coder:7b"]);
  assert.equal(r.pulling.model, "qwen2.5-coder:7b");
  assert.equal(r.chosenModel, null);
});

test("startLocalApp starts LM Studio through the lms CLI and uses a model that is already installed", async () => {
  const lmsPath = "C:\\Users\\me\\.lmstudio\\bin\\lms.exe";
  let probe = 0;
  const calls = [];
  const r = await startLocalApp("lm-studio", {
    hardware: { ramBytes: 16 * GB, gpu: { vramBytes: 0 } },
    platform: "win32",
    home: "C:\\Users\\me",
    env: { LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local", PATH: "C:\\Windows" },
    existsSyncImpl: (p) => p === lmsPath,
    spawnSyncImpl: () => ({ status: 1, stdout: "" }),
    fetchImpl: async () => {
      probe++;
      if (probe === 1) return bad();
      return ok({ data: [{ id: "qwen2.5-coder-7b-instruct" }] });
    },
    spawnImpl: (cmd, args, opts) => { calls.push({ cmd, args, opts }); return { pid: 5555, unref() {}, on() {} }; },
    sleepImpl: async () => {},
    pollMs: 50,
    waitMs: 200,
  });
  assert.equal(r.ok, true);
  assert.equal(r.started, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, lmsPath);
  assert.deepEqual(calls[0].args, ["server", "start"]);
  assert.equal(r.chosenModel, "qwen2.5-coder-7b-instruct");
  assert.equal(r.baseUrl, "http://127.0.0.1:1234/v1");
});

test("searchHuggingFaceModels returns only verified GGUF files that fit and never leaks the token", async () => {
  const TOKEN = "hf_fakeSearchTokenOnlyForTests1234567890";
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url: String(url), headers: opts.headers || {} });
    if (String(url).includes("/api/models?search=")) {
      return ok([{ id: "owner/model", downloads: 120, likes: 7 }]);
    }
    if (String(url).includes("/api/models/owner/model")) {
      return ok({
        id: "owner/model", cardData: { license: "apache-2.0" },
        siblings: [
          { rfilename: "model-Q4_K_M.gguf", lfs: { sha256: SHA, size: 3_000_000_000 } },
          { rfilename: "model-Q8_0.gguf", lfs: { sha256: "b".repeat(64), size: 9_000_000_000 } },
        ],
      });
    }
    return bad(404);
  };
  const pc = { ramBytes: 16 * GB, gpu: { vramBytes: 0, vendor: "none" }, diskFreeBytes: 100 * GB, cuda: false, amd: false };
  const res = await searchHuggingFaceModels({ query: "qwen coder", hardware: pc, token: TOKEN, fetchImpl });
  assert.equal(res.results.length, 1);
  const model = res.results[0];
  assert.equal(model.repo, "owner/model");
  assert.equal(model.quantization, "Q4_K_M");
  assert.equal(model.sizeBytes, 3_000_000_000);
  assert.equal(model.downloads, 120);
  assert.equal(model.likes, 7);
  assert.equal(model.license, "apache-2.0");
  assert.equal(model.fit.fits, true);
  assert.ok(["great", "ok", "tight"].includes(model.fit.grade));
  assert.ok(model.fit.score > 0);
  assert.match(model.fit.reason, /(RAM|VRAM)/);
  assert.equal(JSON.stringify(res).includes(TOKEN), false);
  assert.equal(calls[0].url.includes(TOKEN), false);
  assert.equal(calls[0].headers.authorization, `Bearer ${TOKEN}`);
  assert.match(calls[0].url, /filter=gguf/);

  const weak = { ramBytes: 2 * GB, gpu: { vramBytes: 0 }, diskFreeBytes: 20 * GB };
  const none = await searchHuggingFaceModels({ query: "qwen coder", hardware: weak, fetchImpl });
  assert.equal(none.results.length, 0);
  await assert.rejects(() => searchHuggingFaceModels({ query: "x", token: "bad token", fetchImpl }), /not valid/);
});

test("desktop server routes: Connect tools, local app start and model search", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t5-local-start-"));
  const registry = createRegistry({ filePath: join(dir, "data", "registry.json") });
  const token = "c".repeat(48);
  const hw = { platform: "linux", osName: "Linux", osVersion: "1", hostname: "t", architecture: "x64", cpu: { model: "Test CPU", cores: 4, logical: 8 }, ramBytes: 8 * GB, gpus: [], gpu: { name: "", vramBytes: 0, vendor: "none" }, cuda: false, amd: false, cpuOnly: true, diskFreeBytes: 100 * GB, diskTotalBytes: 200 * GB };
  const toolCalls = [];
  const fetchImpl = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes("127.0.0.1:11434/v1/models")) return ok({ data: [{ id: "qwen2.5-coder:14b" }, { id: "qwen2.5-coder:7b" }] });
    if (u.includes("/api/models?search=")) return ok([{ id: "owner/model", downloads: 9, likes: 1 }]);
    if (u.includes("/api/models/owner/model")) {
      return ok({ id: "owner/model", cardData: { license: "mit" }, siblings: [{ rfilename: "model-Q4_K_M.gguf", lfs: { sha256: SHA, size: 2_000_000_000 } }] });
    }
    return bad(404);
  };
  const app = await startPlatformServer({
    dataDir: join(dir, "data"), port: 0, token, rootDir: join(dir, "root"),
    hardware: () => hw, registry, fetchImpl,
    toolsApi: {
      list: (args) => ({ router: { configured: true, bundled: true, port: 4000, baseUrl: "http://127.0.0.1:4000/v1", dashboardUrl: "http://127.0.0.1:4000", note: "Ready" }, tools: [{ id: "claude", name: "Claude Code", installed: true, configured: false, canSetup: true }], note: "test", rootSeen: args.rootDir }),
      setup: (id, args) => { toolCalls.push({ id, args }); return { ok: true, id, name: "Claude Code", configured: !args.remove, note: args.remove ? "Removed." : "Connected.", file: "/home/me/.claude/settings.json" }; },
    },
  });
  try {
    const headers = { "x-trust5-token": token, "content-type": "application/json" };
    const list = await (await fetch(`${app.url}/api/tools`, { headers })).json();
    assert.equal(list.ok, true);
    assert.equal(list.router.baseUrl, "http://127.0.0.1:4000/v1");
    const setup = await (await fetch(`${app.url}/api/tools/setup`, { method: "POST", headers, body: JSON.stringify({ id: "claude" }) })).json();
    assert.equal(setup.ok, true);
    assert.equal(toolCalls[0].id, "claude");
    assert.equal(toolCalls[0].args.remove, false);
    const undo = await (await fetch(`${app.url}/api/tools/setup`, { method: "POST", headers, body: JSON.stringify({ id: "claude", remove: true }) })).json();
    assert.equal(undo.configured, false);
    assert.equal(toolCalls[1].args.remove, true);
    const missing = await fetch(`${app.url}/api/tools/setup`, { method: "POST", headers, body: JSON.stringify({}) });
    assert.equal(missing.status, 400);

    const started = await (await fetch(`${app.url}/api/integrations/local/start`, { method: "POST", headers, body: JSON.stringify({ app: "ollama" }) })).json();
    assert.equal(started.ok, true);
    assert.equal(started.running, true);
    assert.equal(started.chosenModel, "qwen2.5-coder:7b");
    assert.equal(registry.selected().providerId, "ollama");
    assert.equal(registry.selected().modelId, "qwen2.5-coder:7b");
    assert.equal(JSON.stringify(started).includes("apiKey"), false);
    const badApp = await fetch(`${app.url}/api/integrations/local/start`, { method: "POST", headers, body: JSON.stringify({ app: "unknown" }) });
    assert.equal(badApp.status, 400);

    const search = await (await fetch(`${app.url}/api/models/search`, { method: "POST", headers, body: JSON.stringify({ query: "qwen" }) })).json();
    assert.equal(search.ok, true);
    assert.equal(search.results.length, 1);
    assert.equal(search.results[0].repo, "owner/model");
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
