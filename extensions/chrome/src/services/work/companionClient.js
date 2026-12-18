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
export const getCompanionProfileSnapshot = () => request("/profile-sync");
export const getWorkspaceStatus = () => request("/workspace/status");
export const listWorkspaceFiles = () => request("/workspace/files");
export const readWorkspaceFile = (relativePath) => request("/workspace/file?path=" + encodeURIComponent(relativePath));
export const listWorkspaceProposals = () => request("/workspace/proposals");
export const getWorkspaceProposal = (proposalId) => request("/workspace/proposals/" + encodeURIComponent(proposalId));
export const createWorkspaceProposal = (relativePath, content, reason = "") => request("/workspace/proposals", { method: "POST", body: { path: relativePath, content, reason } });
export const generateWorkspaceProposal = (relativePath, instruction) => request("/workspace/proposals/generate", { method: "POST", body: { path: relativePath, instruction } });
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
