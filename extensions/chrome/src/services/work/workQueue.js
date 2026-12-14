import { createWorkTask, transitionWorkTask, normalizeWorkQueue } from "./workQueueUtils.cjs";

const STORAGE_KEY = "trust5_work_queue_v1";
const MAX_TASKS = 100;

async function readQueue() {
    if (!globalThis.chrome?.storage?.local) {
        throw new Error("Trust5 local storage is unavailable in this context.");
    }
    const stored = await chrome.storage.local.get(STORAGE_KEY);
    return normalizeWorkQueue(stored?.[STORAGE_KEY]);
}

async function writeQueue(queue) {
    const bounded = normalizeWorkQueue(queue).slice(-MAX_TASKS);
    await chrome.storage.local.set({ [STORAGE_KEY]: bounded });
    const verified = await readQueue();
    if (verified.length !== bounded.length || verified.some((task, index) => task.id !== bounded[index].id)) {
        throw new Error("Trust5 could not verify that the work queue was saved.");
    }
    return verified;
}

export async function listWorkTasks() {
    return readQueue().then((tasks) => tasks.sort((a, b) => b.priority - a.priority || a.createdAt - b.createdAt));
}

export async function enqueueWorkTask(instruction, options = {}) {
    const queue = await readQueue();
    const task = createWorkTask(instruction, options);
    if (queue.some((item) => item.id === task.id)) throw new Error("Duplicate work task ID.");
    queue.push(task);
    await writeQueue(queue);
    return task;
}

export async function updateWorkTask(taskId, nextStatus, options = {}) {
    const queue = await readQueue();
    const index = queue.findIndex((task) => task.id === taskId);
    if (index < 0) throw new Error("Work task not found.");
    queue[index] = transitionWorkTask(queue[index], nextStatus, options);
    await writeQueue(queue);
    return queue[index];
}

export async function removeWorkTask(taskId) {
    const queue = await readQueue();
    const next = queue.filter((task) => task.id !== taskId);
    if (next.length === queue.length) return false;
    await writeQueue(next);
    return true;
}

export async function clearFinishedWorkTasks() {
    const queue = await readQueue();
    const next = queue.filter((task) => task.status !== "completed" && task.status !== "cancelled");
    await writeQueue(next);
    return queue.length - next.length;
}

export const WORK_QUEUE_STORAGE_KEY = STORAGE_KEY;
