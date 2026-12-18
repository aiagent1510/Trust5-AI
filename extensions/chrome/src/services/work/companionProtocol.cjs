function createTaskId() {
    const cryptoApi = globalThis.crypto;
    if (!cryptoApi || typeof cryptoApi.randomUUID !== "function") throw new Error("A secure random ID generator is unavailable in this environment.");
    return "work_" + cryptoApi.randomUUID();
}

function createPlatformRequest(path, method = "GET", body) {
    if (path === "/health" && method === "GET") return { route: "/v1/health", method, kind: "health" };
    if (path === "/tasks" && method === "GET") return { route: "/v1/tasks", method, kind: "tasks" };
    if (path === "/worker/status" && method === "GET") return { route: "/v1/worker/status", method, kind: "worker" };
    if (["/worker/start", "/worker/stop"].includes(path) && method === "POST") return { route: "/v1" + path, method, kind: "worker", body: body || {} };
    if (path === "/tasks" && method === "POST") {
        const instruction = typeof body?.instruction === "string" ? body.instruction : "";
        const mode = body?.mode === "team" || body?.mode === "swarm" ? "swarm" : body?.mode === "build" ? "build" : "text";
        return { route: "/v1/tasks", method, kind: "task", body: { id: createTaskId(), instruction, priority: body?.priority, mode, projectId: body?.projectId || "" } };
    }
    const taskAction = /^\/tasks\/([^/]+)\/(pause|resume|stop)$/.exec(path);
    if (taskAction && method === "POST") {
        const action = taskAction[2] === "stop" ? "cancel" : taskAction[2];
        return { route: "/v1/tasks/" + encodeURIComponent(decodeURIComponent(taskAction[1])) + "/" + action, method, kind: "task" };
    }
    if (path === "/profile-sync") throw new Error("The Platform Companion uses its separate encrypted profile-backup feature; legacy encrypted snapshot sync is not available in this mode.");
    if (path.startsWith("/workspace")) throw new Error("Workspace review for the Platform Companion is being connected separately. Switch to Legacy Companion for its single-file workspace controls.");
    throw new Error("This endpoint is not supported by the selected Platform Companion.");
}

function normalizePlatformResponse(request, data) {
    if (request.kind === "health") {
        const capabilities = Array.isArray(data.capabilities) ? data.capabilities : [];
        return {
            ok: Boolean(data.ok),
            executorConfigured: Boolean(data.worker?.configured),
            teamConfigured: capabilities.includes("specialist-swarm"),
            workspaceEnabled: capabilities.includes("scoped-workspace-read"),
            queued: Number(data.queue?.queued) || 0,
            platformCompanion: true,
            worker: data.worker || { running: false },
        };
    }
    if (request.kind === "tasks") return Array.isArray(data.tasks) ? data.tasks : [];
    if (request.kind === "task") return data.task || data;
    if (request.kind === "worker") return data.worker || data;
    return data;
}

module.exports = { createPlatformRequest, normalizePlatformResponse };
