"use strict";

// Routines (scheduled tasks): run history, one-step retry and missed-run
// reporting. Pure module so every rule is unit-tested in Node. Adapted from
// Trust5 root src/common/routines.js (MIT) for the React extension's
// CommonJS services; the reminder scheduler owns Chrome alarms and storage.

const ROUTINE_LOG_MAX = 100;
const ROUTINE_PER_TASK_MAX = 20;
const ROUTINE_RETRY_DELAY_MIN = 5;
const ROUTINE_SUMMARY_MAX = 500;

const ROUTINE_TRIGGERS = ["schedule", "manual", "retry", "approval"];
const ROUTINE_STATUSES = ["ok", "failed", "skipped", "waiting"];

// Single line, bounded. Summaries come from page text, so control characters
// and huge blobs never reach the log or the options page.
function oneLine(value, max) {
    return String(value == null ? "" : value)
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, max);
}

function normalizeTrigger(value) {
    return ROUTINE_TRIGGERS.includes(value) ? value : "schedule";
}

function normalizeStatus(value) {
    return ROUTINE_STATUSES.includes(value) ? value : "failed";
}

function normalizeRoutineRun(raw) {
    if (!raw || typeof raw !== "object") return null;
    const taskId = typeof raw.taskId === "string" && raw.taskId ? raw.taskId : null;
    const startedAt = Number(raw.startedAt);
    if (!taskId || !Number.isFinite(startedAt) || startedAt <= 0) return null;
    const rawFinished = Number(raw.finishedAt);
    const finishedAt = Number.isFinite(rawFinished) && rawFinished >= startedAt ? rawFinished : startedAt;
    return {
        id: typeof raw.id === "string" && raw.id ? raw.id : `${taskId}:${startedAt}`,
        taskId,
        taskName: oneLine(raw.taskName, 80) || "Scheduled task",
        trigger: normalizeTrigger(raw.trigger),
        status: normalizeStatus(raw.status),
        startedAt,
        finishedAt,
        durationMs: Math.max(0, Math.min(finishedAt - startedAt, 24 * 60 * 60 * 1000)),
        attempt: Number(raw.attempt) >= 2 ? 2 : 1,
        missed: Math.max(0, Math.min(999, Math.round(Number(raw.missed)) || 0)),
        errorKind: typeof raw.errorKind === "string" ? raw.errorKind.slice(0, 40) : "none",
        retryScheduled: raw.retryScheduled === true,
        summary: oneLine(raw.summary, ROUTINE_SUMMARY_MAX),
    };
}

// Newest first, at most ROUTINE_PER_TASK_MAX entries per task and
// ROUTINE_LOG_MAX in total, so storage stays bounded on every write.
function capLog(list) {
    const perTask = new Map();
    const out = [];
    for (const run of list) {
        const count = (perTask.get(run.taskId) || 0) + 1;
        if (count > ROUTINE_PER_TASK_MAX) continue;
        perTask.set(run.taskId, count);
        out.push(run);
        if (out.length >= ROUTINE_LOG_MAX) break;
    }
    return out;
}

function readRoutineLog(raw) {
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    const out = [];
    for (const item of raw) {
        const run = normalizeRoutineRun(item);
        if (!run || seen.has(run.id)) continue;
        seen.add(run.id);
        out.push(run);
    }
    out.sort((a, b) => b.startedAt - a.startedAt);
    return capLog(out);
}

// Add one run. `knownTaskIds`, when given, drops entries whose task was
// deleted. A run with the same id replaces the old copy.
function appendRoutineRun(log, entry, { knownTaskIds } = {}) {
    const run = normalizeRoutineRun(entry);
    const current = readRoutineLog(log);
    if (!run) return current;
    const known = Array.isArray(knownTaskIds) ? new Set(knownTaskIds) : null;
    const merged = [run, ...current.filter((r) => r.id !== run.id)];
    const next = known ? merged.filter((r) => known.has(r.taskId)) : merged;
    next.sort((a, b) => b.startedAt - a.startedAt);
    return capLog(next);
}

function pruneRoutineLog(log, knownTaskIds) {
    const known = new Set(Array.isArray(knownTaskIds) ? knownTaskIds : []);
    return capLog(readRoutineLog(log).filter((r) => known.has(r.taskId)));
}

function mergeRoutineLogs(a, b) {
    const seen = new Set();
    const out = [];
    for (const item of [...readRoutineLog(a), ...readRoutineLog(b)]) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        out.push(item);
    }
    out.sort((x, y) => y.startedAt - x.startedAt);
    return capLog(out);
}

function runsForTask(log, taskId, limit = 10) {
    const max = Math.max(0, Math.round(Number(limit)) || 0);
    if (!taskId || !max) return [];
    return readRoutineLog(log)
        .filter((r) => r.taskId === taskId)
        .slice(0, max);
}

function lastRunForTask(log, taskId) {
    return runsForTask(log, taskId, 1)[0] || null;
}

// Chrome does not replay a missed alarm when the browser was closed. The
// worker runs the task once on wake and records how many scheduled slots were
// skipped so the user sees it. Two or more whole intervals since the last run
// means at least one slot was missed.
function detectMissedRuns(previousRun, intervalMinutes, now = Date.now()) {
    if (!previousRun || typeof previousRun !== "object") return 0;
    const minutes = Math.round(Number(intervalMinutes));
    if (!Number.isFinite(minutes) || minutes <= 0) return 0;
    const intervalMs = minutes * 60 * 1000;
    const prevTs = Number(previousRun.finishedAt || previousRun.startedAt);
    if (!Number.isFinite(prevTs) || prevTs <= 0 || !Number.isFinite(now) || now <= prevTs) return 0;
    const slots = Math.floor((now - prevTs) / intervalMs);
    if (slots <= 1) return 0;
    return Math.min(999, slots - 1);
}

// Why a run failed. A run that stopped because it needed the user's
// confirmation cannot succeed by itself, so it is never retried.
function classifyFailureKind(summary, { aborted = false } = {}) {
    const text = String(summary || "");
    if (/^Stopped: this needed your confirmation/i.test(text)) return "confirmation";
    if (aborted) return "cancelled";
    return "error";
}

// At most one automatic retry, and only for a scheduled run of a task the
// user still has switched on. Manual runs and retries never schedule another
// try, so a broken task cannot loop forever.
function shouldRetryRun(task, run) {
    if (!task || task.enabled === false || task.paused === true) return false;
    if (!run || typeof run !== "object") return false;
    if (normalizeStatus(run.status) !== "failed") return false;
    if (normalizeTrigger(run.trigger) !== "schedule") return false;
    if (Number(run.attempt) >= 2) return false;
    if (run.errorKind === "confirmation" || run.errorKind === "cancelled") return false;
    return true;
}

function runStatusLabel(run) {
    switch (normalizeStatus(run && run.status)) {
        case "ok": return "Done";
        case "skipped": return "Skipped";
        case "waiting": return "Needs you";
        default: return "Failed";
    }
}

function runTriggerLabel(run) {
    switch (normalizeTrigger(run && run.trigger)) {
        case "manual": return "Run now";
        case "retry": return "Automatic retry";
        case "approval": return "After your approval";
        default: return "Scheduled";
    }
}

function formatDuration(ms) {
    const n = Math.max(0, Number(ms) || 0);
    if (n < 1000) return `${Math.round(n)} ms`;
    if (n < 60 * 1000) return `${(n / 1000).toFixed(1)}s`;
    const totalSec = Math.round(n / 1000);
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${m}m ${String(s).padStart(2, "0")}s`;
}

// One short sentence about what the latest run means for the next one, or
// null when there is nothing to add.
function routineNotice(run) {
    if (!run || typeof run !== "object") return null;
    const parts = [];
    if (run.status === "waiting") {
        parts.push("Waiting for your approval in the Needs you inbox. Approve it there to run the task once more.");
    }
    if (run.retryScheduled === true) {
        parts.push(`Automatic retry in ${ROUTINE_RETRY_DELAY_MIN} minutes.`);
    }
    const missed = Math.max(0, Math.round(Number(run.missed) || 0));
    if (missed > 0) {
        parts.push(`${missed} scheduled run${missed === 1 ? " was" : "s were"} missed while Chrome was closed; this run caught up once.`);
    }
    return parts.length ? parts.join(" ") : null;
}

module.exports = {
    ROUTINE_LOG_MAX,
    ROUTINE_PER_TASK_MAX,
    ROUTINE_RETRY_DELAY_MIN,
    ROUTINE_SUMMARY_MAX,
    ROUTINE_TRIGGERS,
    ROUTINE_STATUSES,
    normalizeTrigger,
    normalizeStatus,
    normalizeRoutineRun,
    readRoutineLog,
    appendRoutineRun,
    pruneRoutineLog,
    mergeRoutineLogs,
    runsForTask,
    lastRunForTask,
    detectMissedRuns,
    classifyFailureKind,
    shouldRetryRun,
    runStatusLabel,
    runTriggerLabel,
    formatDuration,
    routineNotice,
};
