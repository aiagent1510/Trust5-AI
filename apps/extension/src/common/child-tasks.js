// Background child tasks with checkpoints and honest restart state.
//
// A parent task can start child tasks that keep their own progress in storage.
// Chrome can close at any time, so a task left as "running" after a restart is
// a lie: recoverAfterRestart marks every one of them "interrupted" with a clear
// note. Nothing in this module ever reports a lost task as still running.
//
// Pure module (no chrome.* APIs), unit-tested in Node.

export const CHILD_TASKS_MAX = 20;
export const CHILD_PROGRESS_MAX = 50;
export const CHILD_CHECKPOINTS_MAX = 20;
export const CHILD_NOTE_MAX = 300;
export const CHILD_TITLE_MAX = 120;
export const CHILD_PROMPT_MAX = 2000;
export const CHILD_RESULT_MAX = 8000;
export const CHILD_ERROR_MAX = 500;

export const CHILD_STATUSES = ["running", "done", "failed", "interrupted"];

const STATUS_LABELS = {
  running: "Running",
  done: "Done",
  failed: "Failed",
  interrupted: "Interrupted",
};

const INTERRUPTED_NOTE = "Interrupted: the browser closed before this task finished. It did not run to the end.";

function oneLine(value, max) {
  const s = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, max - 1).trimEnd() + "…" : s;
}

export function statusLabel(status) {
  return STATUS_LABELS[status] || "Unknown";
}

function hashText(text) {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

function readNotes(raw, max, withPrefix) {
  const out = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    if (out.length >= max) break;
    if (typeof item === "string") {
      // A checkpoint must carry its time, so a bare string is kept only as a
      // progress note.
      if (withPrefix) continue;
      const note = oneLine(item, CHILD_NOTE_MAX);
      if (note) out.push(note);
      continue;
    }
    if (!item || typeof item !== "object") continue;
    const note = oneLine(item.note, CHILD_NOTE_MAX);
    if (!note) continue;
    if (withPrefix) {
      const at = Number(item.at);
      out.push({ at: Number.isFinite(at) && at > 0 ? at : 0, note });
    } else {
      out.push(note);
    }
  }
  return out;
}

// Tolerant of stored junk. An entry without an id or a start time is dropped.
// An unknown status becomes "interrupted", never "running".
export function normalizeChildTask(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = typeof raw.id === "string" ? raw.id.trim().slice(0, 80) : "";
  const createdAt = Number(raw.createdAt);
  if (!id || !Number.isFinite(createdAt) || createdAt <= 0) return null;
  const updatedRaw = Number(raw.updatedAt);
  const updatedAt = Number.isFinite(updatedRaw) && updatedRaw >= createdAt ? updatedRaw : createdAt;
  const status = CHILD_STATUSES.includes(raw.status) ? raw.status : "interrupted";
  // Only a finished task has an ok value; an interrupted or running one never
  // counts as a success, whatever the stored field says.
  const ok = status === "done" ? true : status === "failed" || status === "interrupted" ? false : null;
  const progress = readNotes(raw.progress, CHILD_PROGRESS_MAX, false);
  const checkpoints = readNotes(raw.checkpoints, CHILD_CHECKPOINTS_MAX, true);
  return {
    id,
    parentTaskId: typeof raw.parentTaskId === "string" && raw.parentTaskId ? raw.parentTaskId.slice(0, 80) : null,
    title: oneLine(raw.title, CHILD_TITLE_MAX) || "Child task",
    prompt: String(raw.prompt == null ? "" : raw.prompt).slice(0, CHILD_PROMPT_MAX),
    role: typeof raw.role === "string" && raw.role ? raw.role.slice(0, 40) : null,
    status,
    ok,
    result: String(raw.result == null ? "" : raw.result).slice(0, CHILD_RESULT_MAX),
    error: oneLine(raw.error, CHILD_ERROR_MAX),
    createdAt,
    updatedAt,
    progress,
    checkpoints,
  };
}

export function createChildTask(input, { now = Date.now() } = {}) {
  const raw = input && typeof input === "object" ? input : {};
  const parentTaskId = typeof raw.parentTaskId === "string" && raw.parentTaskId ? raw.parentTaskId.slice(0, 80) : null;
  const title = oneLine(raw.title, CHILD_TITLE_MAX) || "Child task";
  const prompt = String(raw.prompt == null ? "" : raw.prompt).slice(0, CHILD_PROMPT_MAX);
  const ts = Number.isFinite(Number(now)) && Number(now) > 0 ? Number(now) : Date.now();
  const id =
    typeof raw.id === "string" && raw.id.trim()
      ? raw.id.trim().slice(0, 80)
      : `child-${ts.toString(36)}-${hashText(`${parentTaskId || ""}|${title}|${prompt}`)}`.slice(0, 80);
  return normalizeChildTask({
    id,
    parentTaskId,
    title,
    prompt,
    role: raw.role,
    status: "running",
    createdAt: ts,
    updatedAt: ts,
    progress: ["Started."],
    checkpoints: [],
  });
}

// Save one step note. Both lists are bounded, so a long run cannot grow storage.
export function checkpointChildTask(task, note, { now = Date.now() } = {}) {
  const current = normalizeChildTask(task);
  const text = oneLine(typeof note === "string" ? note : note && note.note, CHILD_NOTE_MAX);
  if (!current || !text) return current;
  const ts = Number.isFinite(Number(now)) && Number(now) > 0 ? Number(now) : Date.now();
  const progress = [...current.progress, text].slice(-CHILD_PROGRESS_MAX);
  const checkpoints = [...current.checkpoints, { at: ts, note: text }].slice(-CHILD_CHECKPOINTS_MAX);
  return { ...current, progress, checkpoints, updatedAt: Math.max(current.updatedAt, ts) };
}

// End a task. "ok" comes only from an explicit true; anything else is a failure
// with a reason. A finished task can not be finished a second time.
export function finishChildTask(task, { ok = false, result = "", error = "" } = {}, { now = Date.now() } = {}) {
  const current = normalizeChildTask(task);
  if (!current) return null;
  if (current.status !== "running") return current;
  const ts = Number.isFinite(Number(now)) && Number(now) > 0 ? Number(now) : Date.now();
  const done = ok === true;
  const text = String(result == null ? "" : result).slice(0, CHILD_RESULT_MAX);
  const reason = oneLine(error, CHILD_ERROR_MAX) || (done ? "" : "The task failed without a reason.");
  const note = done ? "Done." : `Failed: ${reason}`;
  return {
    ...current,
    status: done ? "done" : "failed",
    ok: done,
    result: done ? text : "",
    error: done ? "" : reason,
    progress: [...current.progress, note].slice(-CHILD_PROGRESS_MAX),
    checkpoints: [...current.checkpoints, { at: ts, note }].slice(-CHILD_CHECKPOINTS_MAX),
    updatedAt: Math.max(current.updatedAt, ts),
  };
}

// After a restart: a task stored as "running" did not survive the close. Mark
// it "interrupted" and say so; never leave it looking active.
export function recoverAfterRestart(tasks, { now = Date.now() } = {}) {
  const list = readChildTasks(tasks, { now, recover: false });
  const ts = Number.isFinite(Number(now)) && Number(now) > 0 ? Number(now) : Date.now();
  return list.map((task) => {
    if (task.status !== "running") return task;
    return {
      ...task,
      status: "interrupted",
      ok: false,
      error: "Interrupted: the browser closed before this task finished.",
      progress: [...task.progress, INTERRUPTED_NOTE].slice(-CHILD_PROGRESS_MAX),
      checkpoints: [...task.checkpoints, { at: ts, note: INTERRUPTED_NOTE }].slice(-CHILD_CHECKPOINTS_MAX),
      updatedAt: Math.max(task.updatedAt, ts),
    };
  });
}

// Newest first, deduped by id. With recover:true (the default) any "running"
// entry is first marked interrupted, because reading stored tasks means a new
// browser session has started.
export function readChildTasks(raw, { now = Date.now(), recover = true } = {}) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const task = normalizeChildTask(item);
    if (!task || seen.has(task.id)) continue;
    seen.add(task.id);
    out.push(task);
  }
  out.sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);
  const capped = out.slice(0, CHILD_TASKS_MAX);
  return recover ? recoverAfterRestart(capped, { now }) : capped;
}

// Add or replace one task and keep the list bounded. Running tasks are kept
// before finished ones when the cap is reached.
export function upsertChildTask(tasks, task, { max = CHILD_TASKS_MAX } = {}) {
  const clean = normalizeChildTask(task);
  if (!clean) return Array.isArray(tasks) ? tasks.slice(0, CHILD_TASKS_MAX) : [];
  const rest = (Array.isArray(tasks) ? tasks : [])
    .map(normalizeChildTask)
    .filter((t) => t && t.id !== clean.id);
  const all = [clean, ...rest];
  const limit = Math.max(1, Math.round(Number(max)) || CHILD_TASKS_MAX);
  const running = all.filter((t) => t.status === "running");
  const finished = all.filter((t) => t.status !== "running").sort((a, b) => b.updatedAt - a.updatedAt);
  return [...running, ...finished].slice(0, limit);
}

// Drop old finished tasks; running tasks are never dropped by a prune.
export function pruneChildTasks(tasks, { max = CHILD_TASKS_MAX } = {}) {
  const limit = Math.max(1, Math.round(Number(max)) || CHILD_TASKS_MAX);
  const seen = new Set();
  const list = [];
  for (const item of Array.isArray(tasks) ? tasks : []) {
    const task = normalizeChildTask(item);
    if (!task || seen.has(task.id)) continue;
    seen.add(task.id);
    list.push(task);
  }
  const running = list.filter((t) => t.status === "running");
  const finished = list.filter((t) => t.status !== "running").sort((a, b) => b.updatedAt - a.updatedAt);
  return [...running, ...finished].slice(0, limit);
}

export function childrenForParent(tasks, parentTaskId, { recover = false, now = Date.now() } = {}) {
  if (!parentTaskId) return [];
  return readChildTasks(tasks, { recover, now }).filter((t) => t.parentTaskId === parentTaskId);
}

// Small, safe summary for the side panel and activity log.
export function summarizeChildTasks(tasks, { parentTaskId = null, recover = false, now = Date.now() } = {}) {
  let list = readChildTasks(tasks, { recover, now });
  if (parentTaskId) list = list.filter((t) => t.parentTaskId === parentTaskId);
  const counts = { total: list.length, running: 0, done: 0, failed: 0, interrupted: 0 };
  for (const t of list) counts[t.status] += 1;
  return {
    ...counts,
    needsAttention: counts.failed + counts.interrupted,
    items: list.map((t) => ({
      id: t.id,
      parentTaskId: t.parentTaskId,
      title: t.title,
      status: t.status,
      statusLabel: statusLabel(t.status),
      progressCount: t.checkpoints.length,
      lastNote: t.progress[t.progress.length - 1] || "",
      error: t.error,
      updatedAt: t.updatedAt,
    })),
  };
}
