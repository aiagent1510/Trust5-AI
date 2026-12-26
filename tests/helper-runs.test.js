// Durable runs through the PC helper: HTTP routes on service/server.mjs, the
// native bridge message wiring and the extension-side client. Temp dirs only.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createService } from "../service/server.mjs";
import { handleBridgeMessage } from "../service/trustfive-bridge.mjs";
import {
  saveHelperRun,
  checkpointHelperRun,
  finishHelperRun,
  getResumableHelperRun,
  resumeHelperRun,
  listHelperRuns,
} from "../src/common/trustfive-bridge-client.js";

async function startService(t, dir) {
  const app = createService({ dataDir: dir, token: "test-token" });
  const info = await app.listen(0);
  const api = async (method, path, body) => {
    const res = await fetch(`${info.url}${path}`, {
      method,
      headers: { authorization: "Bearer test-token", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json() };
  };
  return { app, api, info };
}

const CHAT = [
  { role: "user", content: "Book a table for two" },
  { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "read_page", args: {} }] },
  { role: "tool", toolCallId: "c1", name: "read_page", content: "{\"ok\":true}" },
];

test("helper routes: start, checkpoint, helper restart, active resume, finish with outcome", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-helper-runs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  let svc = await startService(t, dir);
  t.after(() => svc.app.close().catch(() => {}));
  const created = await svc.api("POST", "/runs", { task: "Book a table", tabId: 9, sessionId: "s1", budget: { maxSteps: 2 } });
  assert.equal(created.status, 201);
  const id = created.body.run.id;
  assert.equal(created.body.run.status, "running");
  assert.equal(created.body.run.conversation, undefined, "summary never carries the chat");

  const step = await svc.api("POST", `/runs/${id}/step`, { step: 1, conversation: CHAT, note: "read the menu" });
  assert.equal(step.status, 200);
  assert.equal(step.body.run.step, 1);
  assert.equal(step.body.run.messages, CHAT.length);
  assert.equal(step.body.budget.exceeded, "steps", "2 of 2 steps used on a maxSteps 2 run");

  assert.equal((await svc.api("GET", "/runs/active")).body.run, null, "a live run is not offered for resume");
  assert.equal((await svc.api("POST", `/runs/${id}/resume`)).status, 200, "resuming a running run is harmless");

  // Helper stops and starts again on the same folder (PC reboot / update).
  await svc.app.close();
  svc = await startService(t, dir);
  t.after(() => svc.app.close().catch(() => {}));

  const active = await svc.api("GET", "/runs/active");
  assert.equal(active.status, 200);
  assert.equal(active.body.run.id, id);
  assert.equal(active.body.run.status, "interrupted");
  assert.equal(active.body.run.step, 1);
  assert.equal(active.body.run.conversation.length, CHAT.length);

  const late = await svc.api("POST", `/runs/${id}/step`, { step: 2 });
  assert.equal(late.status, 409, "an interrupted run does not take steps");
  assert.equal(late.body.error.code, "not_running");

  const resumed = await svc.api("POST", `/runs/${id}/resume`, {});
  assert.equal(resumed.status, 200);
  assert.equal(resumed.body.run.status, "running");
  assert.equal((await svc.api("GET", "/runs/active")).body.run, null);

  const done = await svc.api("POST", `/runs/${id}/finish`, { status: "done", summary: "Table booked.", outcome: { success: true, thumbs: "up", check: "table booked" } });
  assert.equal(done.status, 200);
  assert.equal(done.body.run.outcome.success, true);
  assert.equal(done.body.run.outcome.thumbs, "up");
  assert.equal(done.body.run.status, "done");

  const list = await svc.api("GET", "/runs");
  assert.equal(list.body.runs.length, 1);
  assert.equal(list.body.runs[0].id, id);
  assert.equal(list.body.runs[0].outcome.thumbs, "up");
  assert.equal((await svc.api("GET", "/runs/active")).body.run, null);
  assert.equal((await svc.api("GET", "/runs/run_missing_000000")).status, 404);
  assert.equal((await svc.api("GET", "/runs/not-a-valid-id")).status, 400);
});

function bridgeDeps(calls, { helper = true, reply = {} } = {}) {
  return {
    ensureHelper: async () => helper,
    helperRequest: async (path, opts = {}) => {
      calls.push({ path, method: opts.method || "GET", body: opts.body });
      return { ok: true, status: 200, body: reply[path] || {} };
    },
  };
}

test("bridge: run messages map to the helper run routes", async () => {
  const calls = [];
  const run = { id: "run_abc123", status: "interrupted" };
  const deps = bridgeDeps(calls, {
    reply: {
      "/runs": { run: { id: "run_abc123", status: "running" } },
      "/runs/run_abc123/step": { run: { id: "run_abc123", step: 4 }, budget: { exceeded: "" } },
      "/runs/run_abc123/finish": { run: { id: "run_abc123", status: "done" } },
      "/runs/active": { run },
      "/runs/run_abc123/resume": { run: { id: "run_abc123", status: "running" } },
    },
  });
  // listRuns reads GET /runs, so give that path its own reply through a wrapper.
  const base = deps.helperRequest;
  deps.helperRequest = async (path, opts = {}) => {
    if (path === "/runs" && (opts.method || "GET") === "GET") {
      calls.push({ path, method: "GET" });
      return { ok: true, status: 200, body: { runs: [{ id: "run_abc123" }] } };
    }
    return base(path, opts);
  };

  const saved = await handleBridgeMessage({ id: 1, type: "saveRun", run: { task: "Book a table" } }, deps);
  assert.equal(saved.ok, true);
  assert.equal(saved.run.id, "run_abc123");
  assert.deepEqual(calls[0], { path: "/runs", method: "POST", body: { task: "Book a table" } });

  const step = await handleBridgeMessage({ id: 2, type: "runStep", runId: "run_abc123", step: { step: 4, conversation: CHAT } }, deps);
  assert.equal(step.ok, true);
  assert.deepEqual(step.budget, { exceeded: "" });
  assert.equal(calls[1].path, "/runs/run_abc123/step");

  const finished = await handleBridgeMessage({ id: 3, type: "finishRun", runId: "run_abc123", finish: { status: "done" } }, deps);
  assert.equal(finished.ok, true);
  assert.equal(calls[2].path, "/runs/run_abc123/finish");

  const active = await handleBridgeMessage({ id: 4, type: "resumableRun" }, deps);
  assert.equal(active.ok, true);
  assert.equal(active.run.id, "run_abc123");
  assert.equal(calls[3].path, "/runs/active");

  const resumed = await handleBridgeMessage({ id: 5, type: "resumeRun", runId: "run_abc123" }, deps);
  assert.equal(resumed.ok, true);
  assert.equal(calls[4].path, "/runs/run_abc123/resume");

  const runs = await handleBridgeMessage({ id: 6, type: "listRuns" }, deps);
  assert.equal(runs.ok, true);
  assert.equal(runs.runs.length, 1);

  const noId = await handleBridgeMessage({ type: "runStep", step: {} }, deps);
  assert.equal(noId.ok, false);
  const noHelper = await handleBridgeMessage({ type: "saveRun", run: {} }, bridgeDeps([], { helper: false }));
  assert.equal(noHelper.ok, false);
  assert.equal(noHelper.helper, false);
});

test("extension client: run helpers send the right bridge messages", async () => {
  function fakeRuntime(reply) {
    const sent = [];
    const runtime = {
      connectNative: (name) => {
        assert.equal(name, "co.uk.trustfive.bridge");
        let listener = null;
        const port = {
          onMessage: { addListener: (fn) => { listener = fn; } },
          onDisconnect: { addListener: () => {} },
          postMessage: (msg) => {
            sent.push(msg);
            queueMicrotask(() => listener({ ok: true, ...reply(msg) }));
          },
          disconnect: () => {},
        };
        return port;
      },
    };
    return { runtime, sent };
  }

  let rt = fakeRuntime(() => ({ run: { id: "run_abc123" } }));
  const saved = await saveHelperRun({ task: "T" }, { runtime: rt.runtime });
  assert.equal(saved.ok, true);
  assert.deepEqual(rt.sent[0], { type: "saveRun", run: { task: "T" } });

  rt = fakeRuntime(() => ({ budget: { exceeded: "" } }));
  await checkpointHelperRun("run_abc123", { step: 2 }, { runtime: rt.runtime });
  assert.deepEqual(rt.sent[0], { type: "runStep", runId: "run_abc123", step: { step: 2 } });

  rt = fakeRuntime(() => ({ run: { id: "run_abc123", status: "done" } }));
  await finishHelperRun("run_abc123", { status: "done" }, { runtime: rt.runtime });
  assert.deepEqual(rt.sent[0], { type: "finishRun", runId: "run_abc123", finish: { status: "done" } });

  rt = fakeRuntime(() => ({ run: { id: "run_abc123", status: "interrupted" } }));
  const active = await getResumableHelperRun({ runtime: rt.runtime });
  assert.equal(active.run.id, "run_abc123");
  assert.deepEqual(rt.sent[0], { type: "resumableRun" });

  rt = fakeRuntime(() => ({ run: { id: "run_abc123", status: "running" } }));
  await resumeHelperRun("run_abc123", { runtime: rt.runtime });
  assert.deepEqual(rt.sent[0], { type: "resumeRun", runId: "run_abc123" });

  rt = fakeRuntime(() => ({ runs: [{ id: "run_abc123" }] }));
  const listed = await listHelperRuns({ runtime: rt.runtime });
  assert.equal(listed.runs.length, 1);
  assert.deepEqual(rt.sent[0], { type: "listRuns" });
});
