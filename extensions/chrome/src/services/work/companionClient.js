import storageManager from "../storage/storageManager";
import { StorageCategoryEnum } from "../storage/enums";
import companionPermission from "./companionPermission.cjs";
import companionProtocol from "./companionProtocol.cjs";
const { requestCompanionHostPermission } = companionPermission;
const { createPlatformRequest, normalizePlatformResponse } = companionProtocol;
export { requestCompanionHostPermission };

const DEFAULT_URL = "http://127.0.0.1:3216";

async function connection() {
    const base = await storageManager.getValue(StorageCategoryEnum.Preferences, "companionBaseUrl");
    const url = new URL(base || DEFAULT_URL);
    const host = url.hostname.replace("[", "").replace("]", "");
    if (url.protocol !== "http:" || !["localhost", "127.0.0.1", "::1"].includes(host) || url.username || url.password) {
        throw new Error("The companion address must be an HTTP loopback URL (localhost or 127.0.0.1).");
    }
    const token = await storageManager.getValue(StorageCategoryEnum.ApiKeys, "companion_token");
    if (!token) throw new Error("Pair the companion in Trust5 settings by saving its pairing token.");
    const apiMode = await storageManager.getValue(StorageCategoryEnum.Preferences, "companionApiMode");
    return { base: url.toString().replace(/\/$/, ""), token, apiMode: apiMode === "platform" ? "platform" : "legacy" };
}

async function request(path, { method = "GET", body } = {}) {
    const { base, token, apiMode } = await connection();
    const platformRequest = apiMode === "platform" ? createPlatformRequest(path, method, body) : null;
    const route = platformRequest?.route || path;
    const payload = platformRequest ? platformRequest.body : body;
    let response;
    try {
        response = await fetch(base + route, {
            method,
            headers: { Authorization: "Bearer " + token, ...(payload ? { "Content-Type": "application/json" } : {}) },
            ...(payload ? { body: JSON.stringify(payload) } : {}),
        });
    } catch (error) {
        throw new Error("Cannot reach the local companion. Check that it is running and paired with this extension origin.");
    }
    let data = {};
    try { data = await response.json(); } catch (_) { /* keep an empty response */ }
    if (!response.ok) throw new Error(data.error || "Companion request failed with HTTP " + response.status + ".");
    return platformRequest ? normalizePlatformResponse(platformRequest, data) : data;
}

export const getCompanionHealth = () => request("/health");
export const getCompanionDiagnostics = () => request("/diagnostics");
export const getCompanionProfileSnapshot = () => request("/profile-sync");
export const savePlatformProfileBackup = (backup) => request("/profile-backup", { method: "PUT", body: { backup } });
export const loadPlatformProfileBackup = () => request("/profile-backup");
export const getWorkspaceStatus = () => request("/workspace/status");
export async function listWorkspaceFiles(workspaceId = "") {
    const { apiMode } = await connection();
    if (apiMode !== "platform") return request("/workspace/files");
    if (!workspaceId) throw new Error("Select an authorized project workspace first.");
    const files = [];
    const pending = [{ path: "", depth: 0 }];
    let visited = 0;
    while (pending.length && files.length < 1000 && visited < 100) {
        const current = pending.shift();
        visited += 1;
        const entries = await request("/workspace/files?workspaceId=" + encodeURIComponent(workspaceId) + "&path=" + encodeURIComponent(current.path));
        for (const entry of entries) {
            const relative = current.path ? current.path + "/" + entry.name : entry.name;
            if (entry.type === "directory" && current.depth < 12 && visited + pending.length < 100) pending.push({ path: relative, depth: current.depth + 1 });
            else if (entry.type === "file") files.push(relative);
            if (files.length >= 1000) break;
        }
    }
    return files.sort((a, b) => a.localeCompare(b));
}
export async function readWorkspaceFile(relativePath, workspaceId = "") {
    const { apiMode } = await connection();
    return apiMode === "platform"
        ? request("/workspace/file?workspaceId=" + encodeURIComponent(workspaceId) + "&path=" + encodeURIComponent(relativePath))
        : request("/workspace/file?path=" + encodeURIComponent(relativePath));
}
export const listWorkspaceProposals = () => request("/workspace/proposals");
export const applyWorkspaceProposalBatch = (proposalIds) => {
    if (!Array.isArray(proposalIds) || proposalIds.length < 2 || proposalIds.length > 10) throw new Error("Select between two and ten reviewed proposals.");
    return request("/workspace/proposals/batch/apply", { method: "POST", body: { proposalIds } });
};
export const getWorkspaceProposal = (proposalId) => request("/workspace/proposals/" + encodeURIComponent(proposalId));
export async function createWorkspaceProposal(relativePath, content, reason = "", workspaceId = "", newFile = false) {
    const { apiMode } = await connection();
    if (newFile && apiMode !== "platform") throw new Error("New-file proposals require Platform Companion mode.");
    return request("/workspace/proposals", { method: "POST", body: { path: relativePath, content, reason, ...(apiMode === "platform" ? { workspaceId, ...(newFile ? { newFile: true } : {}) } : {}) } });
}
export const generateWorkspaceProposal = (relativePath, instruction) => request("/workspace/proposals/generate", { method: "POST", body: { path: relativePath, instruction } });
export const runCompanionMaintenanceCheck = (workspaceId, check) => {
    if (!["tests", "build", "audit"].includes(check)) throw new Error("Unsupported project check.");
    return request("/workspace/check", { method: "POST", body: { workspaceId, check } });
};
export const controlWorkspaceProposal = (proposalId, action) => {
    if (!["approve", "reject", "rollback"].includes(action)) throw new Error("Unsupported workspace proposal action.");
    return request("/workspace/proposals/" + encodeURIComponent(proposalId) + "/" + action, { method: "POST" });
};
export const putCompanionProfileSnapshot = (snapshot) => request("/profile-sync", { method: "PUT", body: snapshot });
export const listCompanionTasks = () => request("/tasks");
export const getCompanionWorkerStatus = () => request("/worker/status");
export const startCompanionWorker = () => request("/worker/start", { method: "POST", body: {} });
export const stopCompanionWorker = () => request("/worker/stop", { method: "POST", body: {} });
export const enqueueCompanionTask = (instruction, priority = 2, mode = "focused") => request("/tasks", { method: "POST", body: { instruction, priority, mode } });
export const controlCompanionTask = (taskId, action) => {
    if (!["pause", "resume", "stop"].includes(action)) throw new Error("Unsupported companion task control.");
    return request("/tasks/" + encodeURIComponent(taskId) + "/" + action, { method: "POST" });
};
