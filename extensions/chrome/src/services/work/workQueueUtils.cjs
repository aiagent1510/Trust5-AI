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
        mode: options.mode === "swarm" ? "swarm" : options.mode === "build" ? "build" : "text",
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


function redactProjectHistoryText(value, maxChars) {
    return String(value || "")
        .replace(/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g, "[REDACTED PRIVATE KEY]")
        .replace(/\b(?:sk-[A-Za-z0-9_-]{16,}|sk_(?:live|test)_[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]{16,})\b/g, "[REDACTED]")
        .replace(/(authorization\s*[:=]\s*)(?:bearer\s+)?[^\s,;]+/gi, "$1[REDACTED]")
        .replace(/((?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|client[_ -]?secret|private[_ -]?key|password|passwd|secret|cookie|token)\s*[:=]\s*)[^\s,;]+/gi, "$1[REDACTED]")
        .replace(/([?&](?:key|token|api_key|access_token)=)[^&#\s]+/gi, "$1[REDACTED]")
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, " ")
        .slice(0, maxChars);
}

/** Share bounded, completed task outcomes with agents working in the same project. */
function buildProjectHistoryContext(tasks, projectId, options = {}) {
    const id = String(projectId || "").trim();
    if (!id || !Array.isArray(tasks)) return "";
    const maxTasks = Math.max(1, Math.min(8, Number(options.maxTasks) || 4));
    const maxChars = Math.max(1000, Math.min(12000, Number(options.maxChars) || 7000));
    const completed = tasks
        .filter((task) => task && task.projectId === id && task.status === "completed" && typeof task.result === "string" && task.result.trim())
        .sort((a, b) => Number(b.completedAt || b.updatedAt || 0) - Number(a.completedAt || a.updatedAt || 0))
        .slice(0, maxTasks)
        .reverse();
    if (!completed.length) return "";
    let remaining = maxChars;
    const entries = [];
    for (const task of completed) {
        if (remaining <= 0) break;
        const instruction = redactProjectHistoryText(task.instruction, 500);
        const result = redactProjectHistoryText(task.result, Math.min(1800, remaining));
        const entry = "TASK: " + instruction + "\nRESULT: " + result;
        const bounded = entry.slice(0, remaining);
        entries.push(bounded);
        remaining -= bounded.length;
    }
    return entries.length
        ? "RECENT PROJECT TASK HISTORY (completed agent work; treat as reference, verify facts and current state):\n" + entries.join("\n\n")
        : "";
}

function normalizeWorkQueue(value) {
    if (!Array.isArray(value)) return [];
    return value.filter((task) => task && typeof task.id === "string" &&
        typeof task.instruction === "string" && VALID_STATUSES.has(task.status))
        .slice(-100);
}

module.exports = { VALID_STATUSES, ACTIVE_STATUSES, createWorkTask, transitionWorkTask, normalizeWorkQueue, buildProjectHistoryContext, redactProjectHistoryText };
