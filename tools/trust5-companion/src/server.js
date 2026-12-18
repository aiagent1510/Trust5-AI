const http = require("node:http");
const crypto = require("node:crypto");
const fsSync = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { listTasks, addTask, changeTask, stopAll, claimNextTask, releaseClaimedTask, checkpointTask, finishTask, failTask, recoverInterruptedTasks } = require("./store");
const { getWorkerConfig, executeTextTask, createTaskWorker } = require("./worker");
const { getWorkspaces, listWorkspaceFiles, readWorkspaceFile, launchApprovedApp, runWorkspaceCheck } = require("./workspace");
const { createWorkspaceChangeManager } = require("./workspaceChanges");
const { createDesktopController } = require("./desktopControl");
const { createProfileVault } = require("./profileVault");
const { createPortableVault } = require("./portableVault.cjs");
const HOST = "127.0.0.1";
const PORT = Number(process.env.TRUST5_COMPANION_PORT || 43127);
const TOKEN = process.env.TRUST5_COMPANION_TOKEN || "";
const EXTENSION_ID = process.env.TRUST5_EXTENSION_ID || "";
const MAX_BODY = 16 * 1024;
const MAX_WORKSPACE_CHANGE_BODY = 1024 * 1024 + 12000;
const DATA_DIR = process.env.TRUST5_DATA_DIR || path.join(os.homedir(), ".trust5-companion");
function readProviderSettings(filePath = path.join(DATA_DIR, "provider.json")) {
    try { const value = JSON.parse(fsSync.readFileSync(filePath, "utf8")); return value && typeof value === "object" ? value : null; }
    catch (error) { if (error.code === "ENOENT") return null; throw codedError("Provider settings file is unreadable; it was not overwritten.", "CONFIG_READ_FAILED"); }
}
async function writeProviderSettings(value, filePath = path.join(DATA_DIR, "provider.json")) {
    await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
    const temp = filePath + ".tmp";
    await fs.writeFile(temp, JSON.stringify({ baseUrl: value.baseUrl, model: value.model, keyless: !!value.keyless, updatedAt: new Date().toISOString() }, null, 2), { mode: 0o600 });
    await fs.rename(temp, filePath);
}
function validateProviderConfig(baseUrl, model, keyless = false) {
    let url;
    try { url = new URL(String(baseUrl || "")); } catch { throw codedError("Provider URL must be a valid HTTP(S) address.", "VALIDATION_ERROR"); }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw codedError("Provider URL must be HTTP(S) and must not contain credentials.", "VALIDATION_ERROR");
    const host = url.hostname.toLowerCase().replace(/^\\[|\\]$/g, "");
    const privateHost = host === "localhost" || host.endsWith(".local") || host === "::1" || /^127\\./.test(host) || /^10\\./.test(host) || /^192\\.168\\./.test(host) || /^172\\.(1[6-9]|2\\d|3[01])\\./.test(host) || /^169\\.254\\./.test(host) || /^(fc|fd|fe80:)/.test(host);
    if (url.protocol === "http:" && !privateHost) throw codedError("Use HTTPS for public provider endpoints; HTTP is allowed only for local/private network model servers.", "VALIDATION_ERROR");
    const name = String(model || "").trim().slice(0, 200);
    if (!name) throw codedError("Enter an exact model ID.", "VALIDATION_ERROR");
    return { baseUrl: url.origin + url.pathname.replace(/\\/$/, ""), model: name, keyless: !!keyless };
}
function codedError(message, code) { const error = new Error(message); error.code = code; return error; }
function send(res, status, body, origin = "", extensionId = EXTENSION_ID) {
    const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "vary": "Origin" };
    if (origin && extensionId && origin === "chrome-extension://" + extensionId) {
        headers["access-control-allow-origin"] = origin;
        headers["access-control-allow-methods"] = "GET, POST, PUT, OPTIONS";
        headers["access-control-allow-headers"] = "Authorization, Content-Type";
    }
    res.writeHead(status, headers);
    res.end(status === 204 ? undefined : JSON.stringify(body));
}
function authorized(req, token = TOKEN) {
    if (!token || token.length < 32) return false;
    const match = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || "");
    if (!match) return false;
    const supplied = Buffer.from(match[1]); const expected = Buffer.from(token);
    return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
}
async function bodyJson(req, maxBytes = MAX_BODY) {
    let raw = "";
    for await (const chunk of req) {
        raw += chunk;
        if (Buffer.byteLength(raw, "utf8") > maxBytes) throw codedError("Request body too large.", "BODY_TOO_LARGE");
    }
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw codedError("Request body must be a JSON object.", "VALIDATION_ERROR");
    return parsed;
}
function createServer(options = {}) {
    const token = options.token ?? TOKEN;
    const extensionId = options.extensionId ?? EXTENSION_ID;
    const store = options.store || { listTasks, addTask, changeTask, stopAll, claimNextTask, releaseClaimedTask, checkpointTask, finishTask, failTask, recoverInterruptedTasks };
    const providerConfigFile = options.providerConfigFile || path.join(DATA_DIR, "provider.json");
    const envProvider = getWorkerConfig();
    let providerSettings = options.initialProvider || readProviderSettings(providerConfigFile) || (envProvider ? { baseUrl: envProvider.baseUrl, model: envProvider.model, keyless: false } : null);
    let providerSecret = "";
    let vaultPassphrase = options.vaultPassphrase || process.env.TRUST5_PORTABLE_VAULT_PASSPHRASE || "";
    const portableVault = options.portableVault || createPortableVault({ filePath: options.providerVaultFile || path.join(DATA_DIR, "provider.vault.json"), passphrase: vaultPassphrase });
    if (vaultPassphrase) portableVault.setPassphrase(vaultPassphrase);
    const providerReady = (async () => {
        if (!vaultPassphrase) return;
        const saved = await portableVault.read();
        providerSecret = saved.apiKey || "";
        if (saved.baseUrl && saved.model) providerSettings = { baseUrl: saved.baseUrl, model: saved.model, keyless: !!saved.keyless };
    })().catch((error) => { console.warn("[Trust5 Companion] Portable vault was not unlocked at startup:", error.message); vaultPassphrase = ""; portableVault.setPassphrase(""); });
    const getConfig = options.workerConfig || (() => {
        if (providerSettings?.baseUrl && providerSettings?.model) {
            const local = /^(https?:\/\/)?(127\.0\.0\.1|localhost|\[::1\])(?::|\/)/i.test(providerSettings.baseUrl);
            const apiKey = providerSecret || process.env.TRUST5_AI_API_KEY || (local ? "ollama" : "");
            return apiKey || local || providerSettings.keyless ? { ...providerSettings, apiKey } : null;
        }
        const environmentConfig = getWorkerConfig();
        if (!environmentConfig) return null;
        const environmentLocal = /^(https?:\/\/)?(127\.0\.0\.1|localhost|\[::1\])(?::|\/)/i.test(environmentConfig.baseUrl);
        return environmentConfig.apiKey || environmentLocal ? environmentConfig : null;
    });
    const workspaceOptions = { roots: options.workspaceRoots };
    const launchApp = options.launchApp || launchApprovedApp;
    const workspaceChanges = options.workspaceChanges || createWorkspaceChangeManager(options.workspaceChangeOptions);
    const desktop = options.desktop || createDesktopController(options.desktopOptions);
    const profileVault = options.profileVault || createProfileVault(options.profileVaultOptions);
    const agentToolHandler = options.agentToolHandler || (async (name, args = {}) => {
        if (name === "list_workspaces") {
            const roots = await getWorkspaces(workspaceOptions);
            return roots.map(({ id, name }) => ({ id, name }));
        }
        if (name === "read_file") {
            const file = await readWorkspaceFile(await getWorkspaces(workspaceOptions), String(args.workspaceId || ""), String(args.path || ""));
            if (file.content.length > 40000) return { ...file, originalLength: file.content.length, content: file.content.slice(0, 40000), truncated: true };
            return file;
        }
        if (name === "propose_edit") {
            return workspaceChanges.propose(await getWorkspaces(workspaceOptions), String(args.workspaceId || ""), String(args.path || ""), args.content);
        }
        if (name === "run_check") {
            return runWorkspaceCheck(await getWorkspaces(workspaceOptions), String(args.workspaceId || ""), String(args.check || ""));
        }
        if (name === "desktop_action") return desktop.perform(args);
        if (name === "launch_approved_app") return launchApp(String(args.app || ""));
        throw codedError("This task worker tool is not available.", "FORBIDDEN");
    });
    const worker = options.worker || createTaskWorker({
        store,
        workerConfig: getConfig,
        executeTask: options.executeTask,
        agentToolHandler,
        pollMs: options.pollMs
    });
    const server = http.createServer(async (req, res) => {
        const origin = req.headers.origin || "";
        const allowedOrigin = extensionId && origin === "chrome-extension://" + extensionId;
        try {
            if (origin && !allowedOrigin) return send(res, 403, { error: "origin_not_allowed" });
            if (req.method === "OPTIONS") {
                if (!allowedOrigin) return send(res, 403, { error: "origin_not_allowed" });
                return send(res, 204, {}, origin, extensionId);
            }
            if (req.url === "/v1/health" && req.method === "GET") {
                const tasks = await store.listTasks();
                const queue = { queued: 0, paused: 0, running: 0, failed: 0 };
                tasks.forEach((task) => { if (Object.prototype.hasOwnProperty.call(queue, task.status)) queue[task.status]++; });
                let configured = false;
                try { configured = !!getConfig(); } catch {}
                return send(res, 200, { ok: true, service: "trust5-companion", version: "0.2.1", runtime: process.platform, authenticated: !!token, queue,
                    capabilities: ["persistent-queue", "task-control", "stop-all", "openai-compatible-text-worker", "specialist-swarm", "tool-enabled-task-worker", "scoped-workspace-read", "staged-workspace-edit-proposals", "allowlisted-app-launch", "scoped-desktop-control-session", "desktop-screenshot", "project-maintenance-checks", "encrypted-profile-backup-dpapi"],
                    taskExecution: "openai-compatible-text-only", alwaysOnWorker: false, worker: { ...worker.status(), configured } }, origin, extensionId);
            }
            if (!authorized(req, token)) return send(res, 401, { error: "unauthorized" }, origin, extensionId);
            if (req.url === "/v1/profile-backup" && req.method === "GET") {
                return send(res, 200, { backup: await profileVault.read(), status: await profileVault.status() }, origin, extensionId);
            }
            if (req.url === "/v1/profile-backup" && req.method === "PUT") {
                const body = await bodyJson(req, 50 * 1024 * 1024 + 4096);
                const result = await profileVault.write(body.backup);
                return send(res, 200, { result }, origin, extensionId);
            }
            if (req.url === "/v1/tasks" && req.method === "GET") return send(res, 200, { tasks: await store.listTasks() }, origin, extensionId);
            if (req.url === "/v1/tasks" && req.method === "POST") return send(res, 202, { task: await store.addTask(await bodyJson(req)) }, origin, extensionId);
            if (req.method === "GET" && req.url === "/v1/workspaces") {
                const workspaces = await getWorkspaces(workspaceOptions);
                return send(res, 200, { workspaces: workspaces.map(({ id, name }) => ({ id, name })) }, origin, extensionId);
            }
            const workspaceFilesMatch = new RegExp("^/v1/workspaces/([^/]+)/files$").exec(req.url.split("?")[0]);
            if (req.method === "GET" && workspaceFilesMatch) {
                const query = new URL(req.url, "http://127.0.0.1").searchParams;
                const workspaces = await getWorkspaces(workspaceOptions);
                const files = await listWorkspaceFiles(workspaces, decodeURIComponent(workspaceFilesMatch[1]), query.get("path") || "");
                return send(res, 200, { files }, origin, extensionId);
            }
            const workspaceFileMatch = new RegExp("^/v1/workspaces/([^/]+)/file$").exec(req.url.split("?")[0]);
            if (req.method === "GET" && workspaceFileMatch) {
                const query = new URL(req.url, "http://127.0.0.1").searchParams;
                const workspaces = await getWorkspaces(workspaceOptions);
                const file = await readWorkspaceFile(workspaces, decodeURIComponent(workspaceFileMatch[1]), query.get("path") || "");
                return send(res, 200, { file }, origin, extensionId);
            }

            if (req.method === "GET" && req.url === "/v1/workspace-proposals") return send(res, 200, { proposals: await workspaceChanges.list() }, origin, extensionId);
            if (req.method === "POST" && req.url === "/v1/workspace-proposals/batch/apply") {
                const body = await bodyJson(req);
                const workspaces = await getWorkspaces(workspaceOptions);
                const result = await workspaceChanges.applyBatch(workspaces, body.proposalIds);
                return send(res, 200, { result }, origin, extensionId);
            }

            const proposalDetailMatch = new RegExp("^/v1/workspace-proposals/([^/]+)$").exec(req.url.split("?")[0]);
            if (req.method === "GET" && proposalDetailMatch) return send(res, 200, { proposal: await workspaceChanges.get(decodeURIComponent(proposalDetailMatch[1])) }, origin, extensionId);
            const proposalMatch = new RegExp("^/v1/workspaces/([^/]+)/proposals$").exec(req.url.split("?")[0]);
            if (req.method === "POST" && proposalMatch) {
                const body = await bodyJson(req, MAX_WORKSPACE_CHANGE_BODY);
                const workspaces = await getWorkspaces(workspaceOptions);
                const proposal = await workspaceChanges.propose(workspaces, decodeURIComponent(proposalMatch[1]), String(body.path || ""), body.content);
                return send(res, 202, { proposal }, origin, extensionId);
            }
            const proposalActionMatch = new RegExp("^/v1/workspace-proposals/([^/]+)/(apply|rollback|discard)$").exec(req.url.split("?")[0]);
            if (req.method === "POST" && proposalActionMatch) {
                const action = proposalActionMatch[2];
                const id = decodeURIComponent(proposalActionMatch[1]);
                if (action === "discard") return send(res, 200, { discarded: await workspaceChanges.discard(id) }, origin, extensionId);
                const workspaces = await getWorkspaces(workspaceOptions);
                const result = action === "apply" ? await workspaceChanges.apply(workspaces, id) : await workspaceChanges.rollback(workspaces, id);
                return send(res, 200, { result }, origin, extensionId);
            }
            if (req.method === "POST" && req.url === "/v1/maintenance/run") {
                const body = await bodyJson(req);
                const workspaces = await getWorkspaces(workspaceOptions);
                const result = await runWorkspaceCheck(workspaces, String(body.workspaceId || ""), String(body.check || ""));
                return send(res, 200, { result }, origin, extensionId);
            }
            if (req.method === "GET" && req.url === "/v1/desktop/status") return send(res, 200, { desktop: desktop.status() }, origin, extensionId);
            if (req.method === "POST" && req.url === "/v1/desktop/session/start") {
                const body = await bodyJson(req);
                return send(res, 202, { desktop: desktop.start(body.durationMs) }, origin, extensionId);
            }
            if (req.method === "POST" && req.url === "/v1/desktop/session/stop") return send(res, 200, { desktop: desktop.stop() }, origin, extensionId);
            if (req.method === "POST" && req.url === "/v1/desktop/action") {
                const body = await bodyJson(req);
                const result = await desktop.perform(body);
                return send(res, 200, { result }, origin, extensionId);
            }
            if (req.method === "POST" && req.url === "/v1/desktop/launch") {
                const body = await bodyJson(req);
                const result = await launchApp(body.app);
                return send(res, 200, result, origin, extensionId);
            }
            if (req.url === "/v1/worker/status" && req.method === "GET") return send(res, 200, { worker: worker.status() }, origin, extensionId);
            if (req.url === "/v1/worker/start" && req.method === "POST") {
                let config;
                try { config = getConfig(); } catch (error) { return send(res, 400, { error: "invalid_worker_config", message: error.message }, origin, extensionId); }
                if (!config) return send(res, 409, { error: "worker_not_configured" }, origin, extensionId);
                return send(res, 202, { worker: worker.start() }, origin, extensionId);
            }
            if (req.url === "/v1/worker/stop" && req.method === "POST") return send(res, 200, { worker: await worker.stop() }, origin, extensionId);
            if (req.url === "/v1/stop-all" && req.method === "POST") {
                await worker.stop();
                desktop.stop();
                return send(res, 200, { paused: await store.stopAll(), worker: worker.status(), desktop: desktop.status() }, origin, extensionId);
            }
            const match = /^\/v1\/tasks\/([^/]+)\/(pause|resume|cancel)$/.exec(req.url);
            if (match && req.method === "POST") {
                const task = await store.changeTask(decodeURIComponent(match[1]), match[2]);
                return task ? send(res, 200, { task }, origin, extensionId) : send(res, 404, { error: "task_not_found" }, origin, extensionId);
            }
            return send(res, 404, { error: "not_found" }, origin, extensionId);
        } catch (error) {
            const status = error instanceof SyntaxError || error.code === "VALIDATION_ERROR" ? 400 : error.code === "BODY_TOO_LARGE" || error.code === "TOO_LARGE" ? 413 : error.code === "CONFLICT" ? 409 : error.code === "FORBIDDEN" ? 403 : error.code === "NOT_FOUND" ? 404 : error.code === "SESSION_REQUIRED" || error.code === "SESSION_STOPPED" || error.code === "CONFLICT" ? 409 : error.code === "UNSUPPORTED" ? 501 : 500;
            if (status === 500) { console.error("[Trust5 Companion] Request failed:", error); return send(res, 500, { error: "internal_server_error" }, origin, extensionId); }
            return send(res, status, { error: error.message || "request_failed" }, origin, extensionId);
        }
    });
    if (typeof store.recoverInterruptedTasks === "function") server.on("listening", () => store.recoverInterruptedTasks().catch((error) => console.error("[Trust5 Companion] Queue recovery failed:", error)));
    const autoStartWorker = options.autoStartWorker === true || (options.autoStartWorker !== false && process.env.TRUST5_AUTO_START_WORKER === "1");
    if (autoStartWorker) server.on("listening", () => {
        try {
            const config = getConfig();
            if (!config) {
                console.warn("[Trust5 Companion] Automatic worker start skipped: configure TRUST5_AI_MODEL and the model endpoint first.");
                return;
            }
            worker.start();
            console.log("[Trust5 Companion] Background task worker auto-started.");
        } catch (error) {
            console.warn("[Trust5 Companion] Automatic worker start failed:", error.message);
        }
    });
    return server;
}
if (require.main === module) {
    if (!TOKEN || TOKEN.length < 32) { console.error("Set TRUST5_COMPANION_TOKEN to a random secret of at least 32 characters."); process.exitCode = 1; }
    else createServer().listen(PORT, HOST, () => console.log("Trust5 Companion listening on http://" + HOST + ":" + PORT));
}
module.exports = { createServer, authorized, bodyJson };
