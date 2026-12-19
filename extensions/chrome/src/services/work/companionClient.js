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

export async function syncWorkTaskToCompanion(task) {
    const [baseUrl, token] = await Promise.all([
        storageManager.getValue(C.Preferences, "companionBaseUrl"),
        storageManager.getValue(C.ApiKeys, "companion"),
    ]);
    if (!token) return { paired: false, synced: false };
    const payload = {
        id: task.id,
        instruction: task.instruction,
        mode: task.mode === "swarm" ? "swarm" : task.mode === "build" ? "build" : "text",
        projectId: typeof task.projectId === "string" ? task.projectId : "",
        priority: task.priority,
        createdAt: task.createdAt,
    };
    const result = await sendCompanionTask(baseUrl || DEFAULT_URL, token, payload);
    return { paired: true, synced: !!result.task, task: result.task };
}

export async function syncCompanionTaskAction(taskId, action) {
    const [baseUrl, token] = await Promise.all([
        storageManager.getValue(C.Preferences, "companionBaseUrl"),
        storageManager.getValue(C.ApiKeys, "companion"),
    ]);
    if (!token) return { paired: false };
    await controlCompanionTask(baseUrl || DEFAULT_URL, token, taskId, action);
    return { paired: true };
}

export { DEFAULT_URL };


async function getPairedCompanionCredentials() {
    const [baseUrl, token] = await Promise.all([
        storageManager.getValue(C.Preferences, "companionBaseUrl"),
        storageManager.getValue(C.ApiKeys, "companion"),
    ]);
    if (!token) throw new Error("Pair the Windows Companion in Trust5 Settings first.");
    return { baseUrl: baseUrl || DEFAULT_URL, token };
}

export async function getPairedCompanionRuntime() {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const [workerResult, taskResult] = await Promise.all([
        request(baseUrl, token, "/v1/worker/status"),
        request(baseUrl, token, "/v1/tasks"),
    ]);
    return {
        worker: workerResult.worker || null,
        tasks: Array.isArray(taskResult.tasks) ? taskResult.tasks : [],
    };
}

export async function startPairedCompanionWorker() {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    return request(baseUrl, token, "/v1/worker/start", { method: "POST", body: "{}" });
}

export async function stopPairedCompanionWorker() {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    return request(baseUrl, token, "/v1/worker/stop", { method: "POST", body: "{}" });
}

export async function stopAllPairedCompanionTasks() {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    return request(baseUrl, token, "/v1/stop-all", { method: "POST", body: "{}" });
}

export async function listCompanionWorkspaces() {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const result = await request(baseUrl, token, "/v1/workspaces");
    return Array.isArray(result.workspaces) ? result.workspaces : [];
}
export async function listCompanionWorkspaceFiles(workspaceId, relativePath = "") {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const route = "/v1/workspaces/" + encodeURIComponent(workspaceId) + "/files?path=" + encodeURIComponent(relativePath);
    const result = await request(baseUrl, token, route);
    return Array.isArray(result.files) ? result.files : [];
}
export async function readCompanionWorkspaceFile(workspaceId, relativePath) {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const route = "/v1/workspaces/" + encodeURIComponent(workspaceId) + "/file?path=" + encodeURIComponent(relativePath);
    const result = await request(baseUrl, token, route);
    return result.file || null;
}
export async function launchCompanionApp(app) {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    return request(baseUrl, token, "/v1/desktop/launch", { method: "POST", body: JSON.stringify({ app }) });
}

export async function runCompanionMaintenanceCheck(workspaceId, check) {
    if (!["tests", "build", "audit"].includes(check)) throw new Error("Unsupported maintenance check.");
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const result = await request(baseUrl, token, "/v1/maintenance/run", { method: "POST", body: JSON.stringify({ workspaceId, check }) });
    return result.result || null;
}

export async function proposeCompanionWorkspaceChange(workspaceId, relativePath, content) {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const route = "/v1/workspaces/" + encodeURIComponent(workspaceId) + "/proposals";
    const result = await request(baseUrl, token, route, { method: "POST", body: JSON.stringify({ path: relativePath, content }) });
    return result.proposal || null;
}
export async function applyCompanionWorkspaceChange(proposalId) {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const result = await request(baseUrl, token, "/v1/workspace-proposals/" + encodeURIComponent(proposalId) + "/apply", { method: "POST", body: "{}" });
    return result.result || null;
}

export async function applyCompanionWorkspaceChanges(proposalIds) {
    if (!Array.isArray(proposalIds) || proposalIds.length < 2 || proposalIds.length > 10) {
        throw new Error("Choose between 2 and 10 reviewed file changes for a batch.");
    }
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const result = await request(baseUrl, token, "/v1/workspace-proposals/batch/apply", {
        method: "POST",
        body: JSON.stringify({ proposalIds }),
    });
    return result.result || null;
}

export async function rollbackCompanionWorkspaceChange(proposalId) {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const result = await request(baseUrl, token, "/v1/workspace-proposals/" + encodeURIComponent(proposalId) + "/rollback", { method: "POST", body: "{}" });
    return result.result || null;
}
export async function discardCompanionWorkspaceChange(proposalId) {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const result = await request(baseUrl, token, "/v1/workspace-proposals/" + encodeURIComponent(proposalId) + "/discard", { method: "POST", body: "{}" });
    return !!result.discarded;
}

export async function listCompanionWorkspaceProposals() {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const result = await request(baseUrl, token, "/v1/workspace-proposals");
    return Array.isArray(result.proposals) ? result.proposals : [];
}

export async function getCompanionDesktopStatus() {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const result = await request(baseUrl, token, "/v1/desktop/status");
    return result.desktop || { active: false, remainingMs: 0 };
}
export async function startCompanionDesktopSession(durationMs = 600000) {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const result = await request(baseUrl, token, "/v1/desktop/session/start", { method: "POST", body: JSON.stringify({ durationMs }) });
    return result.desktop || null;
}
export async function stopCompanionDesktopSession() {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const result = await request(baseUrl, token, "/v1/desktop/session/stop", { method: "POST", body: "{}" });
    return result.desktop || null;
}
export async function sendCompanionDesktopAction(action) {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const result = await request(baseUrl, token, "/v1/desktop/action", { method: "POST", body: JSON.stringify(action) });
    return result.result || null;
}

export async function getCompanionWorkspaceProposal(proposalId) {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const result = await request(baseUrl, token, "/v1/workspace-proposals/" + encodeURIComponent(proposalId));
    return result.proposal || null;
}


export async function saveCompanionProfileBackup(backup) {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    return request(baseUrl, token, "/v1/profile-backup", {
        method: "PUT",
        body: JSON.stringify({ backup }),
    });
}

export async function loadCompanionProfileBackup() {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    return request(baseUrl, token, "/v1/profile-backup");
}


export async function scanPairedCompanionSystem() {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const result = await request(baseUrl, token, "/v1/system/scan");
    if (!result.scan || result.scan.schemaVersion !== 1) throw new Error("Companion returned an unsupported system scan result.");
    return result.scan;
}

export async function listCompanionNetworkMachines() {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const result = await request(baseUrl, token, "/v1/network/machines");
    return Array.isArray(result.machines) ? result.machines : [];
}
export async function discoverCompanionNetwork(cidr) {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const result = await request(baseUrl, token, "/v1/network/discover", { method: "POST", body: JSON.stringify({ cidr }) });
    return result.discovery;
}
export async function addCompanionSshMachine(machine) {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const result = await request(baseUrl, token, "/v1/network/machines/ssh", { method: "POST", body: JSON.stringify(machine) });
    return result.machine;
}
export async function addCompanionNetworkMachine(machine) {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const result = await request(baseUrl, token, "/v1/network/machines/companion", { method: "POST", body: JSON.stringify(machine) });
    return result.machine;
}
export async function scanCompanionNetworkMachine(id, companionToken = "") {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    return request(baseUrl, token, "/v1/network/machines/" + encodeURIComponent(id) + "/scan", { method: "POST", body: JSON.stringify({ companionToken }) });
}
export async function removeCompanionNetworkMachine(id) {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const result = await request(baseUrl, token, "/v1/network/machines/" + encodeURIComponent(id), { method: "DELETE" });
    return !!result.removed;
}

export async function checkPairedCompanionUpdate() {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const result = await request(baseUrl, token, "/v1/update/check");
    return result.update || null;
}

export async function applyPairedCompanionUpdate() {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const result = await request(baseUrl, token, "/v1/update/apply", { method: "POST", body: "{}" });
    return result.update || null;
}

// Agent-platform APIs: project history, external AG-UI adapters, diagnostics and
// Windows DPAPI-backed secrets. These use the same paired loopback Companion.
export async function listCompanionProjects() {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const result = await request(baseUrl, token, "/v1/projects");
    return Array.isArray(result.projects) ? result.projects : [];
}
export async function createCompanionProject(project) {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const result = await request(baseUrl, token, "/v1/projects", { method: "POST", body: JSON.stringify(project) });
    return result.project || null;
}
export async function getCompanionProject(projectId) {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const result = await request(baseUrl, token, "/v1/projects/" + encodeURIComponent(projectId));
    return result.project || null;
}
export async function updateCompanionProject(projectId, patch) {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const result = await request(baseUrl, token, "/v1/projects/" + encodeURIComponent(projectId), { method: "POST", body: JSON.stringify(patch) });
    return result.project || null;
}
export async function addCompanionProjectEvent(projectId, event) {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const result = await request(baseUrl, token, "/v1/projects/" + encodeURIComponent(projectId) + "/events", { method: "POST", body: JSON.stringify(event) });
    return result.event || null;
}
export async function listCompanionAgentAdapters() {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const result = await request(baseUrl, token, "/v1/agents/catalog");
    return Array.isArray(result.agents) ? result.agents : [];
}
export async function runCompanionAgUiAgent(endpoint, input, options = {}) {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const response = await fetch(normalizeBaseUrl(baseUrl) + "/v1/agents/ag-ui/run", {
        method: "POST",
        headers: { Accept: "text/event-stream", Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint, name: options.name || "External AG-UI agent", secretName: options.secretName || null, input }),
        signal: options.signal,
        cache: "no-store",
    });
    if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "External agent returned HTTP " + response.status + ".");
    }
    const raw = await response.text();
    if (raw.length > 2_000_000) throw new Error("External agent response exceeded the 2 MB limit.");
    const events = [];
    for (const block of raw.split(/\r?\n\r?\n/)) {
        const data = block.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("\n");
        if (!data || data === "[DONE]") continue;
        try { events.push(JSON.parse(data)); } catch (_) { throw new Error("External agent returned malformed AG-UI event data."); }
    }
    return { events, eventCount: events.length, finished: events.some((event) => event.type === "RUN_FINISHED"), failed: events.some((event) => event.type === "RUN_ERROR") };
}
export async function runCompanionDiagnostics() {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const result = await request(baseUrl, token, "/v1/diagnostics/run", { method: "POST", body: "{}" });
    return result.report || null;
}
export async function planCompanionRepairs(reportId) {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const result = await request(baseUrl, token, "/v1/repairs/plan", { method: "POST", body: JSON.stringify({ reportId }) });
    return Array.isArray(result.repairs) ? result.repairs : [];
}
export async function applyCompanionRepair(repairId, approved = false) {
    if (approved !== true) throw new Error("A repair must be explicitly approved before it can run.");
    const { baseUrl, token } = await getPairedCompanionCredentials();
    return request(baseUrl, token, "/v1/repairs/" + encodeURIComponent(repairId) + "/apply", { method: "POST", body: JSON.stringify({ approved: true }) });
}
export async function listCompanionRecoveryJournal() {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const result = await request(baseUrl, token, "/v1/recovery/journal");
    return Array.isArray(result.events) ? result.events : [];
}
export async function getCompanionSecret(name) {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    try {
        const result = await request(baseUrl, token, "/v1/secrets/" + encodeURIComponent(name));
        return result.value ?? null;
    } catch (error) {
        if (/HTTP 404|secret_not_found|not_found/i.test(error.message)) return null;
        throw error;
    }
}
export async function setCompanionSecret(name, value) {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    return request(baseUrl, token, "/v1/secrets/" + encodeURIComponent(name), { method: "PUT", body: JSON.stringify({ value }) });
}
export async function deleteCompanionSecret(name) {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    return request(baseUrl, token, "/v1/secrets/" + encodeURIComponent(name), { method: "DELETE" });
}

export async function dispatchPlannedDesktopAction(task, plan) {
    const { baseUrl, token } = await getPairedCompanionCredentials();
    const result = await request(baseUrl, token, "/v1/desktop/actions", {
        method: "POST",
        body: JSON.stringify(plan),
    });
    return { paired: true, dispatched: true, taskId: task?.id || "", result: result.result || null };
}
