#!/usr/bin/env node
// Trust5 Cloud hosted worker. Claims queued tasks from the cloud store, calls
// an OpenAI-compatible chat endpoint, records token usage and finishes the
// task. BYOK tasks use the workspace's decrypted key (in memory only); other
// tasks use the hosted model configured on the worker.
//
//   TRUST5_CLOUD_SECRET=... TRUST5_CLOUD_HOSTED_BASE_URL=https://... \
//   TRUST5_CLOUD_HOSTED_API_KEY=... TRUST5_CLOUD_HOSTED_MODEL=... \
//   node service/cloud-worker.mjs
//
// Add --watch to keep polling every TRUST5_CLOUD_WORKER_INTERVAL_MS (default
// 5000 ms). Without it the worker drains the queue once and exits.

import process from "node:process";
import { fileURLToPath } from "node:url";
import { CloudStore, CloudError, periodKey } from "./cloud-store.mjs";

const DEFAULT_BASE = "https://api.openai.com/v1";
const DEFAULT_MODEL = "gpt-4o-mini";

/** Rough token estimate for providers that omit a usage object. */
function estimateTokens(text) {
  return Math.max(1, Math.ceil(String(text || "").length / 4));
}

function trimSlash(u) {
  return String(u || "").trim().replace(/\/+$/, "");
}

export function createCloudWorker({
  store,
  workerId = "hosted-1",
  hosted = null,
  fetchImpl = globalThis.fetch,
  timeoutMs = 120000,
  logger = null,
}) {
  function log(...args) {
    if (logger) logger(...args);
  }

  function resolveModel(task, workspace) {
    if (task.runner === "byok") {
      const secret = store.getByokSecret(workspace.id);
      if (!secret) throw new CloudError(400, "byok_required", "BYOK key is missing");
      return {
        runner: "byok",
        baseUrl: trimSlash(secret.baseUrl) || DEFAULT_BASE,
        apiKey: secret.apiKey,
        model: secret.model || hosted?.model || DEFAULT_MODEL,
        provider: secret.provider || "byok",
      };
    }
    if (!hosted || !hosted.baseUrl || !hosted.apiKey) {
      throw new CloudError(503, "hosted_not_configured", "Hosted model is not configured on this worker");
    }
    return {
      runner: task.runner,
      baseUrl: trimSlash(hosted.baseUrl),
      apiKey: hosted.apiKey,
      model: hosted.model || DEFAULT_MODEL,
      provider: hosted.provider || "hosted",
    };
  }

  async function callModel(cfg, prompt) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(`${cfg.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${cfg.apiKey}` },
        body: JSON.stringify({
          model: cfg.model,
          messages: [
            { role: "system", content: "You are Trust5, a careful assistant. Answer the task directly." },
            { role: "user", content: prompt },
          ],
          stream: false,
        }),
        signal: controller.signal,
      });
      let bodyText = "";
      try { bodyText = await res.text(); } catch { /* ignore */ }
      if (!res.ok) {
        const err = new CloudError(res.status === 429 ? 429 : 502, "model_failed", `Model call failed (${res.status}): ${bodyText.slice(0, 300)}`);
        throw err;
      }
      let data;
      try { data = JSON.parse(bodyText); } catch { throw new CloudError(502, "model_bad_response", "Model response was not JSON"); }
      const content = data?.choices?.[0]?.message?.content;
      if (typeof content !== "string" || !content.trim()) {
        throw new CloudError(502, "model_bad_response", "Model returned an empty answer");
      }
      const usage = data.usage || {};
      return {
        content,
        tokensIn: Number.isFinite(usage.prompt_tokens) ? usage.prompt_tokens : estimateTokens(prompt),
        tokensOut: Number.isFinite(usage.completion_tokens) ? usage.completion_tokens : estimateTokens(content),
      };
    } catch (e) {
      if (e instanceof CloudError) throw e;
      if (e && e.name === "AbortError") throw new CloudError(504, "model_timeout", "Model call timed out");
      throw new CloudError(502, "model_failed", `Model call failed: ${String(e?.message || e).slice(0, 200)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Claim and run one task. Returns a result record, or null if the queue is empty. */
  async function runOnce() {
    const task = store.claimAnyTask({ worker: workerId });
    if (!task) return null;
    const workspace = store.getWorkspaceRowById(task.workspaceId);
    if (!workspace) return { taskId: task.id, status: "failed", error: "Workspace missing" };
    const accountId = workspace.accountId;
    try {
      store.updateTaskProgress(accountId, task.id, "Working on it");
      const cfg = resolveModel(task, workspace);
      const answer = await callModel(cfg, task.prompt);
      const period = periodKey(store.now());
      // Check the allowance before finishing so a refused usage never marks the task done.
      store.recordUsage(accountId, task.id, {
        tokensIn: answer.tokensIn,
        tokensOut: answer.tokensOut,
        provider: cfg.provider,
        model: cfg.model,
      });
      store.finishTask(accountId, task.id, { status: "done", result: answer.content });
      log(`done ${task.id} (${cfg.model}, ${period})`);
      return { taskId: task.id, status: "done", model: cfg.model, tokensIn: answer.tokensIn, tokensOut: answer.tokensOut };
    } catch (e) {
      const message = e instanceof CloudError ? e.message : String(e?.message || e);
      try { store.finishTask(accountId, task.id, { status: "failed", error: message.slice(0, 1000) }); } catch { /* already finished */ }
      log(`failed ${task.id}: ${message}`);
      return { taskId: task.id, status: "failed", error: message };
    }
  }

  /** Run until no claimable task is left. */
  async function drain(maxTasks = 100) {
    const results = [];
    while (results.length < maxTasks) {
      const r = await runOnce();
      if (!r) break;
      results.push(r);
    }
    return results;
  }

  return { runOnce, drain, workerId };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const dataDir = process.env.TRUST5_CLOUD_DATA_DIR;
  const secret = process.env.TRUST5_CLOUD_SECRET || "";
  if (!dataDir || !secret) {
    console.error("Set TRUST5_CLOUD_DATA_DIR and TRUST5_CLOUD_SECRET before starting the worker.");
    process.exit(1);
  }
  const store = new CloudStore(dataDir, { secret });
  const worker = createCloudWorker({
    store,
    workerId: process.env.TRUST5_CLOUD_WORKER_ID || "hosted-1",
    hosted: process.env.TRUST5_CLOUD_HOSTED_BASE_URL
      ? {
          baseUrl: process.env.TRUST5_CLOUD_HOSTED_BASE_URL,
          apiKey: process.env.TRUST5_CLOUD_HOSTED_API_KEY || "",
          model: process.env.TRUST5_CLOUD_HOSTED_MODEL || DEFAULT_MODEL,
        }
      : null,
    logger: (...a) => console.log(new Date().toISOString(), ...a),
  });
  const watch = process.argv.includes("--watch");
  const interval = Math.max(500, Number(process.env.TRUST5_CLOUD_WORKER_INTERVAL_MS || 5000));
  const stop = () => { store.close(); process.exit(0); };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  if (!watch) {
    const results = await worker.drain();
    console.log(`Worker pass finished: ${results.length} task${results.length === 1 ? "" : "s"}`);
    store.close();
  } else {
    console.log(`Worker ${worker.workerId} watching every ${interval} ms`);
    for (;;) {
      await worker.drain();
      await new Promise((r) => setTimeout(r, interval));
    }
  }
}
