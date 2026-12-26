#!/usr/bin/env node
// Live check with a REAL llama.cpp llama-server and a REAL GGUF model.
// It resolves a public Hugging Face GGUF repo with the production resolver,
// downloads it with SHA-256 verification, starts llama-server through
// createLlamaRuntime, runs verifyRuntime (chat, streaming, JSON, tool calling)
// and tests crash recovery.
//
// Not part of the default unit test run, because it needs internet access,
// about 0.5 GB of disk and a real llama-server binary.
//
// Usage:
//   TRUST5_LIVE_LLAMA_DIR=/tmp/t5-real node platform/tests/live-llama.mjs
// The folder must contain the extracted llama.cpp Linux release (llama-server).
// Env overrides: TRUST5_LIVE_REPO (default Qwen/Qwen2.5-0.5B-Instruct-GGUF),
// TRUST5_LIVE_PORT (default 47991).

import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createLlamaRuntime } from "../src/llama.mjs";
import { resolveHuggingFaceModel } from "../src/huggingface.mjs";
import { verifyRuntime } from "../src/verify-runtime.mjs";

const base = resolve(process.env.TRUST5_LIVE_LLAMA_DIR || "/tmp/t5-real");
if (!existsSync(base)) { console.error(`Live llama folder not found: ${base}`); process.exit(2); }
const repo = process.env.TRUST5_LIVE_REPO || "Qwen/Qwen2.5-0.5B-Instruct-GGUF";
const port = Number(process.env.TRUST5_LIVE_PORT) || 47991;
const modelsDir = join(base, "models");
const dataDir = join(base, "data");
mkdirSync(modelsDir, { recursive: true });
mkdirSync(dataDir, { recursive: true });

const out = { startedAt: new Date().toISOString(), repo, port, steps: {} };
const step = async (name, fn) => {
  const t0 = Date.now();
  try {
    const value = await fn();
    out.steps[name] = { ok: true, ms: Date.now() - t0, ...(value && typeof value === "object" ? { detail: value } : {}) };
    console.log(`ok   ${name} (${Date.now() - t0} ms)`);
    return value;
  } catch (e) {
    out.steps[name] = { ok: false, ms: Date.now() - t0, error: String(e.message || e) };
    console.log(`FAIL ${name}: ${e.message || e}`);
    throw e;
  }
};

const runtime = createLlamaRuntime({
  installDir: base,
  modelsDir,
  dataDir,
  port,
  platform: process.platform,
  contextSize: 4096,
});

try {
  const resolved = await step("resolve Hugging Face GGUF", async () => {
    const r = await resolveHuggingFaceModel({ input: repo });
    runtime.setCustomModels([r.model]);
    runtime.configure({ modelId: r.model.id, vision: false, contextSize: 4096 });
    return { id: r.model.id, file: r.model.file, sizeBytes: r.model.sizeBytes, sha256: r.model.sha256, license: r.model.license };
  });
  out.model = resolved;
  await step("download GGUF with size + SHA-256 verification", async () => {
    let last = 0;
    const r = await runtime.downloadModel({
      modelId: resolved.id,
      onProgress: (ev) => { if (ev.phase === "downloading" && ev.receivedBytes - last > 100 * 1048576) { last = ev.receivedBytes; console.log(`     ${(ev.receivedBytes / 1048576).toFixed(0)} / ${(ev.totalBytes / 1048576).toFixed(0)} MB`); } },
    });
    if (!r.ok) throw new Error(r.error || "download failed");
    return { bytes: r.bytes };
  });
  const started = await step("start real llama-server", async () => {
    const r = await runtime.start({ waitMs: 120000 });
    const st = await runtime.status();
    if (!st.healthy) throw new Error("llama-server did not report healthy");
    return { pid: r.pid, healthy: st.healthy, version: st.version, backend: st.backend, modelId: st.modelId };
  });
  out.pid = started.pid;
  const st = await runtime.status();
  const verified = await step("verify chat, streaming, JSON and tool calling", async () => {
    const r = await verifyRuntime({ baseUrl: st.baseUrl, model: "trust5-local", timeoutMs: 90000 });
    return { ok: r.ok, ready: r.ready, tests: r.tests.map((t) => ({ id: t.id, ok: t.ok, error: t.error || "", sample: t.sample || t.tool || "" })) };
  });
  out.verify = verified;
  if (!verified.ok) throw new Error("verifyRuntime reported failed tests: " + verified.tests.filter((t) => !t.ok).map((t) => `${t.id}: ${t.error}`).join("; "));

  await step("crash recovery restarts llama-server", async () => {
    const before = runtime.pid();
    if (!before) throw new Error("No llama-server pid before crash test");
    process.kill(before, "SIGKILL");
    const deadline = Date.now() + 90000;
    let after = 0;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 500));
      const h = await runtime.health();
      after = runtime.pid();
      if (h.ok && after && after !== before) break;
    }
    if (!after || after === before) throw new Error("llama-server did not restart after a crash");
    const r = await verifyRuntime({ baseUrl: st.baseUrl, model: "trust5-local", timeoutMs: 90000 });
    if (!r.ok) throw new Error("Restarted llama-server failed verifyRuntime");
    return { before, after, restarted: true };
  });
  out.ok = true;
} catch (e) {
  out.ok = false;
  out.error = String(e.message || e);
} finally {
  try { await runtime.stop(); } catch { /* ignore */ }
  try { if (existsSync(dataDir)) { const files = readdirSync(dataDir); out.files = files; } } catch { /* ignore */ }
  out.finishedAt = new Date().toISOString();
  writeFileSync(join(base, "live-llama-report.json"), JSON.stringify(out, null, 2));
  console.log(`Live llama check: ${out.ok ? "PASS" : "FAIL"} (report: ${join(base, "live-llama-report.json")})`);
  if (!out.ok) process.exitCode = 1;
}
