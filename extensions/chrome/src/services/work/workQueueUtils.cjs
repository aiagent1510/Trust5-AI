const VALID_STATUSES = new Set(["queued", "paused", "running", "completed", "failed", "cancelled"]);
const ACTIVE_STATUSES = new Set(["queued", "paused", "running"]);

function createWorkTask(instruction, options = {}) {
    const text = typeof instruction === "string" ? instruction.trim() : "";
    if (!text) throw new Error("A work task needs an instruction.");
    if (text.length > 12000) throw new Error("Work task instructions must be 12,000 characters or fewer.");
    const now = Number.isFinite(options.now) ? options.now : Date.now();
    return {
        id: options.id || "work_" + now.toString(36) + "_" + Math.random().toString(36).slice(2, 8),
        instruction: text,
        mode: options.mode === "swarm" ? "swarm" : "text",
        projectId: typeof options.projectId === "string" ? options.projectId.trim().slice(0, 128) : "",
        status: "queued",
        priority: Number.isFinite(options.priority) ? Math.max(0, Math.min(5, Math.round(options.priority))) : 2,
        assignedAgent: null,
        progress: 0,
        attempts: 0,
        maxAttempts: Number.isFinite(options.maxAttempts) ? Math.max(1, Math.min(5, Math.round(options.maxAttempts))) : 2,
        createdAt: now,
        updatedAt: now,
        startedAt: null,
        completedAt: null,
        lastError: null,
        logs: [],
    };
}

function transitionWorkTask(task, nextStatus, options = {}) {
    if (!task || !VALID_STATUSES.has(task.status)) throw new Error("Invalid work task.");
    if (!VALID_STATUSES.has(nextStatus)) throw new Error("Invalid work task status.");
    const allowed = {
        queued: ["paused", "running", "cancelled"],
        paused: ["queued", "cancelled"],
        running: ["paused", "completed", "failed", "cancelled"],
        failed: ["queued", "cancelled"],
        completed: [],
        cancelled: [],
    };
    if (!allowed[task.status].includes(nextStatus)) {
        throw new Error("Cannot change work task from " + task.status + " to " + nextStatus + ".");
    }
    const now = Number.isFinite(options.now) ? options.now : Date.now();
    const updated = { ...task, status: nextStatus, updatedAt: now };
    if (nextStatus === "running") {
        if (task.attempts >= task.maxAttempts) throw new Error("This task has reached its maximum retry limit.");
        updated.startedAt = task.startedAt || now;
        updated.attempts = task.attempts + 1;
        updated.lastError = null;
    }
    if (nextStatus === "completed") {
        updated.progress = 100;
        updated.completedAt = now;
    }
    if (nextStatus === "failed") updated.lastError = String(options.error || "Task failed.");
    if (nextStatus === "cancelled") updated.completedAt = now;
    return updated;
}

function normalizeWorkQueue(value) {
    if (!Array.isArray(value)) return [];
    return value.filter((task) => task && typeof task.id === "string" &&
        typeof task.instruction === "string" && VALID_STATUSES.has(task.status))
        .slice(-100);
}

module.exports = { VALID_STATUSES, ACTIVE_STATUSES, createWorkTask, transitionWorkTask, normalizeWorkQueue };
