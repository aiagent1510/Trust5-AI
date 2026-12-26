import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLlamaRuntime, resolveLlamaAsset } from "../src/llama.mjs";
import { verifyRuntime, testChat, testJson, testToolCalling, testVision, testStreaming } from "../src/verify-runtime.mjs";
import { buildZip, fakeZipWithServer, writeFakeLlamaServer } from "./helpers/fixtures.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fakeRelease() {
  return {
    tag_name: "b9999",
    assets: [
      { name: "cudart-llama-bin-win-cuda-12.4-x64.zip", browser_download_url: "https://github.com/ggml-org/llama.cpp/releases/download/b9999/cudart.zip", size: 40, digest: "sha256:" + "f".repeat(64) },
      { name: "cudart-llama-bin-win-cuda-13.5-arm64.zip", browser_download_url: "https://github.com/ggml-org/llama.cpp/releases/download/b9999/cudart-arm.zip", size: 41, digest: "sha256:" + "1".repeat(64) },
      { name: "llama-b9999-bin-win-cuda-12.4-x64.zip", browser_download_url: "https://github.com/ggml-org/llama.cpp/releases/download/b9999/cuda.zip", size: 100, digest: "sha256:" + "a".repeat(64) },
      { name: "llama-b9999-bin-win-cpu-x64.zip", browser_download_url: "https://github.com/ggml-org/llama.cpp/releases/download/b9999/cpu.zip", size: 80, digest: "sha256:" + "b".repeat(64) },
      { name: "llama-b9999-bin-win-vulkan-x64.zip", browser_download_url: "https://github.com/ggml-org/llama.cpp/releases/download/b9999/vk.zip", size: 90, digest: "sha256:" + "c".repeat(64) },
      { name: "llama-b9999-bin-ubuntu-x64.zip", browser_download_url: "https://github.com/ggml-org/llama.cpp/releases/download/b9999/linux.zip", size: 70, digest: "sha256:" + "d".repeat(64) },
      { name: "llama-b9999-bin-macos-arm64.zip", browser_download_url: "https://github.com/ggml-org/llama.cpp/releases/download/b9999/mac.zip", size: 60, digest: "sha256:" + "e".repeat(64) },
    ],
  };
}

test("llama.cpp asset selection matches Windows CUDA/CPU/Vulkan, Linux and macOS", () => {
  const rel = fakeRelease();
  assert.equal(resolveLlamaAsset(rel, { platform: "win32", arch: "x64", cuda: true }).name, "llama-b9999-bin-win-cuda-12.4-x64.zip");
  assert.equal(resolveLlamaAsset(rel, { platform: "win32", arch: "x64", cuda: true }).backend, "cuda");
  // The CUDA runtime DLL zip (cudart) has no llama-server.exe and must never be the main package.
  const cudaAsset = resolveLlamaAsset(rel, { platform: "win32", arch: "x64", cuda: true });
  assert.match(cudaAsset.name, /^llama-/);
  assert.equal(cudaAsset.companions.length, 1);
  assert.equal(cudaAsset.companions[0].name, "cudart-llama-bin-win-cuda-12.4-x64.zip");
  assert.equal(resolveLlamaAsset(rel, { platform: "win32", arch: "x64", cuda: false }).companions.length, 0);
  assert.equal(resolveLlamaAsset(rel, { platform: "win32", arch: "x64", cuda: false }).name, "llama-b9999-bin-win-cpu-x64.zip");
  // A release that only lists cudart must not be selected.
  assert.equal(resolveLlamaAsset({ assets: [ { name: "cudart-llama-bin-win-cuda-12.4-x64.zip", browser_download_url: "https://github.com/x/y" } ] }, { platform: "win32", arch: "x64", cuda: true }), null);
  assert.equal(resolveLlamaAsset(rel, { platform: "win32", arch: "x64", cuda: false, amd: true }).name, "llama-b9999-bin-win-vulkan-x64.zip");
  assert.equal(resolveLlamaAsset(rel, { platform: "win32", arch: "x64", cuda: false, amd: false }).name, "llama-b9999-bin-win-cpu-x64.zip");
  assert.equal(resolveLlamaAsset(rel, { platform: "linux", arch: "x64" }).name, "llama-b9999-bin-ubuntu-x64.zip");
  assert.equal(resolveLlamaAsset(rel, { platform: "darwin", arch: "arm64" }).name, "llama-b9999-bin-macos-arm64.zip");
  assert.equal(resolveLlamaAsset({ assets: [] }, { platform: "win32" }), null);
  // A release without a checksum is rejected by the asset resolver consumer test below.
  assert.equal(resolveLlamaAsset({ assets: [{ name: "llama-bin-win-cpu-x64.zip", browser_download_url: "https://github.com/x/y" }] }, { platform: "win32" }).sha256, "");
});

test("runtime install verifies checksum, rejects tampering and extracts llama-server", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t5llama-"));
  const rt = createLlamaRuntime({ installDir: join(dir, "runtime"), modelsDir: join(dir, "models"), dataDir: join(dir, "data"), platform: "linux" });
  const zip = buildZip({ "llama-server": "#!/bin/sh\necho fake\n", "README.md": "runtime" });
  const asset = { version: "b9999", name: "llama-b9999-bin-linux.zip", url: "https://example.com/llama.zip", sha256: sha(zip), size: zip.length, backend: "cpu" };
  await assert.rejects(rt.installRuntime({ ...asset, sha256: "0".repeat(64) }, { zipBuffer: zip }), /checksum check failed/);
  const result = await rt.installRuntime(asset, { zipBuffer: zip });
  assert.equal(result.ok, true);
  assert.equal(result.version, "b9999");
  assert.ok(existsSync(result.binary));
  const again = await rt.installRuntime(asset, { zipBuffer: zip });
  assert.equal(again.alreadyInstalled, true);
  rmSync(dir, { recursive: true, force: true });
});

test("llama-server starts, reports health, restarts on config change, recovers from a crash and stops", { timeout: 60000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "t5llama-"));
  const fake = writeFakeLlamaServer(join(dir, "fake"));
  const zip = fakeZipWithServer(fake.scriptPath);
  const modelFile = join(dir, "tiny.gguf");
  writeFileSync(modelFile, "GGUF fixture");
  const rt = createLlamaRuntime({
    installDir: join(dir, "runtime"), modelsDir: join(dir, "models"), dataDir: join(dir, "data"), platform: "linux",
    resolveModel: () => ({ modelPath: modelFile, mmprojPath: "" }),
    port: 47981,
  });
  const asset = { version: "b9999", name: "llama-b9999-bin-linux.zip", url: "https://example.com/llama.zip", sha256: sha(zip), size: zip.length, backend: "cpu" };
  await rt.installRuntime(asset, { zipBuffer: zip });
  rt.configure({ modelId: "qwen3.5-4b-q4_k_m", contextSize: 4096, gpuLayers: 0 });
  assert.throws(() => rt.configure({ port: 70000 }), /between 1024 and 65535/);
  assert.throws(() => rt.configure({ port: 43127 }), /used by Trust5 Companion/);
  const started = await rt.start({ waitMs: 15000 });
  assert.equal(started.ok, true);
  const st = await rt.status();
  assert.equal(st.running, true);
  assert.equal(st.healthy, true);
  assert.equal(st.version, "b9999");
  assert.equal(st.baseUrl, "http://127.0.0.1:47981/v1");
  assert.equal(st.models.length, 1);

  // Changing the port restarts on the new port.
  rt.configure({ port: 47982 });
  await rt.stop();
  const restarted = await rt.start({ waitMs: 15000 });
  assert.equal(restarted.port, 47982);
  const st2 = await rt.status();
  assert.equal(st2.port, 47982);

  // Kill the process: the supervisor restarts it.
  const oldPid = rt.pid();
  process.kill(oldPid, "SIGKILL");
  let recovered = false;
  for (let i = 0; i < 40; i++) {
    await sleep(400);
    const s = await rt.status();
    if (s.running && s.pid !== oldPid) { recovered = true; break; }
  }
  assert.equal(recovered, true, "llama-server must restart after a crash");
  const logs = rt.logs(50);
  assert.ok(Array.isArray(logs));

  const stopped = await rt.stop();
  assert.equal(stopped.ok, true);
  await sleep(300);
  assert.equal(rt.pid(), 0);
  rmSync(dir, { recursive: true, force: true });
});

async function startFakeServer(dir, options = {}) {
  const fake = writeFakeLlamaServer(join(dir, "fake"), options);
  const port = 47990 + Math.floor(Math.random() * 8);
  const child = spawn(process.execPath, [fake.scriptPath, "--port", String(port), "--alias", "trust5-local"], { stdio: "ignore" });
  const baseUrl = `http://127.0.0.1:${port}/v1`;
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/health`);
      if (r.ok) break;
    } catch { /* waiting */ }
    await sleep(100);
  }
  return { child, baseUrl, port };
}

test("runtime verification passes chat, streaming, JSON, tool calling and vision", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t5verify-"));
  const { child, baseUrl } = await startFakeServer(dir);
  try {
    const plain = await verifyRuntime({ baseUrl, model: "trust5-local" });
    assert.equal(plain.ok, true);
    assert.deepEqual(plain.tests.map((t) => t.id), ["chat", "streaming", "json", "tools"]);
    const withVision = await verifyRuntime({ baseUrl, model: "trust5-local", vision: true });
    assert.equal(withVision.ok, true);
    assert.deepEqual(withVision.tests.map((t) => t.id), ["chat", "streaming", "json", "tools", "vision"]);
    assert.equal((await testChat({ baseUrl, model: "trust5-local" })).sample, "READY");
    assert.equal((await testStreaming({ baseUrl, model: "trust5-local" })).chunks, 4);
    assert.equal((await testJson({ baseUrl, model: "trust5-local" })).parsed.status, "ok");
    assert.equal((await testToolCalling({ baseUrl, model: "trust5-local" })).args.city, "Paris");
    assert.equal((await testVision({ baseUrl, model: "trust5-local" })).sample, "red");
  } finally { child.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }); }
});

test("runtime verification reports failures and is never ready when a required test fails", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t5verify-"));
  const { child, baseUrl } = await startFakeServer(dir, { failChat: true, oneChunk: true });
  try {
    const result = await verifyRuntime({ baseUrl, model: "trust5-local" });
    assert.equal(result.ok, false);
    assert.equal(result.ready, false);
    const byId = Object.fromEntries(result.tests.map((t) => [t.id, t]));
    assert.equal(byId.chat.ok, false);
    assert.equal(byId.streaming.ok, false, "a single chunk is not a valid stream");
    // JSON and tool tests still exercise the server independently.
    assert.equal(byId.json.ok, true);
    assert.equal(byId.tools.ok, true);
    // A dead port fails cleanly without throwing.
    const dead = await verifyRuntime({ baseUrl: "http://127.0.0.1:1/v1", model: "x" });
    assert.equal(dead.ok, false);
    assert.ok(dead.tests.every((t) => !t.ok));
  } finally { child.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }); }
});


test("CUDA runtime install also extracts the matching cudart DLL package", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t5cuda-"));
  const main = buildZip({ "llama-server.exe": "fake server", "llama-common.dll": "x" });
  const cudart = buildZip({ "cudart64_12.dll": "cuda dll" });
  const asset = {
    version: "b9999", name: "llama-b9999-bin-win-cuda-12.4-x64.zip", url: "https://example.com/llama-cuda.zip",
    sha256: sha(main), size: main.length, backend: "cuda",
    companions: [{ name: "cudart-llama-bin-win-cuda-12.4-x64.zip", url: "https://example.com/cudart.zip", sha256: sha(cudart), size: cudart.length }],
  };
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(String(url));
    const body = String(url).includes("cudart") ? cudart : main;
    return new Response(body, { status: 200, headers: { "content-length": String(body.length) } });
  };
  const rt = createLlamaRuntime({ installDir: join(dir, "runtime"), modelsDir: join(dir, "models"), dataDir: join(dir, "data"), platform: "win32", fetchImpl });
  const result = await rt.installRuntime(asset);
  assert.equal(result.ok, true);
  assert.equal(result.backend, "cuda");
  const current = join(dir, "runtime", "current");
  assert.equal(existsSync(join(current, "llama-server.exe")), true);
  assert.equal(existsSync(join(current, "cudart64_12.dll")), true);
  assert.deepEqual(seen.map((u) => u.split("/").pop()).sort(), ["cudart.zip", "llama-cuda.zip"]);
  rmSync(dir, { recursive: true, force: true });
});

test("runtime adopts a bundled llama-server next to the desktop data folder without downloading", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t5adopt-"));
  const dataDir = join(dir, "desktop");
  mkdirSync(join(dir, "runtime", "llama"), { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dir, "runtime", "llama", "llama-server"), "#!/bin/sh\nexit 0\n");
  let fetchCalls = 0;
  const rt = createLlamaRuntime({
    installDir: join(dataDir, "runtime"), modelsDir: join(dataDir, "models"), dataDir, platform: "linux", port: 47997,
    fetchImpl: async (url) => { if (!String(url).includes("127.0.0.1")) fetchCalls++; throw new Error("no network expected"); },
  });
  const st = await rt.status();
  assert.equal(st.installed, true, "bundled binary is found beside the desktop data folder");
  assert.equal(st.version, "bundled");
  assert.equal(fetchCalls, 0, "no download request is made for the bundled runtime");
  rmSync(dir, { recursive: true, force: true });
});
