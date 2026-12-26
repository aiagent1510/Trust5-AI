// Durable chat-run store on the PC, owned by the Trust5 helper.
//
// A run is one chat task. The extension writes a checkpoint after every model
// step; the helper keeps it in <dataDir>/runs/<id>.json, outside the browser.
// When Chrome closes, crashes or is reinstalled, the checkpoint is still here:
// the next helper start marks a run left "running" as "interrupted", and the
// side panel offers Resume. Finished runs stay as an outcome record (task,
// steps, summary, success and thumbs), newest first, capped for disk use.
//
// Plain files, no dependencies. Conversation text is secret-redacted before it
// touches the disk.

import { mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { trimConversationForCheckpoint } from "../src/common/run-checkpoint.js";
import { redactSecrets } from "../src/common/secret-redaction.js";

export const RUN_RECORD_VERSION = 1;
export const RUN_RETENTION_MAX = 50;
export const RUN_RESUME_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
// A run with no checkpoint for this long belongs to a dead worker or a closed
// browser: the next look at /runs/active marks it interrupted.
export const RUN_STALE_MS = 2 * 60 * 1000;
export const RUN_STATUSES = ["running", "interrupted", "done", "failed", "aborted"];
export const RUN_FINISH_STATUSES = ["done", "failed", "aborted"];
export const RUN_NOTES_MAX = 20;
const ID_RE = /^run_[a-z0-9_]{6,40}$/;
const CONVERSATION_MAX_MESSAGES = 80;

export class RunStoreError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

function str(v, max) {
  return typeof v === "string" ? v.slice(0, max) : "";
}

function intOrNull(v) {
  return Number.isInteger(v) ? v : null;
}

function positiveNumber(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function redactDeep(value, depth = 0) {
  if (typeof value === "string") return redactSecrets(value);
  if (value == null || typeof value !== "object" || depth > 4) return value;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) out[k] = redactDeep(v, depth + 1);
  return out;
}

// Trim to the checkpoint size, then redact secrets in text and tool arguments.
export function cleanRunConversation(messages) {
  const trimmed = trimConversationForCheckpoint(messages, CONVERSATION_MAX_MESSAGES);
  return trimmed.map((m) => {
    const out = { ...m };
    if (typeof out.content === "string") out.content = redactSecrets(out.content);
    if (Array.isArray(out.toolCalls)) {
      out.toolCalls = out.toolCalls.map((t) => ({ ...t, args: redactDeep(t.args && typeof t.args === "object" ? t.args : {}) }));
    }
    return out;
  });
}

export function normalizeRunBudget(input) {
  const src = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  return {
    maxSteps: Math.floor(positiveNumber(src.maxSteps)),
    maxMs: Math.floor(positiveNumber(src.maxMs)),
    maxTokens: Math.floor(positiveNumber(src.maxTokens)),
    maxCostUsd: positiveNumber(src.maxCostUsd),
    steps: 0,
    ms: 0,
    tokens: 0,
    costUsd: 0,
  };
}

// Shared step / time / cost meter: returns why the budget is spent, or "".
export function budgetExceeded(budget, now = Date.now(), startedAt = 0) {
  const b = budget && typeof budget === "object" ? budget : {};
  if (positiveNumber(b.maxSteps) && Number(b.steps) >= positiveNumber(b.maxSteps)) return "steps";
  if (positiveNumber(b.maxMs)) {
    const elapsed = Math.max(Number(b.ms) || 0, startedAt ? Math.max(0, now - startedAt) : 0);
    if (elapsed >= positiveNumber(b.maxMs)) return "time";
  }
  if (positiveNumber(b.maxTokens) && Number(b.tokens) >= positiveNumber(b.maxTokens)) return "tokens";
  if (positiveNumber(b.maxCostUsd) && Number(b.costUsd) >= positiveNumber(b.maxCostUsd)) return "cost";
  return "";
}

function normalizeOutcome(outcome, status) {
  const src = outcome && typeof outcome === "object" && !Array.isArray(outcome) ? outcome : {};
  const fallback = status === "done" ? true : status === "failed" ? false : null;
  const success = typeof src.success === "boolean" ? src.success : src.success === null ? null : fallback;
  return {
    success,
    check: str(src.check, 1000),
    thumbs: src.thumbs === "up" || src.thumbs === "down" ? src.thumbs : null,
  };
}

export function summarizeRun(run) {
  if (!run) return null;
  const { conversation, ...rest } = run;
  return { ...rest, messages: Array.isArray(conversation) ? conversation.length : 0 };
}

export class RunStore {
  constructor(dataDir, { now = () => Date.now() } = {}) {
    this.dir = join(dataDir, "runs");
    this.now = now;
    mkdirSync(this.dir, { recursive: true });
  }

  _file(id) {
    if (typeof id !== "string" || !ID_RE.test(id)) throw new RunStoreError("bad_id", "Invalid run id");
    return join(this.dir, `${id}.json`);
  }

  _newId(now) {
    return `run_${now.toString(36)}_${randomBytes(3).toString("hex")}`;
  }

  _write(rec) {
    const file = this._file(rec.id);
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(rec), { mode: 0o600 });
    renameSync(tmp, file);
  }

  _readFile(file) {
    try {
      const raw = JSON.parse(readFileSync(file, "utf8"));
      if (!raw || typeof raw !== "object" || raw.v !== RUN_RECORD_VERSION || !ID_RE.test(String(raw.id || ""))) return null;
      return raw;
    } catch {
      return null;
    }
  }

  _all() {
    let names = [];
    try {
      names = readdirSync(this.dir).filter((n) => n.endsWith(".json"));
    } catch {
      return [];
    }
    const out = [];
    for (const name of names) {
      const rec = this._readFile(join(this.dir, name));
      if (rec) out.push(rec);
    }
    return out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  // Drop finished runs past the cap and interrupted runs too old to resume.
  prune() {
    const now = this.now();
    const all = this._all();
    let keptFinished = 0;
    for (const rec of all) {
      const finished = ["done", "failed", "aborted"].includes(rec.status);
      if (finished) {
        keptFinished += 1;
        if (keptFinished > RUN_RETENTION_MAX) this._remove(rec.id);
      } else if (rec.status === "interrupted" && now - (rec.updatedAt || 0) > RUN_RESUME_MAX_AGE_MS) {
        this._remove(rec.id);
      }
    }
  }

  _remove(id) {
    try {
      unlinkSync(this._file(id));
    } catch {
      /* already gone */
    }
  }

  create(input = {}, now = this.now()) {
    const src = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    const task = str(src.task, 2000).trim();
    if (!task) throw new RunStoreError("bad_task", "A run needs a task");
    this.prune();
    const rec = {
      v: RUN_RECORD_VERSION,
      id: this._newId(now),
      status: "running",
      task,
      source: ["chat", "workflow", "scheduled"].includes(src.source) ? src.source : "chat",
      sessionId: str(src.sessionId, 80),
      tabId: intOrNull(src.tabId),
      groupId: intOrNull(src.groupId),
      model: str(src.model, 160),
      provider: str(src.provider, 160),
      step: 0,
      stepLimit: Number.isInteger(src.stepLimit) && src.stepLimit >= 0 ? src.stepLimit : 0,
      budget: normalizeRunBudget(src.budget),
      notes: [],
      conversation: [],
      summary: "",
      outcome: null,
      reason: "",
      createdAt: now,
      updatedAt: now,
      finishedAt: 0,
    };
    this._write(rec);
    return rec;
  }

  get(id) {
    return this._readFile(this._file(id));
  }

  list() {
    return this._all();
  }

  summaries() {
    return this._all().map(summarizeRun);
  }

  checkpoint(id, patch = {}, now = this.now()) {
    const rec = this.get(id);
    if (!rec) return null;
    if (rec.status !== "running") throw new RunStoreError("not_running", "This run is not running");
    const p = patch && typeof patch === "object" && !Array.isArray(patch) ? patch : {};
    if (Number.isInteger(p.step) && p.step >= 0) rec.step = p.step;
    if (Number.isInteger(p.stepLimit) && p.stepLimit >= 0) rec.stepLimit = p.stepLimit;
    if (Array.isArray(p.conversation)) rec.conversation = cleanRunConversation(p.conversation);
    if (typeof p.note === "string" && p.note.trim()) {
      rec.notes = [...(Array.isArray(rec.notes) ? rec.notes : []), str(p.note.trim(), 160)].slice(-RUN_NOTES_MAX);
    }
    if (p.usage && typeof p.usage === "object") {
      const b = rec.budget;
      if (Number.isFinite(Number(p.usage.tokens)) && Number(p.usage.tokens) > 0) b.tokens += Math.round(Number(p.usage.tokens));
      if (Number.isFinite(Number(p.usage.costUsd)) && Number(p.usage.costUsd) > 0) b.costUsd = Number((b.costUsd + Number(p.usage.costUsd)).toFixed(6));
    }
    if (Number.isInteger(p.step) && p.step >= 0) rec.budget.steps = Math.max(rec.budget.steps, p.step + 1);
    rec.budget.ms = Math.max(0, now - (rec.createdAt || now));
    rec.updatedAt = now;
    this._write(rec);
    return rec;
  }

  finish(id, patch = {}, now = this.now()) {
    const rec = this.get(id);
    if (!rec) return null;
    if (["done", "failed", "aborted"].includes(rec.status)) throw new RunStoreError("already_finished", "This run already finished");
    const p = patch && typeof patch === "object" && !Array.isArray(patch) ? patch : {};
    const status = RUN_FINISH_STATUSES.includes(p.status) ? p.status : "done";
    rec.status = status;
    rec.reason = str(p.reason, 120) || (status === "aborted" ? "stopped" : "");
    rec.summary = str(p.summary, 4000);
    rec.outcome = normalizeOutcome(p.outcome, status);
    rec.budget.ms = Math.max(0, now - (rec.createdAt || now));
    rec.finishedAt = now;
    rec.updatedAt = now;
    this._write(rec);
    this.prune();
    return rec;
  }

  // On helper start: a run still "running" died with the old helper.
  interruptRunning(now = this.now()) {
    let changed = 0;
    for (const rec of this._all()) {
      if (rec.status !== "running") continue;
      rec.status = "interrupted";
      rec.reason = rec.reason || "helper-restart";
      rec.updatedAt = now;
      this._write(rec);
      changed += 1;
    }
    return changed;
  }

  // A run with no checkpoint for a while belongs to a dead worker or closed browser.
  interruptStale(now = this.now(), staleMs = RUN_STALE_MS) {
    let changed = 0;
    for (const rec of this._all()) {
      if (rec.status !== "running") continue;
      if (now - (rec.updatedAt || 0) < staleMs) continue;
      rec.status = "interrupted";
      rec.reason = rec.reason || "lost-worker";
      rec.updatedAt = now;
      this._write(rec);
      changed += 1;
    }
    return changed;
  }

  resumable(now = this.now()) {
    this.interruptStale(now);
    for (const rec of this._all()) {
      if (rec.status !== "interrupted") continue;
      if (!Array.isArray(rec.conversation) || !rec.conversation.length) continue;
      if (now - (rec.updatedAt || 0) > RUN_RESUME_MAX_AGE_MS) continue;
      return rec;
    }
    return null;
  }

  resume(id, now = this.now()) {
    const rec = this.get(id);
    if (!rec) return null;
    if (rec.status === "running") return rec;
    if (rec.status !== "interrupted") throw new RunStoreError("not_resumable", "This run cannot be resumed");
    if (!Array.isArray(rec.conversation) || !rec.conversation.length) throw new RunStoreError("not_resumable", "This run has no checkpoint");
    if (now - (rec.updatedAt || 0) > RUN_RESUME_MAX_AGE_MS) throw new RunStoreError("not_resumable", "This run is too old to resume");
    rec.status = "running";
    rec.reason = "";
    rec.updatedAt = now;
    this._write(rec);
    return rec;
  }
}

