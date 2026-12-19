const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");

function getDataDir() { return process.env.TRUST5_DATA_DIR || path.join(os.homedir(), ".trust5-companion"); }
function getQueueFile() { return path.join(getDataDir(), "queue.json"); }
const VALID = new Set(["queued", "paused", "running", "completed", "failed", "cancelled"]);
const MAX_TASKS = 500;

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
    if (!input || typeof input.id !== "string" || !/^work_[a-zA-Z0-9_-]{4,100}$/.test(input.id)) throw new Error("Invalid task ID.");
    if (typeof input.instruction !== "string" || !input.instruction.trim() || input.instruction.length > 12000) throw new Error("Invalid task instruction.");
    const tasks = await readTasks();
    const existing = tasks.find((task) => task.id === input.id);
    if (existing) return existing;
    const now = Date.now();
    let action = null;
    if (input.action !== undefined && input.action !== null) {
        action = require("./desktopActions").validateAction(input.action);
    }
    const task = {
        id: input.id,
        instruction: input.instruction.trim(),
        status: "queued",
        priority: Number.isInteger(input.priority) ? Math.max(0, Math.min(5, input.priority)) : 2,
        approvalPolicy: "ask-for-consequential-actions",
        progress: 0,
        attempts: 0,
        maxAttempts: 2,
        createdAt: Number.isFinite(input.createdAt) ? input.createdAt : now,
        updatedAt: now,
        lastError: null,
        ...(action ? { action } : {}),
        logs: [{ at: now, event: "accepted" }]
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
        cancel: { queued: "cancelled", paused: "cancelled", running: "cancelled" }
    };
    const next = transitions[action]?.[task.status];
    if (!next) {
        const error = new Error("Invalid task state transition.");
        error.code = "CONFLICT";
        throw error;
    }
    task.status = next;
    task.logs = [...(task.logs || []), { at: task.updatedAt, event: action }].slice(-100);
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
async function attachTaskAction(id, input) {
    const desktopActions = require("./desktopActions");
    const isPlan = input && typeof input === "object" && Array.isArray(input.steps);
    const plan = isPlan ? desktopActions.validatePlan(input) : null;
    const action = plan ? null : desktopActions.validateAction(input);
    const tasks = await readTasks();
    const index = tasks.findIndex((task) => task.id === id);
    if (index < 0) return null;
    const task = tasks[index];
    if (task.action || (Array.isArray(task.actions) && task.actions.length)) {
        const error = new Error("This task already has a desktop action.");
        error.code = "CONFLICT";
        throw error;
    }
    if (!["queued", "paused"].includes(task.status)) {
        const error = new Error("Only queued or paused tasks can accept a desktop action.");
        error.code = "CONFLICT";
        throw error;
    }
    const now = Date.now();
    const updated = {
        ...task,
        ...(plan ? { actions: plan.steps } : { action }),
        updatedAt: now,
        logs: [...(task.logs || []), {
            at: now,
            event: "action-attached",
            type: plan ? "plan" : action.type,
            ...(plan ? { steps: plan.steps.length } : {}),
        }].slice(-100),
    };
    tasks[index] = updated;
    await writeTasks(tasks);
    return updated;
}
function hasAction(task) {
    return Boolean((task.action && typeof task.action.type === "string") ||
        (Array.isArray(task.actions) && task.actions.length && task.actions.every((step) => step && typeof step.type === "string")));
}
async function claimNextActionTask() {
    const tasks = await readTasks();
    const candidates = tasks.filter((task) => task.status === "queued" && hasAction(task) && (task.attempts || 0) < (task.maxAttempts || 2));
    candidates.sort((a, b) => (b.priority || 0) - (a.priority || 0) || (a.createdAt || 0) - (b.createdAt || 0));
    const task = candidates[0];
    if (!task) return null;
    const now = Date.now();
    const running = {
        ...task,
        status: "running",
        attempts: (task.attempts || 0) + 1,
        startedAt: task.startedAt || now,
        progress: 10,
        updatedAt: now,
        lastError: null,
        logs: [...(task.logs || []), { at: now, event: "executing" }].slice(-100),
    };
    tasks[tasks.indexOf(task)] = running;
    await writeTasks(tasks);
    return running;
}
async function finishTask(id, result) {
    const tasks = await readTasks();
    const index = tasks.findIndex((task) => task.id === id);
    if (index < 0) return null;
    if (tasks[index].status !== "running") return tasks[index];
    const now = Date.now();
    let resultSummary = null;
    try {
        const serialized = JSON.stringify(result ?? null);
        resultSummary = serialized.length <= 8000 ? JSON.parse(serialized) : { summary: serialized.slice(0, 8000) };
    } catch (_) { resultSummary = null; }
    const completed = {
        ...tasks[index],
        status: "completed",
        progress: 100,
        updatedAt: now,
        completedAt: now,
        result: resultSummary,
        logs: [...(tasks[index].logs || []), { at: now, event: "completed" }].slice(-100),
    };
    tasks[index] = completed;
    await writeTasks(tasks);
    return completed;
}
async function failTask(id, message) {
    const tasks = await readTasks();
    const index = tasks.findIndex((task) => task.id === id);
    if (index < 0) return null;
    if (tasks[index].status !== "running") return tasks[index];
    const now = Date.now();
    const failed = {
        ...tasks[index],
        status: "failed",
        updatedAt: now,
        completedAt: now,
        lastError: String(message || "Task failed.").slice(0, 1000),
        logs: [...(tasks[index].logs || []), { at: now, event: "failed" }].slice(-100),
    };
    tasks[index] = failed;
    await writeTasks(tasks);
    return failed;
}
module.exports = { getDataDir, listTasks, addTask, changeTask, stopAll, attachTaskAction, claimNextActionTask, finishTask, failTask };