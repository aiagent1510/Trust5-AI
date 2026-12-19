import storageManager from "../storage/storageManager";
import { StorageCategoryEnum as C } from "../storage/enums";

const DEFAULT_URL = "http://127.0.0.1:43127";

function normalizeBaseUrl(value) {
    const url = new URL(value || DEFAULT_URL);
    if (!["http:", "https:"].includes(url.protocol)) throw new Error("Companion URL must use HTTP or HTTPS.");
    if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost" && url.hostname !== "[::1]") {
        throw new Error("For security, Trust5 currently connects only to a Companion running on this PC.");
    }
    return url.origin;
}

async function request(baseUrl, token, route, options = {}) {
    if (!token || token.length < 32) throw new Error("Enter the Windows Companion pairing token (at least 32 characters).");
    const response = await fetch(normalizeBaseUrl(baseUrl) + route, {
        ...options,
        headers: {
            Accept: "application/json",
            Authorization: "Bearer " + token,
            ...(options.body ? { "Content-Type": "application/json" } : {}),
            ...options.headers,
        },
        cache: "no-store",
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Companion returned HTTP " + response.status + ".");
    return data;
}

export async function testCompanionConnection(baseUrl, token) {
    const healthResponse = await fetch(normalizeBaseUrl(baseUrl) + "/v1/health", { cache: "no-store" });
    if (!healthResponse.ok) throw new Error("Companion health check failed (HTTP " + healthResponse.status + ").");
    const health = await healthResponse.json();
    const authenticated = await request(baseUrl, token, "/v1/tasks");
    return { health, taskCount: Array.isArray(authenticated.tasks) ? authenticated.tasks.length : 0 };
}

export async function listCompanionTasks(baseUrl, token) {
    const result = await request(baseUrl, token, "/v1/tasks");
    return Array.isArray(result.tasks) ? result.tasks : [];
}

export async function sendCompanionTask(baseUrl, token, task) {
    return request(baseUrl, token, "/v1/tasks", { method: "POST", body: JSON.stringify(task) });
}

export async function controlCompanionTask(baseUrl, token, taskId, action) {
    if (!["pause", "resume", "cancel"].includes(action)) throw new Error("Unsupported Companion task action.");
    return request(baseUrl, token, "/v1/tasks/" + encodeURIComponent(taskId) + "/" + action, { method: "POST" });
}

export async function stopAllCompanionTasks(baseUrl, token) {
    return request(baseUrl, token, "/v1/stop-all", { method: "POST", body: "{}" });
}

async function companionContext() {
    const [baseUrl, primaryToken, legacyToken] = await Promise.all([
        storageManager.getValue(C.Preferences, "companionBaseUrl"),
        storageManager.getValue(C.ApiKeys, "companion_token"),
        storageManager.getValue(C.ApiKeys, "companion"),
    ]);
    return { baseUrl: baseUrl || DEFAULT_URL, token: primaryToken || legacyToken };
}

export async function syncWorkTaskToCompanion(task) {
    const { baseUrl, token } = await companionContext();
    if (!token) return { paired: false, synced: false };
    const payload = {
        id: task.id,
        instruction: task.instruction,
        priority: task.priority,
        createdAt: task.createdAt,
    };
    const result = await sendCompanionTask(baseUrl, token, payload);
    return { paired: true, synced: !!result.task, task: result.task };
}

export async function attachCompanionTaskAction(taskId, action) {
    const { baseUrl, token } = await companionContext();
    if (!token) return { paired: false, attached: false };
    const result = await request(baseUrl, token, "/v1/tasks/" + encodeURIComponent(taskId) + "/action", {
        method: "POST",
        body: JSON.stringify(action),
    });
    return { paired: true, attached: !!result.task, task: result.task };
}

// Send one user-confirmed allowlisted action for a work task. If the task was
// never synced, create it first, then attach the action to the same task ID.
export async function dispatchPlannedDesktopAction(task, action) {
    const { baseUrl, token } = await companionContext();
    if (!token) return { paired: false, dispatched: false };
    const attach = () => request(baseUrl, token, "/v1/tasks/" + encodeURIComponent(task.id) + "/action", {
        method: "POST",
        body: JSON.stringify(action),
    });
    try {
        const result = await attach();
        return { paired: true, dispatched: !!result.task, task: result.task };
    } catch (error) {
        if (!/task_not_found/i.test(String(error.message || ""))) throw error;
    }
    await sendCompanionTask(baseUrl, token, {
        id: task.id,
        instruction: task.instruction,
        priority: task.priority,
        createdAt: task.createdAt,
    });
    const result = await attach();
    return { paired: true, dispatched: !!result.task, task: result.task };
}

export async function syncCompanionTaskAction(taskId, action) {
    const [baseUrl, primaryToken, legacyToken] = await Promise.all([
        storageManager.getValue(C.Preferences, "companionBaseUrl"),
        storageManager.getValue(C.ApiKeys, "companion_token"),
        storageManager.getValue(C.ApiKeys, "companion"),
    ]);
    const token = primaryToken || legacyToken;
    if (!token) return { paired: false };
    await controlCompanionTask(baseUrl || DEFAULT_URL, token, taskId, action);
    return { paired: true };
}

export { DEFAULT_URL };
