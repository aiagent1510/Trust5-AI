// Trust5 setup wizard engine. Runs the installation steps in order, saves
// progress after every step so a restart can resume, supports cancel, retry
// and clear per-step errors. The steps are real actions supplied by the
// desktop server or CLI; this engine owns state, ordering and recovery.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { SetupError } from "./recovery.mjs";

/** The 15 wizard screens, in the order the user sees them. */
export const WIZARD_STEPS = Object.freeze([
  { id: "welcome", title: "Welcome", kind: "info" },
  { id: "installs", title: "What Trust5 installs", kind: "info" },
  { id: "privacy", title: "Permissions and privacy", kind: "consent" },
  { id: "hardware", title: "Hardware detection", kind: "action" },
  { id: "recommendation", title: "Local AI recommendation", kind: "action" },
  { id: "mode", title: "Local model or cloud choice", kind: "choice" },
  { id: "download", title: "Model download", kind: "action", resumable: true },
  { id: "providers", title: "API and provider discovery", kind: "action" },
  { id: "chrome", title: "Chrome extension pairing", kind: "action" },
  { id: "companion", title: "Companion startup", kind: "action" },
  { id: "network", title: "Network discovery", kind: "action" },
  { id: "chat", title: "Chat test", kind: "action" },
  { id: "browser", title: "Browser-tool test", kind: "action" },
  { id: "health", title: "Final system health check", kind: "action" },
  { id: "ready", title: "Trust5 ready", kind: "finish" },
]);

function readState(path) {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; }
}

function writeState(path, state) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  renameSync(tmp, path);
}

function freshState({ mode = null, prior = null } = {}) {
  if (prior && prior.schemaVersion === 1 && typeof prior.completed === "object") {
    return {
      ...prior,
      mode: mode || prior.mode || "local",
      status: prior.status === "done" ? "done" : "paused",
      error: null,
      updatedAt: new Date().toISOString(),
    };
  }
  return {
    schemaVersion: 1,
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    status: "idle",
    mode: mode || "local",
    currentStep: WIZARD_STEPS[0].id,
    completed: {},
    results: {},
    error: null,
    attempts: {},
  };
}

/**
 * createWizard({ statePath, handlers, mode, onUpdate })
 * handlers: { [stepId]: async ({ state, signal, retry }) => detail }
 * Steps without a handler are marked done with { skipped: true } (info screens).
 */
export function createWizard({ statePath, handlers = {}, mode = null, onUpdate = () => {}, now = () => new Date().toISOString() } = {}) {
  let state = freshState({ mode, prior: statePath ? readState(statePath) : null });
  let controller = null;
  let running = false;
  const save = () => {
    state.updatedAt = now();
    if (statePath) writeState(statePath, state);
    onUpdate(api.status());
  };

  const api = {
    status() {
      return {
        ...state,
        running,
        steps: WIZARD_STEPS.map((s, index) => ({
          ...s,
          index,
          done: !!state.completed[s.id],
          failed: state.error?.step === s.id,
          detail: state.results[s.id] ?? null,
        })),
      };
    },
    setMode(value) {
      if (!["local", "cloud", "hybrid"].includes(value)) throw new Error("Mode must be local, cloud or hybrid.");
      state.mode = value;
      save();
      return api.status();
    },
    reset() {
      if (running) throw new Error("The wizard is running.");
      state = freshState({ mode });
      save();
      return api.status();
    },
    cancel() {
      if (controller) controller.abort();
      if (running) {
        state.status = "paused";
        state.error = null;
        save();
      }
      return api.status();
    },
    nextStep() {
      for (const step of WIZARD_STEPS) {
        if (!state.completed[step.id]) return step;
      }
      return null;
    },
    /** Run from the first incomplete step. Safe to call again after a restart. */
    async run({ retry = false, context = {} } = {}) {
      if (running) return { ok: false, error: "The wizard is already running." };
      if (state.status === "done" && !retry) return { ok: true, status: api.status() };
      running = true;
      controller = new AbortController();
      state.status = "running";
      state.error = null;
      save();
      try {
        let step = api.nextStep();
        while (step) {
          if (controller.signal.aborted) {
            state.status = "paused";
            save();
            return { ok: false, paused: true, status: api.status() };
          }
          state.currentStep = step.id;
          state.attempts[step.id] = (state.attempts[step.id] || 0) + 1;
          save();
          const handler = handlers[step.id];
          try {
            const detail = handler ? await handler({ state, signal: controller.signal, retry, attempt: state.attempts[step.id], context }) : { skipped: true };
            if (controller.signal.aborted) {
              state.status = "paused";
              save();
              return { ok: false, paused: true, status: api.status() };
            }
            state.completed[step.id] = now();
            state.results[step.id] = detail === undefined ? null : detail;
            state.error = null;
            save();
          } catch (e) {
            const message = String(e.message || e).slice(0, 500);
            const paused = controller.signal.aborted || e.code === "cancelled";
            state.status = paused ? "paused" : "failed";
            if (paused) {
              state.error = null;
            } else {
              const structured = e instanceof SetupError || (e && typeof e.hint === "string" && typeof e.retryable === "boolean");
              state.error = {
                step: step.id,
                message,
                at: now(),
                code: structured && typeof e.code === "string" ? e.code : "unknown",
                hint: structured ? String(e.hint || "") : "",
                retryable: structured ? e.retryable !== false : true,
                keptPartial: !!(structured && e.details && e.details.keptPartial),
              };
            }
            save();
            return { ok: false, paused, error: state.error, status: api.status() };
          }
          step = api.nextStep();
        }
        state.status = "done";
        state.currentStep = "ready";
        save();
        return { ok: true, status: api.status() };
      } finally {
        running = false;
        controller = null;
      }
    },
  };
  return api;
}

/** Reset the state between test runs or a new install. */
export function clearWizardState(statePath) {
  if (statePath && existsSync(statePath)) writeFileSync(statePath, JSON.stringify(freshState(), null, 2));
}
