const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");

function getDataDir() { return process.env.TRUST5_DATA_DIR || path.join(os.homedir(), ".trust5-companion"); }
function getQueueFile() { return path.join(getDataDir(), "queue.json"); }
const VALID = new Set(["queued", "paused", "running", "completed", "failed", "cancelled"]);
const MAX_TASKS = 500;

function codedError(message, code) {
    const error = new Error(message);
    error.code = code;
    return error;
}
async function ensureData() {
    await fs.mkdir(getDataDir(), { recursive: true, mode: 0o700 });
}
async function readTasks() {
    await ensureData();
    try {
        const parsed = JSON.parse(await fs.readFile(getQueueFile(), "utf8"));
        return Array.isArray(parsed) ? parsed.filter((t) => t && typeof t.id === "string" && VALID.has(t.status)).slice(-MAX_TASKS) : [];
    } catch (error) {
        if (error.code === "ENOENT") return [];
        throw new Error("Companion queue file is unreadable; it was not overwritten.");
    }
}
async function writeTasks(tasks) {
    await ensureData();
    const bounded = tasks.slice(-MAX_TASKS);
    const queueFile = getQueueFile();
    const temp = queueFile + ".tmp";
    await fs.writeFile(temp, JSON.stringify(bounded, null, 2), { mode: 0o600 });
    await fs.rename(temp, queueFile);
    return bounded;
}
async function listTasks() {
    return (await readTasks()).sort((a, b) => b.priority - a.priority || a.createdAt - b.createdAt);
}
async function addTask(input) {
    if (!input || typeof input.id !== "string" || !/^work_[a-zA-Z0-9_-]{4,100}$/.test(input.id)) throw codedError("Invalid task ID.", "VALIDATION_ERROR");
    if (typeof input.instruction !== "string" || !input.instruction.trim() || input.instruction.length > 12000) throw codedError("Invalid task instruction.", "VALIDATION_ERROR");
    const tasks = await readTasks();
    const existing = tasks.find((task) => task.id === input.id);
    if (existing) return existing;
    const now = Date.now();
    const mode = input.mode === "routine" ? "routine" : input.mode === "swarm" ? "swarm" : input.mode === "build" ? "build" : "text";
    const projectId = typeof input.projectId === "string" ? input.projectId.trim().slice(0, 128) : "";
    const workspaceId = typeof input.workspaceId === "string" ? input.workspaceId.trim().slice(0, 128) : "";
    const task = {
        id: input.id, instruction: input.instruction.trim(), mode, projectId, workspaceId, status: "queued",
        priority: Number.isInteger(input.priority) ? Math.max(0, Math.min(5, input.priority)) : 2,
        approvalPolicy: "ask-for-consequential-actions", progress: 0, attempts: 0, maxAttempts: 2,
        createdAt: Number.isFinite(input.createdAt) ? input.createdAt : now, updatedAt: now,
        lastError: null, result: null, logs: [{ at: now, event: "accepted" }]
    };
    await writeTasks([...tasks, task]);
    return task;
}
async function changeTask(id, action) {
    const tasks = await readTasks();
    const index = tasks.findIndex((task) => task.id === id);
    if (index < 0) return null;
    const task = { ...tasks[index], updatedAt: Date.now() };
    const transitions = {
        pause: { queued: "paused", running: "paused" },
        resume: { paused: "queued" },
        cancel: { queued: "cancelled", paused: "cancelled", running: "cancelled" },
        retry: { failed: "queued" }
    };
    const next = transitions[action]?.[task.status];
    if (!next) throw codedError("Invalid task state transition.", "CONFLICT");
    task.status = next;
    if (action === "retry") { task.attempts = 0; task.lastError = null; task.completedAt = null; task.progress = 0; }
    task.logs = [...(task.logs || []), { at: task.updatedAt, event: action, ...(action === "retry" ? { attemptsReset: true } : {}) }].slice(-100);
    if (next === "cancelled") task.completedAt = task.updatedAt;
    tasks[index] = task;
    await writeTasks(tasks);
    return task;
}
async function stopAll() {
    const tasks = await readTasks();
    const now = Date.now();
    let stopped = 0;
    const next = tasks.map((task) => {
        if (!["queued", "running"].includes(task.status)) return task;
        stopped++;
        return { ...task, status: "paused", updatedAt: now, logs: [...(task.logs || []), { at: now, event: "stop-all" }].slice(-100) };
    });
    await writeTasks(next);
    return stopped;
}
async function mutateTask(id, mutate) {
    const tasks = await readTasks();
    const index = tasks.findIndex((task) => task.id === id);
    if (index < 0) return null;
    const current = tasks[index];
    const updated = mutate(current);
    if (!updated) return current;
    tasks[index] = updated;
    await writeTasks(tasks);
    return updated;
}
async function claimNextTask() {
    const tasks = await readTasks();
    const next = tasks.filter((task) => task.status === "queued")
        .sort((a, b) => b.priority - a.priority || a.createdAt - b.createdAt)[0];
    if (!next) return null;
    const now = Date.now();
    const claimed = { ...next, status: "running", attempts: (next.attempts || 0) + 1, updatedAt: now,
        logs: [...(next.logs || []), { at: now, event: "worker-claimed" }].slice(-100) };
    const index = tasks.findIndex((task) => task.id === next.id);
    tasks[index] = claimed;
    await writeTasks(tasks);
    return claimed;
}
async function releaseClaimedTask(id) {
    return mutateTask(id, (task) => {
        if (task.status !== "running") return null;
        const now = Date.now();
        return { ...task, status: "queued", attempts: Math.max(0, (task.attempts || 1) - 1), updatedAt: now,
            logs: [...(task.logs || []), { at: now, event: "worker-released-before-start" }].slice(-100) };
    });
}

async function recordTaskEvent(id, event, tool) {
    const allowedEvents = new Set(["tool-started", "tool-succeeded", "tool-failed"]);
    const safeTool = String(tool || "");
    if (!allowedEvents.has(event) || !/^[a-z][a-z0-9_]{0,40}$/.test(safeTool)) return null;
    const updated = await mutateTask(id, (task) => {
        if (task.status !== "running") return null;
        const now = Date.now();
        return { ...task, updatedAt: now,
            logs: [...(task.logs || []), { at: now, event, tool: safeTool }].slice(-100) };
    });
    return updated?.status === "running" ? updated : null;
}

async function checkpointTask(id, checkpoint, progress = 0) {
    const safeCheckpoint = String(checkpoint || "").trim().slice(0, 6000);
    if (!safeCheckpoint) return null;
    const updated = await mutateTask(id, (task) => {
        if (task.status !== "running") return null;
        const now = Date.now();
        const boundedProgress = Number.isFinite(progress) ? Math.max(1, Math.min(95, Math.round(progress))) : task.progress || 1;
        const nextProgress = Math.max(task.progress || 0, boundedProgress);
        return { ...task, checkpoint: safeCheckpoint, progress: nextProgress, updatedAt: now,
            logs: [...(task.logs || []), { at: now, event: "checkpoint-saved", progress: nextProgress }].slice(-100) };
    });
    return updated?.status === "running" ? updated : null;
}

async function finishTask(id, result) {
    return mutateTask(id, (task) => {
        if (task.status !== "running") return null;
        const now = Date.now();
        return { ...task, status: "completed", result: String(result || "").slice(0, 24000), progress: 100,
            completedAt: now, updatedAt: now, lastError: null,
            logs: [...(task.logs || []), { at: now, event: "worker-completed" }].slice(-100) };
    });
}
async function failTask(id, error) {
    return mutateTask(id, (task) => {
        if (task.status !== "running") return null;
        const now = Date.now();
        const retry = (task.attempts || 0) < (task.maxAttempts || 2);
        const message = String(error?.message || error || "Task failed").slice(0, 500);
        return { ...task, status: retry ? "queued" : "failed", lastError: message, updatedAt: now,
            logs: [...(task.logs || []), { at: now, event: retry ? "worker-retry" : "worker-failed", message }].slice(-100) };
    });
}
async function recoverInterruptedTasks() {
    const tasks = await readTasks();
    const now = Date.now();
    let recovered = 0;
    const next = tasks.map((task) => {
        if (task.status !== "running") return task;
        recovered++;
        return { ...task, status: "queued", updatedAt: now, lastError: "Recovered after Companion restarted.",
            logs: [...(task.logs || []), { at: now, event: "recovered-after-restart" }].slice(-100) };
    });
    if (recovered) await writeTasks(next);
    return recovered;
}
module.exports = { getDataDir, listTasks, addTask, changeTask, stopAll, claimNextTask, releaseClaimedTask, recordTaskEvent, checkpointTask, finishTask, failTask, recoverInterruptedTasks };
