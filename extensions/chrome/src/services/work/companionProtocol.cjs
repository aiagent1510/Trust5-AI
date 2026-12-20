function createTaskId() {
    const cryptoApi = globalThis.crypto;
    if (!cryptoApi || typeof cryptoApi.randomUUID !== "function") throw new Error("A secure random ID generator is unavailable in this environment.");
    return "work_" + cryptoApi.randomUUID();
}

function createPlatformRequest(path, method = "GET", body) {
    if (path === "/updates/install" && method === "POST") {
        if (body?.channel !== "stable" && body?.channel !== "beta") throw new Error("Choose a valid Trust5 update channel.");
        return { route: "/v1/updates/install", method, kind: "updateInstall", body: { channel: body.channel } };
    }
    if (path === "/health" && method === "GET") return { route: "/v1/health", method, kind: "health" };
    if (path === "/profile-backup" && method === "GET") return { route: "/v1/profile-backup", method, kind: "profileBackup" };
    if (path === "/profile-backup" && method === "PUT") return { route: "/v1/profile-backup", method, kind: "profileBackup", body: body || {} };
    if (path === "/tasks" && method === "GET") return { route: "/v1/tasks", method, kind: "tasks" };
    if (path === "/workspace/status" && method === "GET") return { route: "/v1/workspaces", method, kind: "workspaces" };
    if (path === "/workspace/proposals" && method === "GET") return { route: "/v1/workspace-proposals", method, kind: "proposals" };
    if (path === "/workspace/proposals/batch/apply" && method === "POST") {
        if (!Array.isArray(body?.proposalIds) || body.proposalIds.length < 2 || body.proposalIds.length > 10 || body.proposalIds.some((id) => typeof id !== "string")) throw new Error("Select between two and ten reviewed proposals.");
        return { route: "/v1/workspace-proposals/batch/apply", method, kind: "batchApply", body: { proposalIds: body.proposalIds } };
    }
    if (path === "/workspace/check" && method === "POST") return { route: "/v1/maintenance/run", method, kind: "maintenance", body: { workspaceId: body?.workspaceId || "", check: body?.check || "" } };
    if (path.startsWith("/workspace/files?") && method === "GET") {
        const query = new URLSearchParams(path.split("?")[1]);
        const id = query.get("workspaceId") || "";
        if (!id) throw new Error("Choose an authorized workspace before browsing its files.");
        const relative = query.get("path") || "";
        return { route: "/v1/workspaces/" + encodeURIComponent(id) + "/files?path=" + encodeURIComponent(relative), method, kind: "files" };
    }
    if (path.startsWith("/workspace/file?") && method === "GET") {
        const query = new URLSearchParams(path.split("?")[1]);
        const id = query.get("workspaceId") || "";
        if (!id) throw new Error("Choose an authorized workspace before opening a file.");
        return { route: "/v1/workspaces/" + encodeURIComponent(id) + "/file?path=" + encodeURIComponent(query.get("path") || ""), method, kind: "file" };
    }
    if (path === "/workspace/proposals" && method === "POST") {
        if (!body?.workspaceId) throw new Error("Choose an authorized workspace before staging changes.");
        return { route: "/v1/workspaces/" + encodeURIComponent(body.workspaceId) + "/proposals", method, kind: "proposal", body: { path: body.path, content: body.content, ...(body.newFile === true ? { newFile: true } : {}) } };
    }
    const proposalAction = /^\/workspace\/proposals\/([^/]+)(?:\/(approve|reject|rollback))?$/.exec(path);
    if (proposalAction && method === "GET" && !proposalAction[2]) return { route: "/v1/workspace-proposals/" + encodeURIComponent(decodeURIComponent(proposalAction[1])), method, kind: "proposal" };
    if (proposalAction && method === "POST" && proposalAction[2]) {
        const action = { approve: "apply", reject: "discard", rollback: "rollback" }[proposalAction[2]];
        return { route: "/v1/workspace-proposals/" + encodeURIComponent(decodeURIComponent(proposalAction[1])) + "/" + action, method, kind: "proposalAction", body: {} };
    }
    if (path === "/desktop/status" && method === "GET") return { route: "/v1/desktop/status", method, kind: "desktop" };
    if (path === "/desktop/session/start" && method === "POST") return { route: "/v1/desktop/session/start", method, kind: "desktop", body: body || {} };
    if (path === "/desktop/session/stop" && method === "POST") return { route: "/v1/desktop/session/stop", method, kind: "desktop", body: body || {} };
    if (path === "/desktop/action" && method === "POST") return { route: "/v1/desktop/action", method, kind: "desktopAction", body: body || {} };
    if (path === "/worker/status" && method === "GET") return { route: "/v1/worker/status", method, kind: "worker" };
    if (["/worker/start", "/worker/stop"].includes(path) && method === "POST") return { route: "/v1" + path, method, kind: "worker", body: body || {} };
    if (path === "/tasks" && method === "POST") {
        const instruction = typeof body?.instruction === "string" ? body.instruction : "";
        const mode = body?.mode === "team" || body?.mode === "swarm" ? "swarm" : body?.mode === "build" ? "build" : "text";
        return { route: "/v1/tasks", method, kind: "task", body: { id: createTaskId(), instruction, priority: body?.priority, mode, projectId: body?.projectId || "" } };
    }
    const taskAction = /^\/tasks\/([^/]+)\/(pause|resume|stop|retry)$/.exec(path);
    if (taskAction && method === "POST") {
        const action = taskAction[2] === "stop" ? "cancel" : taskAction[2];
        return { route: "/v1/tasks/" + encodeURIComponent(decodeURIComponent(taskAction[1])) + "/" + action, method, kind: "task" };
    }
    if (path === "/profile-sync") throw new Error("The Platform Companion uses its separate encrypted profile-backup feature; legacy encrypted snapshot sync is not available in this mode.");
    if (path.startsWith("/workspace")) throw new Error("Workspace review for the Platform Companion is being connected separately. Switch to Legacy Companion for its single-file workspace controls.");
    throw new Error("This endpoint is not supported by the selected Platform Companion.");
}

function normalizePlatformResponse(request, data) {
    if (request.kind === "updateInstall" || request.kind === "desktopAction") return data.result || data;
    if (request.kind === "desktop") return data.desktop || { active: false, remainingMs: 0 };
    if (request.kind === "health") {
        const capabilities = Array.isArray(data.capabilities) ? data.capabilities : [];
        return {
            ok: Boolean(data.ok),
            version: typeof data.version === "string" ? data.version : "",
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
    if (request.kind === "profileBackup") return data;
    if (request.kind === "workspaces") {
        const workspaces = Array.isArray(data.workspaces) ? data.workspaces : [];
        return { enabled: workspaces.length > 0, fileCount: 0, platformCompanion: true, workspaces };
    }
    if (request.kind === "files") return Array.isArray(data.files) ? data.files : [];
    if (request.kind === "file") return data.file || data;
    if (request.kind === "proposals") return (Array.isArray(data.proposals) ? data.proposals : []).map((item) => ({ ...item, status: item.status === "applied" ? "approved" : item.status, updatedAt: item.updatedAt || item.appliedAt || item.rolledBackAt || item.createdAt, reason: item.reason || "Platform proposal" }));
    if (request.kind === "proposal") {
        const item = data.proposal || data;
        const status = item.status === "applied" ? "approved" : item.status;
        return { ...item, status, path: item.path || item.relativePath, reason: item.reason || "Platform proposal", updatedAt: item.updatedAt || item.createdAt || item.appliedAt || item.rolledBackAt, baseSha256: item.baseSha256 || item.originalHash, proposedSha256: item.proposedSha256 || item.proposedHash, originalContent: item.originalContent || item.beforePreview || "", proposedContent: item.proposedContent || item.afterPreview || "" };
    }
    if (request.kind === "proposalAction" || request.kind === "maintenance" || request.kind === "batchApply") return data.result || data;
    return data;
}

module.exports = { createPlatformRequest, normalizePlatformResponse };
