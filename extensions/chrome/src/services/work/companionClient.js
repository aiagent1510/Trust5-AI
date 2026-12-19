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


export async function listCompanionProjects(baseUrl, token) {
    const result = await request(baseUrl, token, "/v1/projects");
    return Array.isArray(result.projects) ? result.projects : [];
}

export async function createCompanionProject(baseUrl, token, project) {
    const result = await request(baseUrl, token, "/v1/projects", { method: "POST", body: JSON.stringify(project) });
    return result.project || null;
}

export async function getCompanionProject(baseUrl, token, projectId) {
    const result = await request(baseUrl, token, "/v1/projects/" + encodeURIComponent(projectId));
    return result.project || null;
}

export async function updateCompanionProject(baseUrl, token, projectId, patch) {
    const result = await request(baseUrl, token, "/v1/projects/" + encodeURIComponent(projectId), { method: "POST", body: JSON.stringify(patch) });
    return result.project || null;
}

export async function addCompanionProjectEvent(baseUrl, token, projectId, event) {
    const result = await request(baseUrl, token, "/v1/projects/" + encodeURIComponent(projectId) + "/events", { method: "POST", body: JSON.stringify(event) });
    return result.event || null;
}


export async function runCompanionAgUiAgent(endpoint, input, options = {}) {
    const [baseUrl, pairingToken] = await Promise.all([
        storageManager.getValue(C.Preferences, "companionBaseUrl"),
        storageManager.getValue(C.ApiKeys, "companion_token").then((value) => value || storageManager.getValue(C.ApiKeys, "companion")),
    ]);
    if (!pairingToken) throw new Error("Pair Trust5 with the Windows Companion before running an external agent.");
    const response = await fetch(normalizeBaseUrl(baseUrl || DEFAULT_URL) + "/v1/agents/ag-ui/run", {
        method: "POST",
        headers: { Authorization: "Bearer " + pairingToken, "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify({ endpoint, secretName: options.secretName || "agent_openbot", input }),
        signal: options.signal,
    });
    if (!response.ok) {
        const errorBody = await response.json().catch(() => ({}));
        throw new Error(errorBody.error || ("Companion agent bridge returned HTTP " + response.status));
    }
    const reader = response.body?.getReader?.();
    if (!reader) throw new Error("This browser does not support streaming AG-UI responses.");
    const decoder = new TextDecoder();
    let buffer = "";
    const events = [];
    const emitBlock = (block) => {
        const data = block.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("\n");
        if (!data) return;
        const event = JSON.parse(data);
        if (!event || typeof event.type !== "string") throw new Error("The agent returned an invalid AG-UI event.");
        if (events.length >= 2000) throw new Error("The agent exceeded the 2,000 event limit.");
        events.push(event);
        if (typeof options.onEvent === "function") options.onEvent(event);
    };
    while (true) {
        const part = await reader.read();
        buffer += decoder.decode(part.value || new Uint8Array(), { stream: !part.done });
        let boundary;
        while ((boundary = buffer.search(/\r?\n\r?\n/)) >= 0) {
            const delimiter = buffer.slice(boundary).match(/^\r?\n\r?\n/)[0];
            emitBlock(buffer.slice(0, boundary));
            buffer = buffer.slice(boundary + delimiter.length);
        }
        if (part.done) break;
    }
    if (buffer.trim()) emitBlock(buffer);
    return events;
}

export async function listCompanionAgentAdapters(baseUrl, token) {
    const result = await request(baseUrl, token, "/v1/agents/catalog");
    return Array.isArray(result.agents) ? result.agents : [];
}

export async function runCompanionDiagnostics(baseUrl, token) {
    const result = await request(baseUrl, token, "/v1/diagnostics/run", { method: "POST", body: "{}" });
    return result.report || null;
}

export async function planCompanionRepairs(baseUrl, token, reportId) {
    const result = await request(baseUrl, token, "/v1/repairs/plan", { method: "POST", body: JSON.stringify({ reportId }) });
    return Array.isArray(result.repairs) ? result.repairs : [];
}

export async function applyCompanionRepair(baseUrl, token, repairId, approved = false) {
    const result = await request(baseUrl, token, "/v1/repairs/" + encodeURIComponent(repairId) + "/apply", {
        method: "POST",
        body: JSON.stringify({ approved: approved === true }),
    });
    return result.operation || null;
}

export async function listCompanionRecoveryJournal(baseUrl, token) {
    const result = await request(baseUrl, token, "/v1/recovery/journal");
    return Array.isArray(result.events) ? result.events : [];
}

export async function getCompanionSecret(name) {
    const [baseUrl, token] = await Promise.all([
        storageManager.getValue(C.Preferences, "companionBaseUrl"),
        storageManager.getValue(C.ApiKeys, "companion_token").then((value) => value || storageManager.getValue(C.ApiKeys, "companion")),
    ]);
    if (!token) return null;
    try {
        const result = await request(baseUrl || DEFAULT_URL, token, "/v1/secrets/" + encodeURIComponent(name));
        return typeof result.value === "string" || (result.value && typeof result.value === "object") ? result.value : null;
    } catch (error) {
        if (/HTTP 404|secret_not_found|not_found/.test(error.message)) return null;
        throw error;
    }
}

export async function setCompanionSecret(name, value) {
    const [baseUrl, token] = await Promise.all([
        storageManager.getValue(C.Preferences, "companionBaseUrl"),
        storageManager.getValue(C.ApiKeys, "companion_token").then((value) => value || storageManager.getValue(C.ApiKeys, "companion")),
    ]);
    if (!token) throw new Error("Pair Trust5 with the Windows Companion before saving secrets to the protected vault.");
    return request(baseUrl || DEFAULT_URL, token, "/v1/secrets/" + encodeURIComponent(name), {
        method: "PUT",
        body: JSON.stringify({ value }),
    });
}

export async function deleteCompanionSecret(name) {
    const [baseUrl, token] = await Promise.all([
        storageManager.getValue(C.Preferences, "companionBaseUrl"),
        storageManager.getValue(C.ApiKeys, "companion_token").then((value) => value || storageManager.getValue(C.ApiKeys, "companion")),
    ]);
    if (!token) throw new Error("Pair Trust5 with the Windows Companion before managing protected secrets.");
    return request(baseUrl || DEFAULT_URL, token, "/v1/secrets/" + encodeURIComponent(name), { method: "DELETE" });
}

export async function syncWorkTaskToCompanion(task) {
    const [baseUrl, token] = await Promise.all([
        storageManager.getValue(C.Preferences, "companionBaseUrl"),
        storageManager.getValue(C.ApiKeys, "companion_token").then((value) => value || storageManager.getValue(C.ApiKeys, "companion")),
    ]);
    if (!token) return { paired: false, synced: false };
    const payload = {
        id: task.id,
        instruction: task.instruction,
        priority: task.priority,
        createdAt: task.createdAt,
    };
    const result = await sendCompanionTask(baseUrl || DEFAULT_URL, token, payload);
    return { paired: true, synced: !!result.task, task: result.task };
}

export async function syncCompanionTaskAction(taskId, action) {
    const [baseUrl, token] = await Promise.all([
        storageManager.getValue(C.Preferences, "companionBaseUrl"),
        storageManager.getValue(C.ApiKeys, "companion_token").then((value) => value || storageManager.getValue(C.ApiKeys, "companion")),
    ]);
    if (!token) return { paired: false };
    await controlCompanionTask(baseUrl || DEFAULT_URL, token, taskId, action);
    return { paired: true };
}

export { DEFAULT_URL };
