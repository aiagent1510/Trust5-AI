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
    if (!next) throw codedError("Invalid task state transition.", "CONFLICT");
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
module.exports = { getDataDir, listTasks, addTask, changeTask, stopAll };
