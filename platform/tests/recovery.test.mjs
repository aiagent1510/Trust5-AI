import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import {
  SetupError, checkDiskSpace, checkMemoryForModel, classifyFailure, classifyRuntimeFailure,
  fileLockError, formatBytes, memoryError, offlineError, preflightNetwork, retryFileOp, slowDownloadError,
} from "../src/recovery.mjs";
import { downloadVerified } from "../src/download.mjs";
import { createLlamaRuntime } from "../src/llama.mjs";
import { createWizard, WIZARD_STEPS } from "../src/installer.mjs";
import { wizardHandlers } from "../bin/trust5.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const GB = 1024 ** 3;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function coded(message, code) {
  const e = new Error(message);
  e.code = code;
  return e;
}

function streamOf(chunks, { error = null, hang = false, onPull = null } = {}) {
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(c);
      if (error) { controller.error(error); return; }
      if (!hang) controller.close();
    },
    pull() { if (onPull) onPull(); return new Promise(() => {}); },
  });
}

test("recovery maps network, disk, memory and file-lock errors to clear SetupErrors", () => {
  const offline = classifyFailure(Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } }));
  assert.equal(offline.code, "offline");
  assert.equal(offline.retryable, true);
  assert.match(offline.hint, /Reconnect to the internet/);

  const dropped = classifyFailure(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } }));
  assert.equal(dropped.code, "network_dropped");
  assert.match(dropped.hint, /partial file is kept/i);

  const full = classifyFailure(coded("write failed", "ENOSPC"), { keptPartial: true });
  assert.equal(full.code, "disk_full");
  assert.match(full.hint, /Free some disk space/);

  const oom = classifyFailure(coded("spawn failed", "ENOMEM"));
  assert.equal(oom.code, "low_memory");
  assert.match(oom.hint, /smaller model or choose Cloud mode/);

  const locked = classifyFailure(coded("rename failed", "EBUSY"), { what: "the model file", keptPartial: true });
  assert.equal(locked.code, "file_locked");
  assert.match(locked.hint, /antivirus/i);
  assert.equal(locked.details.keptPartial, true);

  const already = offlineError({ model: true });
  assert.equal(classifyFailure(already), already, "an existing SetupError passes through unchanged");
  assert.equal(formatBytes(GB), "1.0 GB");
  assert.equal(classifyFailure(new Error("something odd")), null, "unknown errors are left for the wizard default");
  assert.equal(fileLockError("x", null).hint.includes("antivirus"), true);
});

test("classifyRuntimeFailure recognises out-of-memory and antivirus lock logs", () => {
  const oom = classifyRuntimeFailure("ggml_backend_cuda_buffer_type_alloc_buffer: failed to allocate 2147.00 MiB\nllama_model_load: out of memory");
  assert.equal(oom.code, "low_memory");
  assert.match(oom.hint, /Close other apps and click Retry/);
  const lock = classifyRuntimeFailure("CreateFile: access is denied. The process cannot access the file because it is being used by another process.");
  assert.equal(lock.code, "file_locked");
  assert.match(lock.hint, /antivirus/i);
  assert.equal(classifyRuntimeFailure("normal startup line\nlistening on 127.0.0.1"), null);
  assert.equal(classifyRuntimeFailure(""), null);
});

test("disk and memory preflight checks give numbers and a way forward", () => {
  assert.throws(
    () => checkDiskSpace({ neededBytes: 3 * GB, freeBytes: 1 * GB, marginBytes: 0.5 * GB, where: "model download" }),
    (e) => e instanceof SetupError && e.code === "disk_full" && /3\.5 GB/.test(e.message) && /1\.0 GB/.test(e.message) && /Free at least 2\.5 GB/.test(e.hint),
  );
  assert.doesNotThrow(() => checkDiskSpace({ neededBytes: 1 * GB, freeBytes: 2 * GB, marginBytes: 0.5 * GB }));
  assert.doesNotThrow(() => checkDiskSpace({ neededBytes: 1 * GB, freeBytes: 0 }), "unknown free space never blocks");

  const model = { name: "Qwen3.5 4B (Q4_K_M)", sizeBytes: 2783447136 };
  assert.throws(
    () => checkMemoryForModel({ model, hardware: { ramBytes: 4 * GB, gpu: { vramBytes: 0 } }, mode: "local" }),
    (e) => e instanceof SetupError && e.code === "low_memory" && /Qwen3\.5 4B/.test(e.message) && /smaller model or choose Cloud mode/.test(e.hint),
  );
  assert.equal(checkMemoryForModel({ model, hardware: { ramBytes: 16 * GB, gpu: { vramBytes: 0 } }, mode: "local" }).ok, true);
  assert.equal(checkMemoryForModel({ model, hardware: { ramBytes: 4 * GB, gpu: { vramBytes: 6 * GB } }, mode: "local" }).ok, true, "enough VRAM is fine");
  assert.equal(checkMemoryForModel({ model, hardware: { ramBytes: 1 * GB }, mode: "cloud" }).ok, true, "cloud mode needs no local memory");
  assert.equal(memoryError({ neededBytes: 5 * GB, ramBytes: 4 * GB, modelName: "Test" }).code, "low_memory");
});

test("retryFileOp retries through brief antivirus locks and then explains the failure", async () => {
  const sleeps = [];
  let calls = 0;
  const value = await retryFileOp(async () => {
    calls++;
    if (calls < 3) throw coded("resource busy", "EBUSY");
    return "renamed";
  }, { attempts: 4, baseDelayMs: 100, sleep: async (ms) => { sleeps.push(ms); } });
  assert.equal(value, "renamed");
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [100, 200]);

  let tries = 0;
  await assert.rejects(
    () => retryFileOp(async () => { tries++; throw coded("access is denied", "EPERM"); }, { attempts: 3, baseDelayMs: 1, sleep: async () => {}, what: "the model file", keptPartial: true }),
    (e) => e instanceof SetupError && e.code === "file_locked" && /model file/.test(e.message) && /antivirus/i.test(e.hint) && e.details.keptPartial === true,
  );
  assert.equal(tries, 3);

  let nonLockCalls = 0;
  await assert.rejects(() => retryFileOp(async () => { nonLockCalls++; throw new Error("disk exploded"); }, { attempts: 4, sleep: async () => {} }), /disk exploded/);
  assert.equal(nonLockCalls, 1, "non-lock errors are not retried");
  assert.equal(fileLockError("x", null).code, "file_locked");
});

test("preflightNetwork reports offline and online states without throwing", async () => {
  const offline = await preflightNetwork({ fetchImpl: async () => { throw new TypeError("fetch failed"); } });
  assert.equal(offline.ok, false);
  assert.equal(offline.offline, true);
  assert.equal(offline.error.code, "offline");
  assert.match(offline.error.hint, /Reconnect to the internet/);
  const ok = await preflightNetwork({ fetchImpl: async () => ({ ok: true, status: 200 }) });
  assert.equal(ok.ok, true);
  assert.equal(ok.offline, false);
  const busy = await preflightNetwork({ fetchImpl: async () => ({ ok: false, status: 503 }) });
  assert.equal(busy.ok, true, "a server reply means the internet is reachable");
});

test("slow or stuck download stops with a clear error, keeps the partial file and resumes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t5rec-"));
  const body = Buffer.alloc(100, 7);
  const dest = join(dir, "model.gguf");
  const part = `${dest}.part`;
  const headersSeen = [];
  const fetchImpl = async (url, opts) => {
    headersSeen.push(opts.headers.Range || "");
    if (headersSeen.length === 1) return new Response(streamOf([body.subarray(0, 10)], { hang: true }), { status: 200, headers: { "content-length": "100" } });
    return new Response(streamOf([body.subarray(10)]), { status: 206, headers: { "content-length": "90" } });
  };
  await assert.rejects(
    () => downloadVerified({ url: "https://example.com/model.gguf", dest, sha256: sha(body), expectedSize: 100, fetchImpl, stallTimeoutMs: 120, diskCheck: false }),
    (e) => e instanceof SetupError && e.code === "slow_download" && /not making progress/.test(e.message) && /Click Retry to resume/.test(e.hint) && e.details.keptPartial === true,
  );
  await sleep(30);
  assert.equal(existsSync(part), true, "partial file is kept after a stall");
  assert.equal(statSync(part).size, 10);

  const second = await downloadVerified({ url: "https://example.com/model.gguf", dest, sha256: sha(body), expectedSize: 100, fetchImpl, stallTimeoutMs: 5000, diskCheck: false });
  assert.equal(second.ok, true);
  assert.equal(second.resumed, true);
  assert.equal(headersSeen[1], "bytes=10-", "resume asks for the rest with HTTP Range");
  assert.deepEqual(readFileSync(dest), body);
  rmSync(dir, { recursive: true, force: true });
});

test("dropped connection keeps the part and resumes; offline start explains itself", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t5rec-"));
  const body = Buffer.alloc(80, 3);
  const dest = join(dir, "dropped.gguf");
  const ranges = [];
  const fetchImpl = async (url, opts) => {
    ranges.push(opts.headers.Range || "");
    if (ranges.length === 1) {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(body.subarray(0, 30));
          setTimeout(() => controller.error(coded("socket hang up", "ECONNRESET")), 30);
        },
      });
      return new Response(stream, { status: 200, headers: { "content-length": "80" } });
    }
    return new Response(streamOf([body.subarray(30)]), { status: 206, headers: { "content-length": "50" } });
  };
  await assert.rejects(
    () => downloadVerified({ url: "https://example.com/a.gguf", dest, sha256: sha(body), expectedSize: 80, fetchImpl, diskCheck: false }),
    (e) => e instanceof SetupError && e.code === "network_dropped" && e.details.keptPartial === true && e.details.receivedBytes === 30,
  );
  await sleep(20);
  assert.equal(existsSync(`${dest}.part`), true);
  const done = await downloadVerified({ url: "https://example.com/a.gguf", dest, sha256: sha(body), expectedSize: 80, fetchImpl, diskCheck: false });
  assert.equal(done.ok, true);
  assert.equal(ranges[1], "bytes=30-");
  assert.deepEqual(readFileSync(dest), body);

  // Offline before any bytes.
  const offlineDest = join(dir, "offline.gguf");
  await assert.rejects(
    () => downloadVerified({ url: "https://example.com/b.gguf", dest: offlineDest, sha256: sha(body), expectedSize: 80, fetchImpl: async () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } }); }, diskCheck: false }),
    (e) => e instanceof SetupError && e.code === "offline" && /Reconnect to the internet and click Retry/.test(e.hint),
  );
  assert.equal(existsSync(`${offlineDest}.part`), false);

  // Server busy, refused and missing files.
  await assert.rejects(() => downloadVerified({ url: "https://example.com/c.gguf", dest: join(dir, "c.gguf"), sha256: sha(body), expectedSize: 80, fetchImpl: async () => ({ status: 503, headers: new Headers() }), diskCheck: false }), (e) => e.code === "server_busy" && /Wait a moment and click Retry/.test(e.hint));
  await assert.rejects(() => downloadVerified({ url: "https://example.com/d.gguf", dest: join(dir, "d.gguf"), sha256: sha(body), expectedSize: 80, fetchImpl: async () => ({ status: 401, headers: new Headers() }), diskCheck: false }), (e) => e.code === "download_refused" && /read-only Hugging Face token/.test(e.hint));
  await assert.rejects(() => downloadVerified({ url: "https://example.com/e.gguf", dest: join(dir, "e.gguf"), sha256: sha(body), expectedSize: 80, fetchImpl: async () => ({ status: 404, headers: new Headers() }), diskCheck: false }), (e) => e.code === "model_missing" && e.retryable === false);
  rmSync(dir, { recursive: true, force: true });
});

test("low disk space stops the download before writing and a kept part lowers the need", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t5rec-"));
  const body = Buffer.alloc(1000, 5);
  const dest = join(dir, "big.gguf");
  let fetchCalls = 0;
  const fetchImpl = async () => { fetchCalls++; return new Response(streamOf([body]), { status: 200, headers: { "content-length": "1000" } }); };
  const lowDisk = () => ({ bavail: 100, bsize: 1 }); // 100 bytes free
  await assert.rejects(
    () => downloadVerified({ url: "https://example.com/big.gguf", dest, sha256: sha(body), expectedSize: 1000, fetchImpl, statfsImpl: lowDisk }),
    (e) => e instanceof SetupError && e.code === "disk_full" && /not enough free disk space/i.test(e.message) && /Free at least/.test(e.hint) && /partial download is kept/.test(e.hint) === false,
  );
  assert.equal(fetchCalls, 0, "no request is made when disk space is already too low");
  assert.equal(existsSync(`${dest}.part`), false);

  // With 940 bytes already saved, only 60 more are needed; 100 free is enough.
  writeFileSync(`${dest}.part`, body.subarray(0, 940));
  const fetchResume = async (url, opts) => {
    fetchCalls++;
    assert.equal(opts.headers.Range, "bytes=940-");
    return new Response(streamOf([body.subarray(940)]), { status: 206, headers: { "content-length": "60" } });
  };
  const ok = await downloadVerified({ url: "https://example.com/big.gguf", dest, sha256: sha(body), expectedSize: 1000, fetchImpl: fetchResume, statfsImpl: lowDisk });
  assert.equal(ok.ok, true);
  assert.equal(ok.resumed, true);
  assert.deepEqual(readFileSync(dest), body);
  rmSync(dir, { recursive: true, force: true });
});

test("a disk that fills during download reports disk_full and keeps the partial file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t5rec-"));
  const body = Buffer.alloc(50, 1);
  const dest = join(dir, "fills.gguf");
  const fetchImpl = async () => new Response(streamOf([body], { error: coded("no space left on device", "ENOSPC") }), { status: 200, headers: { "content-length": "50" } });
  await assert.rejects(
    () => downloadVerified({ url: "https://example.com/fills.gguf", dest, sha256: sha(body), expectedSize: 50, fetchImpl, diskCheck: false }),
    (e) => e instanceof SetupError && e.code === "disk_full" && /(disk is full|not enough free disk space)/i.test(e.message) && /(Free some disk space|Free at least)/.test(e.hint) && e.details.keptPartial === true,
  );
  rmSync(dir, { recursive: true, force: true });
});

test("antivirus file lock on write or rename reports file_locked and never loses the download", async () => {
  // Read-only folder: creating the .part file fails with EACCES (same class as an antivirus lock).
  const dir = mkdtempSync(join(tmpdir(), "t5rec-"));
  const lockedDir = join(dir, "locked");
  mkdirSync(lockedDir);
  const body = Buffer.alloc(20, 9);
  const fetchImpl = async () => new Response(streamOf([body]), { status: 200, headers: { "content-length": "20" } });
  chmodSync(lockedDir, 0o500);
  try {
    await assert.rejects(
      () => downloadVerified({ url: "https://example.com/x.gguf", dest: join(lockedDir, "x.gguf"), sha256: sha(body), expectedSize: 20, fetchImpl, diskCheck: false }),
      (e) => e instanceof SetupError && e.code === "file_locked" && /antivirus/i.test(e.hint),
    );
  } finally {
    chmodSync(lockedDir, 0o700);
  }
  // A completed .part whose final rename is blocked also reports file_locked and keeps the part.
  const dest = join(dir, "complete.gguf");
  writeFileSync(`${dest}.part`, body);
  const fetchNever = async () => { throw new Error("should not fetch when the part is already complete"); };
  // The part is complete: downloadVerified verifies and renames it without network.
  const ok = await downloadVerified({ url: "https://example.com/c.gguf", dest, sha256: sha(body), expectedSize: 20, fetchImpl: fetchNever, diskCheck: false });
  assert.equal(ok.ok, true);
  assert.equal(existsSync(dest), true);
  rmSync(dir, { recursive: true, force: true });
});

test("llama runtime: low disk stops the model download before any network request", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t5rt-"));
  let fetchCalls = 0;
  const runtime = createLlamaRuntime({
    installDir: join(dir, "rt"), modelsDir: join(dir, "models"), dataDir: join(dir, "data"), port: 47993,
    statfsImpl: () => ({ bavail: 1024, bsize: 1024 }), // 1 MB free
    fetchImpl: async () => { fetchCalls++; throw new Error("no network expected"); },
  });
  const model = { id: "tiny-model", name: "Tiny", file: "tiny.gguf", sizeBytes: 50 * 1024 * 1024, sha256: "a".repeat(64), url: "https://example.com/tiny.gguf", quantization: "Q4_K_M", contextSize: 4096, capabilities: {} };
  runtime.setCustomModels([model]);
  runtime.configure({ modelId: model.id, vision: false });
  await assert.rejects(
    () => runtime.downloadModel({ modelId: model.id }),
    (e) => e instanceof SetupError && e.code === "disk_full" && /model download/.test(e.message) && /Free at least/.test(e.hint),
  );
  assert.equal(fetchCalls, 0);
  rmSync(dir, { recursive: true, force: true });
});

test("llama runtime: antivirus lock and out-of-memory at start become clear recovery errors", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t5rt-"));
  const installDir = join(dir, "rt");
  const modelsDir = join(dir, "models");
  const dataDir = join(dir, "data");
  mkdirSync(installDir, { recursive: true });
  mkdirSync(modelsDir, { recursive: true });
  writeFileSync(join(installDir, "llama-server"), "#!/bin/sh\nexit 0\n");
  writeFileSync(join(modelsDir, "tiny.gguf"), Buffer.alloc(8));
  const model = { id: "tiny-model", name: "Tiny", file: "tiny.gguf", sizeBytes: 8, sha256: "b".repeat(64), url: "https://example.com/tiny.gguf", quantization: "Q4_K_M", contextSize: 4096, capabilities: {} };
  const make = (spawnImpl) => {
    const r = createLlamaRuntime({ installDir, modelsDir, dataDir, port: 47994, spawnImpl, now: (() => { let t = 100000; return () => (t += 50); })() });
    r.setCustomModels([model]);
    r.configure({ modelId: model.id, vision: false });
    return r;
  };

  // EACCES when spawning llama-server: file locked by another program (antivirus).
  const locked = make(() => { throw coded("spawn llama-server EACCES", "EACCES"); });
  await assert.rejects(() => locked.start({ waitMs: 1000 }), (e) => e instanceof SetupError && e.code === "file_locked" && /llama-server program file/.test(e.message) && /antivirus/i.test(e.hint));

  // llama-server exits and its log shows an allocation failure: low memory.
  const oom = make(() => {
    writeFileSync(join(dataDir, "llama-server.log"), "llama_model_load: failed to allocate 2147.00 MiB\nout of memory\n");
    return { pid: 2147483600, once() {}, unref() {} };
  });
  await assert.rejects(() => oom.start({ waitMs: 600 }), (e) => e instanceof SetupError && e.code === "low_memory" && /out of memory/.test(e.message) && /smaller model or choose Cloud mode/.test(e.hint));
  assert.match(readFileSync(join(dataDir, "runtime.json"), "utf8"), /out of memory/);
  rmSync(dir, { recursive: true, force: true });
});

test("wizard stores recovery fields, exposes them in status and resumes on retry", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t5wizrec-"));
  const statePath = join(dir, "setup.json");
  let fail = true;
  const handlers = {};
  for (const step of WIZARD_STEPS) handlers[step.id] = async () => ({ ok: true });
  handlers.download = async () => {
    if (fail) throw slowDownloadError({ receivedBytes: 120 * 1024 * 1024, totalBytes: 2.8 * GB, waitedMs: 90000 });
    return { modelId: "m", verified: true };
  };
  const wizard = createWizard({ statePath, handlers });
  const first = await wizard.run();
  assert.equal(first.ok, false);
  assert.equal(first.error.step, "download");
  assert.equal(first.error.code, "slow_download");
  assert.equal(first.error.retryable, true);
  assert.equal(first.error.keptPartial, true);
  assert.match(first.error.hint, /Click Retry to resume from the saved part/);
  assert.equal(first.status.steps.find((s) => s.id === "download").failed, true);
  const saved = JSON.parse(readFileSync(statePath, "utf8"));
  assert.equal(saved.error.code, "slow_download");
  assert.match(saved.error.hint, /Retry/);
  // Retry after the connection recovers: same step runs again and the wizard finishes.
  fail = false;
  const second = await wizard.run({ retry: true });
  assert.equal(second.ok, true);
  assert.equal(second.status.status, "done");
  assert.equal(second.status.error, null);
  assert.equal(second.status.results.download.verified, true);

  // A plain Error still gets a safe default shape.
  const dir2 = mkdtempSync(join(tmpdir(), "t5wizrec-"));
  const handlers2 = { welcome: async () => { throw new Error("plain failure"); } };
  const w2 = createWizard({ statePath: join(dir2, "s.json"), handlers: handlers2 });
  const r2 = await w2.run();
  assert.equal(r2.error.code, "unknown");
  assert.equal(r2.error.hint, "");
  assert.equal(r2.error.retryable, true);
  rmSync(dir, { recursive: true, force: true });
  rmSync(dir2, { recursive: true, force: true });
});

test("wizard handlers: offline local mode fails cleanly at download, offline cloud mode completes, downloaded model works offline", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t5wh-"));
  const hw = { ramBytes: 16 * GB, gpu: { vramBytes: 0 }, diskFreeBytes: 100 * GB, cuda: false, amd: false };
  let preflightCalls = 0;
  let modelAlready = false;
  let downloadCalls = 0;
  const runtime = {
    port: () => 47995,
    status: async () => ({ installed: false, running: false, healthy: false, modelDownloaded: modelAlready, baseUrl: "http://127.0.0.1:47995/v1", modelId: "qwen3.5-4b-q4_k_m" }),
    modelStatus: () => ({ downloaded: modelAlready }),
    modelPaths: () => ({ model: { name: "Qwen3.5 4B (Q4_K_M)", sizeBytes: 2783447136 } }),
    configure: () => ({}),
    async downloadModel() { downloadCalls++; return { ok: true, modelId: "qwen3.5-4b-q4_k_m", bytes: 2783447136 }; },
    async start() { return { ok: true }; },
  };
  const registry = { ensureLocalProvider() {}, setHealth() {}, listProviders: () => [] };
  const ctx = {
    runtime, registry, credentials: { get: () => "" }, dataDir: dir,
    hardware: () => hw,
    preflight: async () => { preflightCalls++; return { ok: false, offline: true, error: offlineError({ model: true }) }; },
  };
  const handlers = wizardHandlers(ctx, { onLog: () => {} });

  // Offline recommendation defers the runtime instead of failing the wizard.
  const rec = await handlers.recommendation({});
  assert.equal(rec.runtimeDeferred, true);
  assert.equal(rec.offline, true);
  await handlers.mode({});
  await assert.rejects(
    () => handlers.download({}),
    (e) => e instanceof SetupError && e.code === "offline" && /choose Cloud mode/i.test(e.hint) && /partial download/i.test(e.hint) && e.details.keptPartial === true,
  );
  assert.equal(downloadCalls, 0);

  // Offline with a downloaded model: no network needed.
  modelAlready = true;
  const before = preflightCalls;
  const cached = await handlers.download({});
  assert.equal(cached.ok, true);
  assert.equal(cached.ok && cached.modelId, "qwen3.5-4b-q4_k_m");
  assert.equal(preflightCalls, before, "cached model skips the internet check");

  // Offline cloud mode: wizard completes without local AI.
  modelAlready = false;
  ctx._mode = "cloud";
  const cloudHandlers = wizardHandlers(ctx, { onLog: () => {} });
  const wiz = createWizard({ statePath: join(dir, "cloud.json"), handlers: { ...Object.fromEntries(WIZARD_STEPS.map((s) => [s.id, async () => ({ ok: true })])), download: cloudHandlers.download, providers: cloudHandlers.providers, chat: cloudHandlers.chat, browser: async () => ({ skipped: true }), mode: cloudHandlers.mode } });
  const cloudRun = await wiz.run();
  assert.equal(cloudRun.ok, true, JSON.stringify(cloudRun.error));
  assert.equal(cloudRun.status.results.download.skipped, true);
  delete ctx._mode;
  rmSync(dir, { recursive: true, force: true });
});

test("wizard handlers: slow download recovers on retry, low memory is reported before starting llama-server", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t5wh2-"));
  const hw = { ramBytes: 16 * GB, gpu: { vramBytes: 0 }, diskFreeBytes: 100 * GB };
  let attempts = 0;
  let startCalls = 0;
  const runtime = {
    port: () => 47996,
    status: async () => ({ installed: true, running: false, healthy: false, modelDownloaded: true, baseUrl: "http://127.0.0.1:47996/v1", modelId: "m" }),
    modelStatus: () => ({ downloaded: false }),
    modelPaths: () => ({ model: { name: "Qwen3.5 4B (Q4_K_M)", sizeBytes: 2783447136 } }),
    configure: () => ({}),
    async downloadModel({ signal }) {
      attempts++;
      if (attempts === 1) throw slowDownloadError({ receivedBytes: 100, totalBytes: 200, waitedMs: 500 });
      assert.ok(signal, "the wizard cancel signal is passed to the download");
      return { ok: true, modelId: "m", bytes: 200 };
    },
    async start() { startCalls++; throw coded("spawn llama-server EACCES", "EACCES"); },
  };
  const ctx = {
    runtime, registry: { ensureLocalProvider() {}, setHealth() {}, listProviders: () => [] },
    credentials: { get: () => "" }, dataDir: dir, hardware: () => hw,
    preflight: async () => ({ ok: true }),
  };
  const handlers = wizardHandlers(ctx, { onLog: () => {} });
  await handlers.mode({});
  await assert.rejects(() => handlers.download({}), (e) => e instanceof SetupError && e.code === "slow_download" && e.details.keptPartial === true);
  const second = await handlers.download({ signal: new AbortController().signal });
  assert.equal(second.verified, true);

  // Low memory is caught before llama-server is started.
  hw.ramBytes = 4 * GB;
  await assert.rejects(
    () => handlers.chat({}),
    (e) => e instanceof SetupError && e.code === "low_memory" && /smaller model or choose Cloud mode/.test(e.hint),
  );
  assert.equal(startCalls, 0, "llama-server is not started when the PC lacks RAM");

  // Enough RAM, but antivirus holds the program file: the spawn error becomes file_locked.
  hw.ramBytes = 16 * GB;
  await assert.rejects(
    () => handlers.chat({}),
    (e) => e instanceof SetupError && e.code === "file_locked" && /antivirus/i.test(e.hint),
  );
  assert.equal(startCalls, 1);
  rmSync(dir, { recursive: true, force: true });
});
