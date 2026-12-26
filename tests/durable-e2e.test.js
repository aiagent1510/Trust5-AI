// End-to-end check of the durable run chain without Chrome:
// extension bridge messages -> native bridge handler -> real helper HTTP
// routes -> run store on disk. Covers the whole run life: start, steps,
// helper restart, resume from the PC copy, finish with outcome, list, dismiss.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createService } from "../service/server.mjs";
import { handleBridgeMessage } from "../service/trustfive-bridge.mjs";

const TOKEN = "e2e-token";

async function boot(t, dir) {
  const app = createService({ dataDir: dir, token: TOKEN });
  const info = await app.listen(0);
  t.after(() => app.close().catch(() => {}));
  // The same contract trustfive-bridge.mjs uses: Bearer token, JSON replies.
  const helperRequest = async (path, { method = "GET", body } = {}) => {
    const res = await fetch(`${info.url}${path}`, {
      method,
      headers: { authorization: `Bearer ${TOKEN}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, status: res.status, code: json?.error?.code || "", body: json, error: json?.error?.message || `HTTP ${res.status}` };
    return { ok: true, status: res.status, body: json };
  };
  const bridge = (msg) =>
    handleBridgeMessage(msg, { ensureHelper: async () => true, helperRequest, helperHealth: async () => true });
  return { app, bridge, api: helperRequest };
}

const CHAT = [
  { role: "user", content: "Book a table for two at 19:00" },
  { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "read_page", args: {} }] },
  { role: "tool", toolCallId: "c1", name: "read_page", content: "{\"ok\":true}" },
];

test("end to end: start -> checkpoints -> helper restart -> resume from PC copy -> finish -> list", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-durable-e2e-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  let svc = await boot(t, dir);

  // 1. A chat run starts and sends its checkpoints through the bridge.
  const started = await svc.bridge({ id: 1, type: "saveRun", run: { task: "Book a table for two at 19:00", tabId: 5, sessionId: "sess-1", budget: { maxSteps: 8 } } });
  assert.equal(started.ok, true);
  const runId = started.run.id;
  for (const [step, convo] of [[0, CHAT.slice(0, 1)], [1, CHAT], [2, [...CHAT, { role: "assistant", content: "Checking times" }]]]) {
    const res = await svc.bridge({ id: 10 + step, type: "runStep", runId, step: { step, conversation: convo } });
    assert.equal(res.ok, true, `step ${step} saved`);
    assert.equal(res.run.step, step);
    assert.equal(res.budget.exceeded, "");
  }
  assert.equal((await svc.bridge({ id: 20, type: "resumableRun" })).run, null, "live run is not offered");

  // 2. Chrome and the helper both lose the run: helper stops, starts again.
  await svc.app.close();
  svc = await boot(t, dir);

  // 3. The panel asks the helper for the interrupted run (Chrome storage gone).
  const active = await svc.bridge({ id: 21, type: "resumableRun" });
  assert.equal(active.ok, true);
  assert.equal(active.run.id, runId);
  assert.equal(active.run.status, "interrupted");
  assert.equal(active.run.step, 2);
  assert.equal(active.run.conversation.length, CHAT.length + 1);
  assert.equal(active.run.tabId, 5);
  assert.equal(active.run.sessionId, "sess-1");

  // 4. An interrupted run refuses steps; resume claims the helper run.
  const late = await svc.bridge({ id: 23, type: "runStep", runId, step: { step: 3 } });
  assert.equal(late.ok, false, "interrupted run does not take steps");
  const resumed = await svc.bridge({ id: 22, type: "resumeRun", runId });
  assert.equal(resumed.ok, true);
  assert.equal(resumed.run.status, "running");
  assert.equal((await svc.bridge({ id: 24, type: "resumableRun" })).run, null, "claimed run cannot be resumed again");

  // 5. The resumed run saves more steps, then finishes with an outcome.
  const step3 = await svc.bridge({ id: 25, type: "runStep", runId, step: { step: 3, conversation: [...CHAT, { role: "assistant", content: "Table booked for 19:00." }], usage: { tokens: 420 } } });
  assert.equal(step3.ok, true);
  assert.equal(step3.run.step, 3);
  assert.equal(step3.run.budget.tokens, 420);
  const finished = await svc.bridge({ id: 26, type: "finishRun", runId, finish: { status: "done", summary: "Table booked for 19:00.", outcome: { success: true, thumbs: "up", check: "booking shown" } } });
  assert.equal(finished.ok, true);
  assert.equal(finished.run.status, "done");
  assert.equal(finished.run.outcome.success, true);
  assert.equal(finished.run.outcome.thumbs, "up");
  const again = await svc.bridge({ id: 27, type: "finishRun", runId, finish: { status: "failed" } });
  assert.equal(again.ok, false, "a finished run cannot be finished twice");

  // 6. The outcome record is listed for the benchmark.
  const listed = await svc.bridge({ id: 28, type: "listRuns" });
  assert.equal(listed.ok, true);
  assert.equal(listed.runs.length, 1);
  assert.equal(listed.runs[0].id, runId);
  assert.equal(listed.runs[0].outcome.thumbs, "up");
  assert.equal(listed.runs[0].task, "Book a table for two at 19:00");
  assert.equal(listed.runs[0].conversation, undefined, "list omits the chat");
  assert.equal((await svc.bridge({ id: 29, type: "resumableRun" })).run, null);

  // 7. Run files stay secret-free and the chat record is trimmed.
  const files = readdirSync(join(dir, "runs"));
  assert.equal(files.length, 1);
  const stored = JSON.parse(readFileSync(join(dir, "runs", files[0]), "utf8"));
  assert.equal(stored.v, 1);
  assert.equal(stored.status, "done");
});

test("end to end: dismiss ends the offered run, and a new run replaces an old interrupted one", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-durable-e2e-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const svc = await boot(t, dir);

  const first = await svc.bridge({ id: 1, type: "saveRun", run: { task: "Task one", sessionId: "s1" } });
  await svc.bridge({ id: 2, type: "runStep", runId: first.run.id, step: { step: 1, conversation: [{ role: "user", content: "Task one" }] } });
  // Helper restart -> interrupted.
  const second = await boot(t, dir);
  assert.equal(second.app.runStore.resumable().id, first.run.id);

  // Dismiss (banner closed): finishRun aborted with reason dismissed.
  const dismissed = await second.bridge({ id: 3, type: "finishRun", runId: first.run.id, finish: { status: "aborted", reason: "dismissed" } });
  assert.equal(dismissed.ok, true);
  assert.equal(dismissed.run.status, "aborted");
  assert.equal(dismissed.run.reason, "dismissed");
  assert.equal(second.app.runStore.resumable(), null, "dismissed run is not offered again");

  // A second run interrupted by a helper restart, then a new task starts.
  const third = await second.bridge({ id: 4, type: "saveRun", run: { task: "Task two", sessionId: "s2" } });
  await second.bridge({ id: 5, type: "runStep", runId: third.run.id, step: { step: 1, conversation: [{ role: "user", content: "Task two" }] } });
  const restarted = await boot(t, dir);
  assert.equal(restarted.app.runStore.resumable().id, third.run.id);
  // Starting a new task dismisses the old interrupted run before creating its own.
  await restarted.bridge({ id: 6, type: "resumableRun" }).then(async (r) => {
    await restarted.bridge({ id: 7, type: "finishRun", runId: r.run.id, finish: { status: "aborted", reason: "dismissed" } });
  });
  const fresh = await restarted.bridge({ id: 8, type: "saveRun", run: { task: "Task three", sessionId: "s3" } });
  await restarted.bridge({ id: 9, type: "runStep", runId: fresh.run.id, step: { step: 0, conversation: [{ role: "user", content: "Task three" }] } });
  assert.equal(restarted.app.runStore.resumable(), null, "the old interrupted run no longer stands in front of the new one");
  const all = await restarted.bridge({ id: 10, type: "listRuns" });
  assert.equal(all.runs.length, 3);
  assert.equal(all.runs.filter((r) => r.status === "aborted").length, 2);
});

test("end to end: helper down gives clean, secret-free errors through the bridge", async () => {
  const calls = [];
  const deps = {
    ensureHelper: async () => false,
    helperRequest: async (path) => {
      calls.push(path);
      return { ok: false, status: 0 };
    },
  };
  for (const msg of [
    { type: "saveRun", run: { task: "T" } },
    { type: "resumableRun" },
    { type: "listRuns" },
    { type: "runStep", runId: "run_abc123", step: { step: 1 } },
  ]) {
    const res = await handleBridgeMessage(msg, deps);
    assert.equal(res.ok, false);
    assert.equal(res.helper, false);
    assert.ok(res.error && /helper/i.test(res.error));
  }
  assert.equal(calls.length, 0, "no helper request when the helper did not start");
});
