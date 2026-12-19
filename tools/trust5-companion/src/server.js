const http = require("node:http");
const crypto = require("node:crypto");
const defaultStore = require("./store");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");
const updateManager = require("./updateManager");
const networkScannerModule = require("./networkScanner");
const systemInventoryModule = require("./systemInventory");
const desktopActionsModule = require("./desktopActions");
const taskExecutorModule = require("./taskExecutor");
const secretVaultModule = require("./secretVault");
const CURRENT_VERSION = require("../package.json").version;

const MAX_BODY = 16 * 1024;

function loadCompanionConfig(configPath) {
    const file = configPath || path.join(process.env.LOCALAPPDATA || os.homedir(), "Trust5", "companion-config.json");
    try {
        const value = JSON.parse(fs.readFileSync(file, "utf8"));
        if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Trust5 Companion configuration must be a JSON object.");
        return {
            token: typeof value.token === "string" && value.token.length >= 32 ? value.token : "",
            extensionId: typeof value.extensionId === "string" && /^[a-p]{32}$/.test(value.extensionId) ? value.extensionId : "",
        };
    } catch (error) {
        if (error.code === "ENOENT") return {};
        throw error;
    }
}

function authorized(req, token) {
    if (typeof token !== "string" || token.length < 32) return false;
    const header = String(req?.headers?.authorization || "");
    const match = header.match(/^Bearer\s+(.+)$/i);
    if (!match) return false;
    const supplied = Buffer.from(match[1].trim());
    const expected = Buffer.from(token);
    return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
}

function createServer(options = {}) {
    const localConfig = options.config || loadCompanionConfig(options.configPath);
    const token = options.token ?? localConfig.token ?? process.env.TRUST5_COMPANION_TOKEN ?? "";
    const extensionId = options.extensionId ?? localConfig.extensionId ?? process.env.TRUST5_EXTENSION_ID ?? "";
    const store = options.store || defaultStore;
    const updates = options.updateManager || updateManager;
    const network = options.networkScanner || networkScannerModule.createNetworkScanner();
    const systemInventory = options.systemInventory || systemInventoryModule;
    const desktopActions = options.desktopActions || desktopActionsModule.createDesktopActions();
    const secretVault = options.secretVault || secretVaultModule.createSecretVault();
    const taskExecutor = options.taskExecutor || taskExecutorModule.createTaskExecutor({ store, actions: desktopActions });
    const autoExecuteTasks = options.autoExecuteTasks === true;
    const maxBody = Number.isInteger(options.maxBody) ? options.maxBody : MAX_BODY;

    function send(res, status, body, origin = "") {
        const headers = {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
            "vary": "Origin",
        };
        if (origin && extensionId && origin === "chrome-extension://" + extensionId) {
            headers["access-control-allow-origin"] = origin;
            headers["access-control-allow-methods"] = "GET, POST, DELETE, OPTIONS";
            headers["access-control-allow-headers"] = "Authorization, Content-Type";
        }
        res.writeHead(status, headers);
        res.end(status === 204 ? undefined : JSON.stringify(body));
    }

    async function readBody(req) {
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
            size += chunk.length;
            if (size > maxBody) {
                const error = new Error("Request body too large.");
                error.statusCode = 413;
                throw error;
            }
            chunks.push(chunk);
        }
        if (!chunks.length) return {};
        try {
            return JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch (_) {
            const error = new Error("Malformed JSON request body.");
            error.statusCode = 400;
            throw error;
        }
    }

    const server = http.createServer(async (req, res) => {
        const origin = req.headers.origin || "";
        const requestPath = String(req.url || "").split("?")[0];
        const requestedChannel = new URL(req.url || "/", "http://127.0.0.1").searchParams.get("channel") === "beta" ? "beta" : "stable";
        try {
            if (origin && (!extensionId || origin !== "chrome-extension://" + extensionId)) {
                return send(res, 403, { error: "origin_not_allowed" }, origin);
            }
            if (req.method === "OPTIONS") return send(res, 204, {}, origin);

            if (req.method === "GET" && requestPath === "/v1/health") {
                const tasks = await store.listTasks();
                const queue = { queued: 0, paused: 0, running: 0, failed: 0 };
                tasks.forEach((task) => {
                    if (Object.prototype.hasOwnProperty.call(queue, task.status)) queue[task.status] += 1;
                });
                return send(res, 200, {
                    ok: true,
                    service: "trust5-companion",
                    version: CURRENT_VERSION,
                    runtime: process.platform,
                    authenticated: token.length >= 32,
                    queue,
                    capabilities: ["persistent-queue", "task-control", "stop-all", "task-executor", "desktop-actions", "desktop-action-plans", "dpapi-secrets", "system-scan", "network-scan", "self-update"],
                }, origin);
            }

            if (!authorized(req, token)) return send(res, 401, { error: "unauthorized" }, origin);

            if (req.method === "GET" && requestPath === "/v1/tasks") {
                return send(res, 200, { tasks: await store.listTasks() }, origin);
            }
            if (req.method === "POST" && requestPath === "/v1/tasks") {
                const task = await store.addTask(await readBody(req));
                if (autoExecuteTasks) taskExecutor.runOnce().catch(() => {});
                return send(res, 202, { task }, origin);
            }
            if (req.method === "GET" && requestPath === "/v1/desktop/actions") {
                return send(res, 200, { actions: desktopActions.catalog() }, origin);
            }
            if (req.method === "POST" && requestPath === "/v1/desktop/actions") {
                const result = await desktopActions.execute(await readBody(req));
                return send(res, 200, { ok: true, result }, origin);
            }
            const secretMatch = requestPath.match(/^\/v1\/secrets\/([a-z0-9][a-z0-9_.-]{0,63})$/);
            if (req.method === "GET" && requestPath === "/v1/secrets") {
                return send(res, 200, { secrets: await secretVault.list() }, origin);
            }
            if (req.method === "PUT" && secretMatch) {
                const name = decodeURIComponent(secretMatch[1]);
                const body = await readBody(req);
                await secretVault.set(name, body.value);
                return send(res, 200, { ok: true, name }, origin);
            }
            if (req.method === "GET" && secretMatch) {
                const name = decodeURIComponent(secretMatch[1]);
                const value = await secretVault.get(name);
                if (value === null) return send(res, 404, { error: "secret_not_found" }, origin);
                return send(res, 200, { name, value }, origin);
            }
            if (req.method === "DELETE" && secretMatch) {
                const name = decodeURIComponent(secretMatch[1]);
                return send(res, 200, await secretVault.remove(name), origin);
            }
            if (req.method === "POST" && requestPath === "/v1/stop-all") {
                return send(res, 200, { paused: await store.stopAll() }, origin);
            }
            if (req.method === "GET" && requestPath === "/v1/system/scan") {
                const cpus = os.cpus();
                const storage = await systemInventory.scanStorage();
                const report = { scannedAt: new Date().toISOString(), computer: os.hostname(), platform: process.platform, release: os.release(), architecture: os.arch(), uptimeSeconds: Math.floor(os.uptime()), cpu: { model: cpus[0]?.model || "Unknown", logicalCores: cpus.length, loadAverage: os.loadavg() }, memory: { totalBytes: os.totalmem(), freeBytes: os.freemem(), usedBytes: os.totalmem() - os.freemem() }, storage, node: process.version, companion: { version: CURRENT_VERSION, pid: process.pid }, networkInterfaces: Object.entries(os.networkInterfaces()).flatMap(([name, entries]) => (entries || []).filter((entry) => !entry.internal).map((entry) => ({ name, family: entry.family, address: entry.address, netmask: entry.netmask }))) };
                return send(res,  200, { report }, origin);
            }
            if (req.method === "GET" && requestPath === "/v1/network/hosts") {
                return send(res, 200, { hosts: await network.list() }, origin);
            }
            if (req.method === "POST" && requestPath === "/v1/network/hosts") {
                const body = await readBody(req);
                return send(res, 201, await network.pair(body.alias), origin);
            }
            const hostMatch = requestPath.match(/^\/v1\/network\/hosts\/([^/]+)$/);
            if (req.method === "DELETE" && hostMatch) {
                return send(res, 200, await network.unpair(decodeURIComponent(hostMatch[1])), origin);
            }
            if (req.method === "POST" && requestPath === "/v1/network/scan") {
                return send(res, 200, { scannedAt: new Date().toISOString(), hosts: await network.scan() }, origin);
            }
            if (req.method === "GET" && requestPath === "/v1/updates/status") {
                const statusFile = path.join(process.env.LOCALAPPDATA || os.homedir(), "Trust5", "update-status.json");
                try { return send(res, 200, { status: JSON.parse(fs.readFileSync(statusFile, "utf8")) }, origin); }
                catch (error) { if (error.code === "ENOENT") return send(res, 200, { status: { state: "idle", message: "No update has been run." } }, origin); throw error; }
            }
            if (req.method === "GET" && requestPath === "/v1/updates/check") {
                const channel = requestedChannel;
                return send(res, 200, await updates.checkForUpdate({ currentVersion: CURRENT_VERSION, channel }), origin);
            }
            if (req.method === "POST" && requestPath === "/v1/updates/install") {
                if (process.platform !== "win32") return send(res, 501, { error: "windows_only" }, origin);
                const channel = requestedChannel;
                const result = await updates.checkForUpdate({ currentVersion: CURRENT_VERSION, channel });
                if (!result.updateAvailable) return send(res, 409, { error: "no_update_available" }, origin);
                const installRoot = process.env.TRUST5_INSTALL_ROOT || path.resolve(__dirname, "..");
                const scriptPath = path.resolve(__dirname, "..", "Update-Trust5.ps1");
                const started = updates.startInstaller(result.update, installRoot, scriptPath);
                return send(res, 202, { accepted: true, pid: started.pid, version: result.update.version }, origin);
            }

            const actionMatch = requestPath.match(/^\/v1\/tasks\/([^/]+)\/action$/);
            if (req.method === "POST" && actionMatch) {
                const body = await readBody(req);
                const action = body && typeof body === "object" && Array.isArray(body.steps)
                    ? desktopActionsModule.validatePlan(body)
                    : desktopActionsModule.validateAction(body);
                if (typeof store.attachTaskAction !== "function") {
                    return send(res, 501, { error: "task_actions_unavailable" }, origin);
                }
                const task = await store.attachTaskAction(decodeURIComponent(actionMatch[1]), action);
                if (!task) return send(res, 404, { error: "task_not_found" }, origin);
                if (autoExecuteTasks && task.status === "queued") taskExecutor.runOnce().catch(() => {});
                return send(res, 200, { task }, origin);
            }
            const match = requestPath.match(/^\/v1\/tasks\/([^/]+)\/(pause|resume|cancel)$/);
            if (req.method === "POST" && match) {
                const task = await store.changeTask(decodeURIComponent(match[1]), match[2]);
                return task
                    ? send(res, 200, { task }, origin)
                    : send(res, 404, { error: "task_not_found" }, origin);
            }
            return send(res, 404, { error: "not_found" }, origin);
        } catch (error) {
            const status = error.statusCode ||
                (error instanceof SyntaxError ? 400 :
                    error.code === "VALIDATION_ERROR" ? 400 :
                    error.code === "CONFLICT" ? 409 :
                    error.code === "WINDOWS_ONLY" ? 501 : 500);
            if (status >= 500 && status !== 501) {
                return send(res, 500, { error: "internal_server_error" }, origin);
            }
            return send(res, status, { error: error.message || "request_failed" }, origin);
        }
    });
    if (options.startWorker === true) {
        taskExecutor.start();
        server.on("close", () => taskExecutor.stop());
    }
    return server;
}

if (require.main === module) {
    const port = Number(process.env.TRUST5_COMPANION_PORT || 43127);
    const host = "127.0.0.1";
    const localConfig = loadCompanionConfig();
    const server = createServer({ config: localConfig, autoExecuteTasks: true, startWorker: true });
    server.listen(port, host, () => {
        const startupToken = process.env.TRUST5_COMPANION_TOKEN || localConfig.token || "";
        if (startupToken.length < 32) {
            console.error("Set TRUST5_COMPANION_TOKEN to a random secret of at least 32 characters.");
        }
        console.log("Trust5 Companion listening on http://" + host + ":" + port);
    });
}

module.exports = { createServer, authorized, loadCompanionConfig };
