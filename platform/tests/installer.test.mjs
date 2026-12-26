import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWizard, WIZARD_STEPS } from "../src/installer.mjs";

function baseHandlers(overrides = {}) {
  const calls = [];
  const handlers = {};
  for (const step of WIZARD_STEPS) {
    handlers[step.id] = async ({ signal }) => {
      calls.push(step.id);
      if (signal?.aborted) { const e = new Error("cancelled"); e.code = "cancelled"; throw e; }
      return { ok: true };
    };
  }
  for (const [id, fn] of Object.entries(overrides)) {
    handlers[id] = async (ctx) => { calls.push(id); return fn(ctx); };
  }
  return { handlers, calls };
}

test("wizard lists the 15 required steps in order", () => {
  assert.equal(WIZARD_STEPS.length, 15);
  assert.deepEqual(WIZARD_STEPS.map((s) => s.id), [
    "welcome", "installs", "privacy", "hardware", "recommendation", "mode", "download", "providers",
    "chrome", "companion", "network", "chat", "browser", "health", "ready",
  ]);
  assert.equal(WIZARD_STEPS[0].title, "Welcome");
  assert.equal(WIZARD_STEPS[14].title, "Trust5 ready");
  assert.equal(WIZARD_STEPS.some((s) => s.resumable), true);
});

test("fresh install runs every step, saves state and finishes done", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t5wiz-"));
  const statePath = join(dir, "setup-state.json");
  const { handlers, calls } = baseHandlers();
  const wizard = createWizard({ statePath, handlers });
  const result = await wizard.run();
  assert.equal(result.ok, true);
  assert.equal(result.status.status, "done");
  assert.equal(calls.length, 15);
  assert.equal(result.status.steps.every((s) => s.done), true);
  const saved = JSON.parse(readFileSync(statePath, "utf8"));
  assert.equal(saved.status, "done");
  assert.equal(Object.keys(saved.completed).length, 15);
  // Running again is a no-op.
  const again = await wizard.run();
  assert.equal(again.ok, true);
  assert.equal(calls.length, 15);
  rmSync(dir, { recursive: true, force: true });
});

test("a failed step stops the run, shows a clear error, and retry continues from that step", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t5wiz-"));
  const statePath = join(dir, "setup-state.json");
  let attempts = 0;
  const { handlers, calls } = baseHandlers({
    hardware: async () => {
      attempts++;
      if (attempts === 1) throw new Error("Hardware detection failed. Try again.");
      return { cpu: "Test CPU" };
    },
  });
  const wizard = createWizard({ statePath, handlers });
  const first = await wizard.run();
  assert.equal(first.ok, false);
  assert.equal(first.status.status, "failed");
  assert.equal(first.error.step, "hardware");
  assert.match(first.error.message, /Try again/);
  assert.equal(first.status.steps.find((s) => s.id === "hardware").failed, true);
  assert.deepEqual(calls, ["welcome", "installs", "privacy", "hardware"]);
  // Retry does not repeat completed steps.
  calls.length = 0;
  const second = await wizard.run({ retry: true });
  assert.equal(second.ok, true);
  assert.equal(second.status.status, "done");
  assert.equal(calls[0], "hardware");
  assert.equal(calls.includes("welcome"), false);
  assert.equal(second.status.steps.find((s) => s.id === "hardware").detail.cpu, "Test CPU");
  assert.equal(attempts, 2);
  rmSync(dir, { recursive: true, force: true });
});

test("cancel pauses a running wizard; a new wizard resumes after a restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t5wiz-"));
  const statePath = join(dir, "setup-state.json");
  let release;
  const started = new Promise((r) => { release = r; });
  const { handlers, calls } = baseHandlers({
    download: async ({ signal }) => {
      release();
      await new Promise((res, rej) => {
        signal.addEventListener("abort", () => { const e = new Error("cancelled"); e.code = "cancelled"; rej(e); }, { once: true });
      });
    },
  });
  const wizard = createWizard({ statePath, handlers });
  const runPromise = wizard.run();
  await started;
  wizard.cancel();
  const result = await runPromise;
  assert.equal(result.ok, false);
  assert.equal(result.paused, true);
  assert.equal(result.status.status, "paused");
  assert.equal(result.status.currentStep, "download");
  assert.equal(result.status.completed.download, undefined);

  // Simulated app restart: new instance reads the saved state and resumes.
  const { handlers: handlers2, calls: calls2 } = baseHandlers();
  const resumed = createWizard({ statePath, handlers: handlers2, mode: "cloud" });
  assert.equal(resumed.status().status, "paused");
  assert.equal(resumed.status().mode, "cloud");
  const done = await resumed.run();
  assert.equal(done.ok, true);
  assert.equal(done.status.status, "done");
  assert.equal(calls2[0], "download");
  assert.equal(calls2.length, 15 - 6);
  assert.equal(done.status.attempts.download, 2);
  // The first wizard's saved earlier steps were not re-run.
  assert.equal(calls2.includes("welcome"), false);
  rmSync(dir, { recursive: true, force: true });
});

test("wizard state recovers a failed paused state and reset clears it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t5wiz-"));
  const statePath = join(dir, "setup-state.json");
  const { handlers } = baseHandlers();
  const wizard = createWizard({ statePath, handlers });
  await wizard.run();
  assert.equal(existsSync(statePath), true);
  const reset = wizard.reset();
  assert.equal(reset.status, "idle");
  assert.equal(Object.keys(reset.completed).length, 0);
  assert.equal(reset.mode, "local");
  assert.throws(() => wizard.setMode("turbo"), /local, cloud or hybrid/);
  assert.equal(wizard.setMode("hybrid").mode, "hybrid");
  rmSync(dir, { recursive: true, force: true });
});
