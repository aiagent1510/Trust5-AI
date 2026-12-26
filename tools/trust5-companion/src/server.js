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
const { createDesktopActions } = require("./desktopActions");
const { createDesktopExecutor } = require("./desktopExecutor");
const { createWindowsDesktopDriver } = require("./desktopDriverWindows");
const { createDevicePairing } = require("./devicePairing");
const { createProfileVault } = require("./profileVault");
const { createPortableVault, decryptObject } = require("./portableVault.cjs");
const { createSystemScanner } = require("./systemScan");
const { createNetworkScanner } = require("./networkScanner");
const { createUpdateManager } = require("./updateManager");
const { createSecretVault } = require("./secretVault");
const { createRecoveryJournal } = require("./recoveryJournal.cjs");
const { createRecoveryEngine } = require("./recoveryEngine.cjs");
const { createProjectStore } = require("./projectStore.cjs");
const agentAdapters = require("./agentAdapters.cjs");
const agUiClient = require("./agUiClient.cjs");
const { createWebDataBridge } = require("./webData.cjs");
const COMPANION_VERSION = require("../package.json").version;
const HOST = process.env.TRUST5_COMPANION_BIND || "127.0.0.1";
const PORT = Number(process.env.TRUST5_COMPANION_PORT || 43127);
const TOKEN = process.env.TRUST5_COMPANION_TOKEN || "";
const EXTENSION_ID = process.env.TRUST5_EXTENSION_ID || "";
const MAX_BODY = 16 * 1024;
const MAX_WORKSPACE_CHANGE_BODY = 1024 * 1024 + 12000;
const DATA_DIR = process.env.TRUST5_DATA_DIR || path.join(os.homedir(), ".trust5-companion");
const PAIRING_SECRET_FILE = "pairing-secret.txt";
const EXTENSION_ID_FILE = "extension-id.txt";
const SCANNER_INFO = { connected: true, endpoint: "/v1/system/scan", capabilities: ["read-only-local-system-inventory", "authorised-network-discovery"] };
function isValidExtensionId(value) { return /^[a-p]{32}$/.test(String(value || "")); }
function resolveLocalPairingToken({ token = "", envToken = "", dataDir = DATA_DIR } = {}) {
    if (typeof token === "string" && token.length >= 32) return token;
    if (typeof envToken === "string" && envToken.length >= 32) return envToken;
    const filePath = path.join(dataDir, PAIRING_SECRET_FILE);
    try {
        const saved = fsSync.readFileSync(filePath, "utf8").trim();
        if (saved.length >= 32) return saved;
    } catch (error) {
        if (error.code !== "ENOENT") throw error;
    }
    fsSync.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const generated = crypto.randomBytes(32).toString("hex");
    fsSync.writeFileSync(filePath, generated, { mode: 0o600 });
    return generated;
}
function resolveLocalExtensionId({ extensionId = "", dataDir = DATA_DIR } = {}) {
    // An explicit option or environment value keeps its existing behaviour
    // (tests use short labels); the saved pairing id must be a real Chrome id.
    if (typeof extensionId === "string" && extensionId.trim()) return extensionId.trim();
    try {
        const saved = fsSync.readFileSync(path.join(dataDir, EXTENSION_ID_FILE), "utf8").trim();
        return isValidExtensionId(saved) ? saved : "";
    } catch { return ""; }
}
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
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    const privateHost = host === "localhost" || host.endsWith(".local") || host === "::1" || /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || /^169\.254\./.test(host) || /^(fc|fd|fe80:)/.test(host);
    if (url.protocol === "http:" && !privateHost) throw codedError("Use HTTPS for public provider endpoints; HTTP is allowed only for local/private network model servers.", "VALIDATION_ERROR");
    const name = String(model || "").trim().slice(0, 200);
    if (!name) throw codedError("Enter an exact model ID.", "VALIDATION_ERROR");
    return { baseUrl: url.origin + url.pathname.replace(/\/$/, ""), model: name, keyless: !!keyless };
}
function codedError(message, code) { const error = new Error(message); error.code = code; return error; }
function send(res, status, body, origin = "", extensionId = EXTENSION_ID) {
    const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "vary": "Origin" };
    if (origin && extensionId && origin === "chrome-extension://" + extensionId) {
        headers["access-control-allow-origin"] = origin;
        headers["access-control-allow-methods"] = "GET, POST, PUT, DELETE, OPTIONS";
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
function validatePortableFullBackup(value) {
    if (!value || typeof value !== "object" || Array.isArray(value) || value.tool !== "trust5-full-backup" || value.version !== 1 || !value.config || typeof value.config !== "object" || !Array.isArray(value.config.providers) || !Array.isArray(value.vault)) {
        throw codedError("This is not a supported Trust5 full-profile backup.", "VALIDATION_ERROR");
    }
    if (Buffer.byteLength(JSON.stringify(value), "utf8") > 50 * 1024 * 1024) throw codedError("Portable profile backup exceeds the 50 MB limit.", "BODY_TOO_LARGE");
    return value;
}

function createServer(options = {}) {
    const companionDataDir = options.companionDataDir || DATA_DIR;
    const envToken = options.envToken ?? process.env.TRUST5_COMPANION_TOKEN ?? "";
    const token = resolveLocalPairingToken({ token: options.token ?? "", envToken, dataDir: companionDataDir });
    let extensionId = resolveLocalExtensionId({ extensionId: options.extensionId ?? EXTENSION_ID, dataDir: companionDataDir });
    const store = options.store || { listTasks, addTask, changeTask, stopAll, claimNextTask, releaseClaimedTask, checkpointTask, finishTask, failTask, recoverInterruptedTasks };
    const providerConfigFile = options.providerConfigFile || path.join(DATA_DIR, "provider.json");
    const envProvider = getWorkerConfig();
    let providerSettings = options.initialProvider || readProviderSettings(providerConfigFile) || (envProvider ? { baseUrl: envProvider.baseUrl, model: envProvider.model, keyless: false } : null);
    let providerSecret = "";
    let vaultPassphrase = options.vaultPassphrase || process.env.TRUST5_PORTABLE_VAULT_PASSPHRASE || "";
    const portableVault = options.portableVault || createPortableVault({ filePath: options.providerVaultFile || path.join(DATA_DIR, "provider.vault.json"), passphrase: vaultPassphrase });
    const portableProfileVault = options.portableProfileVault || createPortableVault({ filePath: options.profilePortableVaultFile || path.join(DATA_DIR, "profile.portable.vault.json"), passphrase: vaultPassphrase });
    if (vaultPassphrase) { portableVault.setPassphrase(vaultPassphrase); portableProfileVault.setPassphrase(vaultPassphrase); }
    const providerReady = (async () => {
        if (!vaultPassphrase) return;
        const saved = await portableVault.read();
        providerSecret = saved.apiKey || "";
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
    const desktopActions = options.desktopActions || createDesktopActions({ platform: options.platform, runCommand: options.runDesktopCommand, dataDir: DATA_DIR, homedir: options.homedir });
    const desktopExecutor = options.desktopExecutor || createDesktopExecutor({
        driver: options.desktopDriver || createWindowsDesktopDriver({ platform: options.platform }),
        platform: options.platform,
        filePath: options.desktopExecutorFile || path.join(DATA_DIR, "desktop-executor.json"),
    });
    const devicePairing = options.devicePairing || createDevicePairing({ filePath: options.devicePairingFile || path.join(DATA_DIR, "devices.json") });
    const profileVault = options.profileVault || createProfileVault(options.profileVaultOptions);
    const systemScanner = options.systemScanner || createSystemScanner(options.systemScanOptions);
    const networkScanner = options.networkScanner || createNetworkScanner(options.networkScanOptions);
    const updateManager = options.updateManager || createUpdateManager({ installRoot: path.join(__dirname, ".."), fetch: options.fetch });
    const secretVault = options.secretVault || createSecretVault({ filePath: options.secretVaultFile || path.join(DATA_DIR, "secrets.dpapi") });
    const webData = options.webData || createWebDataBridge();
    const recoveryJournal = options.recoveryJournal || createRecoveryJournal({ filePath: options.recoveryJournalFile || path.join(DATA_DIR, "recovery-journal.json") });
    const projects = options.projectStore || createProjectStore({ filePath: options.projectStoreFile || path.join(DATA_DIR, "projects.dpapi") });
    const recoveryEngine = options.recoveryEngine || createRecoveryEngine({
        checks: [
            { id: "companion-task-store", name: "Companion task store", run: async () => { await store.listTasks(); return { ok: true, detail: "Task store is responding." }; } },
            { id: "paired-network-inventory", name: "Paired network inventory", run: async () => { await networkScanner.listMachines(); return { ok: true, detail: "Paired network inventory is responding." }; } },
            { id: "local-system-inventory", name: "Local system inventory", run: async () => { await systemScanner.scan(); return { ok: true, detail: "Read-only system inventory is responding." }; } },
        ],
        journal: (event) => recoveryJournal.append(event),
    });
    const exitOnUpdate = options.exitOnUpdate ?? (require.main === module);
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
        const requestPath = req.url.split("?")[0];
        const allowedOrigin = extensionId && origin === "chrome-extension://" + extensionId;
        try {
            // Local pairing: a loopback caller with the custom header gets the
            // generated token and teaches the Companion its extension id. No
            // CORS header is returned, so a normal website cannot read it.
            if (req.method === "GET" && requestPath === "/v1/pair") {
                const host = String(req.headers.host || "").toLowerCase();
                const hostName = host.replace(/:\d+$/, "");
                if (!["127.0.0.1", "localhost", "[::1]"].includes(hostName) || String(req.headers["x-trust5-pair"] || "") !== "1") {
                    return send(res, 403, { error: "pair_forbidden" }, "", "");
                }
                const extId = String(req.headers["x-trust5-extension-id"] || "");
                if (isValidExtensionId(extId)) {
                    extensionId = extId;
                    try { fsSync.writeFileSync(path.join(companionDataDir, EXTENSION_ID_FILE), extId, { mode: 0o600 }); } catch {}
                }
                const addr = server.address();
                const port = addr && addr.port ? addr.port : PORT;
                return send(res, 200, { ok: true, service: "trust5-companion", version: COMPANION_VERSION, baseUrl: `http://127.0.0.1:${port}`, token, scanner: SCANNER_INFO, capabilities: SCANNER_INFO.capabilities }, "", extensionId);
            }
            if (origin && !allowedOrigin) return send(res, 403, { error: "origin_not_allowed" });
            if (req.method === "OPTIONS") {
                if (!allowedOrigin) return send(res, 403, { error: "origin_not_allowed" });
                return send(res, 204, {}, origin, extensionId);
            }
            if (req.url === "/v1/health" && req.method === "GET") {
                const webDataHealth = await webData.health().catch(() => ({ available: false }));
                const tasks = await store.listTasks();
                const queue = { queued: 0, paused: 0, running: 0, failed: 0 };
                tasks.forEach((task) => { if (Object.prototype.hasOwnProperty.call(queue, task.status)) queue[task.status]++; });
                let configured = false;
                try { configured = !!getConfig(); } catch {}
                return send(res, 200, { ok: true, service: "trust5-companion", version: COMPANION_VERSION, runtime: process.platform, authenticated: !!token, scanner: SCANNER_INFO, queue, webData: webDataHealth,
                    capabilities: ["read-only-web-data-api", "persistent-queue", "task-control", "stop-all", "openai-compatible-model-router", "specialist-swarm", "tool-enabled-task-worker", "scoped-workspace-read", "staged-workspace-edit-proposals", "allowlisted-app-launch", "scoped-desktop-control-session", "windows-ui-automation", "desktop-screenshot", "project-maintenance-checks", "encrypted-profile-backup-dpapi", "portable-aes-gcm-provider-vault", "portable-aes-gcm-full-profile-backup", "read-only-local-system-inventory", "authorised-network-discovery", "ssh-host-inventory", "paired-companion-network-inventory", "shared-project-memory", "allowlisted-desktop-action-planner", "consented-desktop-executor", "per-action-approved-desktop-input", "revocable-remote-device-pairing", "agent-adapter-catalog", "ag-ui-agent-runtime", "dpapi-secret-vault", "diagnostics-and-recovery"],
                    taskExecution: "openai-compatible-tool-worker", alwaysOnWorker: false, worker: { ...worker.status(), configured } }, origin, extensionId);
            }
            // Device-scoped routes authenticate with a paired device token (not
            // the Companion token) and enforce the device's capability list.
            if (requestPath === "/v1/devices/self" || requestPath === "/v1/devices/self/heartbeat" || requestPath === "/v1/devices/self/executions") {
                const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || "");
                const deviceToken = bearer ? bearer[1] : "";
                if (requestPath === "/v1/devices/self" && req.method === "GET") {
                    const device = devicePairing.touch(deviceToken);
                    if (!device) return send(res, 401, { error: "device_unauthorized" }, origin, extensionId);
                    return send(res, 200, { device, history: devicePairing.getHistory(device.id) }, origin, extensionId);
                }
                if (requestPath === "/v1/devices/self/heartbeat" && req.method === "POST") {
                    const device = devicePairing.touch(deviceToken);
                    if (!device) return send(res, 401, { error: "device_unauthorized" }, origin, extensionId);
                    return send(res, 200, { device }, origin, extensionId);
                }
                if (requestPath === "/v1/devices/self/executions" && req.method === "POST") {
                    const body = await bodyJson(req);
                    const capability = String(body.capability || "");
                    let device;
                    try {
                        device = devicePairing.authorize(deviceToken, capability);
                    } catch (error) {
                        if (error.code === "FORBIDDEN" && error.deviceId && body.action) {
                            try { devicePairing.recordExecution(error.deviceId, { capability, action: String(body.action), outcome: "denied" }); } catch (_) { /* history must not hide the refusal */ }
                        }
                        throw error;
                    }
                    const entry = body.action ? devicePairing.recordExecution(device.id, { capability, action: String(body.action), outcome: body.outcome }) : null;
                    return send(res, 200, { device, entry, history: devicePairing.getHistory(device.id, { limit: 20 }) }, origin, extensionId);
                }
                return send(res, 404, { error: "not_found" }, origin, extensionId);
            }
            if (!authorized(req, token)) return send(res, 401, { error: "unauthorized" }, origin, extensionId);
            // Read-only web data: turn a supported site page address into a
            // plain HTTP call through api-anything (tier 1, no browser, no writes).
            if (requestPath === "/v1/web/call" && req.method === "POST") {
                const body = await bodyJson(req, 8 * 1024);
                if (body.url !== undefined && typeof body.url !== "string") throw codedError("The website address must be text.", "VALIDATION_ERROR");
                if (body.fields !== undefined && typeof body.fields !== "string" && !Array.isArray(body.fields)) throw codedError("Fields must be a comma-separated text or a list.", "VALIDATION_ERROR");
                if (body.site !== undefined && typeof body.site !== "string") throw codedError("The site name must be text.", "VALIDATION_ERROR");
                if (body.op !== undefined && typeof body.op !== "string") throw codedError("The operation name must be text.", "VALIDATION_ERROR");
                if (body.args !== undefined && body.args !== null && (typeof body.args !== "object" || Array.isArray(body.args))) throw codedError("Operation arguments must be a JSON object.", "VALIDATION_ERROR");
                const request = {};
                for (const key of ["url", "fields", "site", "op", "args"]) {
                    if (body[key] !== undefined) request[key] = body[key];
                }
                const result = await webData.call(request);
                return send(res, 200, result, origin, extensionId);
            }
            if (req.url === "/v1/update/check" && req.method === "GET") {
                return send(res, 200, { update: await updateManager.check() }, origin, extensionId);
            }
            if (req.url === "/v1/update/apply" && req.method === "POST") {
                const result = await updateManager.apply();
                send(res, result.accepted ? 202 : 200, { update: result }, origin, extensionId);
                if (result.accepted && exitOnUpdate) {
                    setTimeout(() => {
                        void (async () => {
                            try { await worker.stop(); } catch {}
                            desktop.stop();
                            server.close(() => process.exit(0));
                        })();
                    }, 200).unref();
                }
                return;
            }
            if (req.url === "/v1/network/machines" && req.method === "GET") {
                return send(res, 200, { machines: await networkScanner.listMachines() }, origin, extensionId);
            }
            if (req.url === "/v1/network/discover" && req.method === "POST") {
                const body = await bodyJson(req);
                return send(res, 200, { discovery: await networkScanner.discover(String(body.cidr || "")) }, origin, extensionId);
            }
            if (req.url === "/v1/network/machines/ssh" && req.method === "POST") {
                const body = await bodyJson(req);
                const machine = await networkScanner.addSshMachine(body);
                return send(res, 201, { machine }, origin, extensionId);
            }
            if (req.url === "/v1/network/machines/companion" && req.method === "POST") {
                const body = await bodyJson(req);
                const machine = await networkScanner.addCompanionMachine(body);
                return send(res, 201, { machine }, origin, extensionId);
            }
            const networkMachineMatch = /^\/v1\/network\/machines\/([^/]+)(?:\/(scan))?$/.exec(req.url.split("?")[0]);
            if (networkMachineMatch && req.method === "POST" && networkMachineMatch[2] === "scan") {
                const body = await bodyJson(req);
                const result = await networkScanner.scanMachine(decodeURIComponent(networkMachineMatch[1]), { companionToken: body.companionToken });
                return send(res, 200, result, origin, extensionId);
            }
            if (networkMachineMatch && req.method === "DELETE" && !networkMachineMatch[2]) {
                const removed = await networkScanner.removeMachine(decodeURIComponent(networkMachineMatch[1]));
                return removed ? send(res, 200, { removed: true }, origin, extensionId) : send(res, 404, { error: "machine_not_found" }, origin, extensionId);
            }
            if (req.url === "/v1/system/scan" && req.method === "GET") {
                const scan = await systemScanner.scan();
                return send(res, 200, { scan }, origin, extensionId);
            }
            if (req.url === "/v1/profile-backup" && req.method === "GET") {
                return send(res, 200, { backup: await profileVault.read(), status: await profileVault.status() }, origin, extensionId);
            }
            if (req.url === "/v1/profile-backup" && req.method === "PUT") {
                const body = await bodyJson(req, 50 * 1024 * 1024 + 4096);
                const result = await profileVault.write(body.backup);
                return send(res, 200, { result }, origin, extensionId);
            }
            if (req.url === "/v1/profile-backup/portable/export" && req.method === "POST") {
                if (!vaultPassphrase) throw codedError("Unlock the portable vault before exporting a portable profile backup.", "VAULT_LOCKED");
                const body = await bodyJson(req, 50 * 1024 * 1024 + 4096);
                const backup = validatePortableFullBackup(body.backup);
                await portableProfileVault.write(backup);
                return send(res, 200, { encryptedBackup: await portableProfileVault.exportEncrypted(), status: await portableProfileVault.status() }, origin, extensionId);
            }
            if (req.url === "/v1/profile-backup/portable/import" && req.method === "PUT") {
                if (!vaultPassphrase) throw codedError("Unlock the portable vault before importing a portable profile backup.", "VAULT_LOCKED");
                const body = await bodyJson(req, 70 * 1024 * 1024);
                let encrypted;
                try { encrypted = typeof body.encryptedBackup === "string" ? JSON.parse(body.encryptedBackup) : body.encryptedBackup; }
                catch { throw codedError("Portable profile backup is not valid JSON.", "VALIDATION_ERROR"); }
                const backup = validatePortableFullBackup(decryptObject(encrypted, vaultPassphrase));
                await portableProfileVault.importEncrypted(JSON.stringify(encrypted));
                return send(res, 200, { backup, status: await portableProfileVault.status() }, origin, extensionId);
            }
            if (req.url === "/v1/provider" && req.method === "GET") {
                return send(res, 200, { provider: providerSettings || { baseUrl: "", model: "", keyless: false }, configured: !!getConfig(), hasApiKey: !!(providerSecret || process.env.TRUST5_AI_API_KEY), vault: await portableVault.status() }, origin, extensionId);
            }
            if (req.url === "/v1/provider/unlock" && req.method === "POST") {
                const body = await bodyJson(req);
                const passphrase = String(body.passphrase || "");
                portableVault.setPassphrase(passphrase);
                portableProfileVault.setPassphrase(passphrase);
                let saved;
                try { saved = await portableVault.read(); await portableProfileVault.read(); }
                catch { portableVault.setPassphrase(""); portableProfileVault.setPassphrase(""); throw codedError("Portable vault passphrase is incorrect or the vault is damaged.", "VAULT_DECRYPT_FAILED"); }
                vaultPassphrase = passphrase;
                providerSecret = saved.apiKey || "";
                return send(res, 200, { unlocked: true, hasApiKey: !!providerSecret, vault: await portableVault.status(), portableProfile: await portableProfileVault.status() }, origin, extensionId);
            }
            if (req.url === "/v1/provider/lock" && req.method === "POST") {
                vaultPassphrase = ""; providerSecret = ""; portableVault.setPassphrase(""); portableProfileVault.setPassphrase("");
                return send(res, 200, { locked: true }, origin, extensionId);
            }
            if (req.url === "/v1/provider" && req.method === "PUT") {
                const body = await bodyJson(req);
                const next = validateProviderConfig(body.baseUrl || providerSettings?.baseUrl, body.model || providerSettings?.model, body.keyless !== undefined ? body.keyless : providerSettings?.keyless);
                if (body.apiKey !== undefined && String(body.apiKey)) {
                    if (!vaultPassphrase) throw codedError("Unlock the portable vault before saving an API key.", "VAULT_LOCKED");
                    providerSecret = String(body.apiKey).slice(0, 1000);
                    await portableVault.write({ apiKey: providerSecret });
                }
                providerSettings = next;
                await writeProviderSettings(providerSettings, providerConfigFile);
                return send(res, 200, { saved: true, hasApiKey: !!providerSecret, vault: await portableVault.status() }, origin, extensionId);
            }
            if (req.url === "/v1/providers/models" && req.method === "POST") {
                const body = await bodyJson(req);
                const base = validateProviderConfig(body.baseUrl || providerSettings?.baseUrl, body.model || providerSettings?.model || "model", body.keyless).baseUrl;
                const headers = {};
                const key = body.apiKey || providerSecret || getConfig()?.apiKey;
                if (key) headers.authorization = "Bearer " + key;
                const upstream = await (options.fetch || fetch)(base + "/models", { headers, signal: AbortSignal.timeout(12000) });
                const payload = await upstream.json().catch(() => ({}));
                if (!upstream.ok) throw codedError(payload.error?.message || "Provider model discovery failed with HTTP " + upstream.status + ".", "UPSTREAM_FAILED");
                return send(res, 200, { models: Array.isArray(payload.data) ? payload.data.map((item) => ({ id: item.id, owned_by: item.owned_by })) : [] }, origin, extensionId);
            }
            if (req.url === "/v1/provider/vault/export" && req.method === "GET") {
                const vaultStatus = await portableVault.status();
                if (!vaultStatus.exists) return send(res, 404, { error: "portable_vault_not_found" }, origin, extensionId);
                return send(res, 200, { encryptedVault: await portableVault.exportEncrypted() }, origin, extensionId);
            }
            if (req.url === "/v1/provider/vault/import" && req.method === "PUT") {
                const body = await bodyJson(req, 2 * 1024 * 1024);
                if (!vaultPassphrase) throw codedError("Unlock the portable vault before importing it.", "VAULT_LOCKED");
                await portableVault.importEncrypted(body.encryptedVault);
                const saved = await portableVault.read();
                providerSecret = saved.apiKey || "";
                return send(res, 200, { restored: true, hasApiKey: !!providerSecret }, origin, extensionId);
            }

            // Shared project history is stored separately from the task queue.
            if (req.url.split("?")[0] === "/v1/projects" && req.method === "GET") {
                return send(res, 200, { projects: projects.list() }, origin, extensionId);
            }
            if (req.url.split("?")[0] === "/v1/projects" && req.method === "POST") {
                return send(res, 201, { project: projects.create(await bodyJson(req)) }, origin, extensionId);
            }
            const projectEventMatch = /^\/v1\/projects\/([^/]+)\/events$/.exec(req.url.split("?")[0]);
            if (projectEventMatch && req.method === "POST") {
                return send(res, 201, { event: projects.addEvent(decodeURIComponent(projectEventMatch[1]), await bodyJson(req)) }, origin, extensionId);
            }
            const projectMatch = /^\/v1\/projects\/([^/]+)$/.exec(req.url.split("?")[0]);
            if (projectMatch && req.method === "GET") {
                const project = projects.get(decodeURIComponent(projectMatch[1]));
                return project ? send(res, 200, { project }, origin, extensionId) : send(res, 404, { error: "project_not_found" }, origin, extensionId);
            }
            if (projectMatch && req.method === "POST") {
                return send(res, 200, { project: projects.update(decodeURIComponent(projectMatch[1]), await bodyJson(req)) }, origin, extensionId);
            }

            if (req.url.split("?")[0] === "/v1/agents/catalog" && req.method === "GET") {
                return send(res, 200, { agents: agentAdapters.listAdapters() }, origin, extensionId);
            }
            if (req.url.split("?")[0] === "/v1/agents/ag-ui/run" && req.method === "POST") {
                const body = await bodyJson(req, 1024 * 1024);
                const connection = agentAdapters.validateConnection({
                    adapter: "openbot-agui", endpoint: body.endpoint, secretName: body.secretName, name: body.name,
                });
                const agentToken = connection.secretName ? secretVault.get(connection.secretName) : null;
                if (connection.secretName && !agentToken) throw codedError("The configured agent credential was not found in the Trust5 vault.", "NOT_FOUND");
                const controller = new AbortController();
                res.on("close", () => { if (!res.writableEnded) controller.abort(); });
                res.writeHead(200, {
                    "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform",
                    "Connection": "keep-alive", "X-Content-Type-Options": "nosniff",
                    "Access-Control-Allow-Origin": origin || "null", "Vary": "Origin",
                });
                try {
                    await agUiClient.runAgUiAgent({
                        endpoint: connection.endpoint, token: agentToken, input: body.input, signal: controller.signal,
                        fetchImpl: options.fetch,
                        onEvent: (event) => { if (!res.destroyed && !res.writableEnded) res.write("data: " + JSON.stringify(event) + "\n\n"); },
                    });
                    if (!res.writableEnded) res.end();
                } catch (error) {
                    if (!res.writableEnded && !res.destroyed) {
                        res.write("event: error\ndata: " + JSON.stringify({ type: "RUN_ERROR", message: error.message || "Agent run failed." }) + "\n\n");
                        res.end();
                    }
                }
                return;
            }

            if (req.url.split("?")[0] === "/v1/secrets" && req.method === "GET") {
                return send(res, 200, { names: secretVault.list() }, origin, extensionId);
            }
            const secretMatch = /^\/v1\/secrets\/([^/]+)$/.exec(req.url.split("?")[0]);
            if (secretMatch) {
                const name = decodeURIComponent(secretMatch[1]);
                if (req.method === "GET") {
                    const value = secretVault.get(name);
                    return value === null ? send(res, 404, { error: "secret_not_found" }, origin, extensionId) : send(res, 200, { name, value }, origin, extensionId);
                }
                if (req.method === "PUT") {
                    const body = await bodyJson(req, 64 * 1024);
                    if (!Object.prototype.hasOwnProperty.call(body, "value")) throw codedError("Secret value is required.", "VALIDATION_ERROR");
                    secretVault.set(name, body.value);
                    return send(res, 200, { saved: true, name }, origin, extensionId);
                }
                if (req.method === "DELETE") return send(res, 200, { deleted: secretVault.delete(name), name }, origin, extensionId);
            }

            if (req.url.split("?")[0] === "/v1/diagnostics/run" && req.method === "POST") {
                return send(res, 200, { report: await recoveryEngine.runDiagnostics() }, origin, extensionId);
            }
            if (req.url.split("?")[0] === "/v1/repairs/plan" && req.method === "POST") {
                const body = await bodyJson(req);
                return send(res, 200, { repairs: recoveryEngine.planRepairs(body.reportId) }, origin, extensionId);
            }
            const repairMatch = /^\/v1\/repairs\/([a-z0-9_-]+)\/apply$/.exec(req.url.split("?")[0]);
            if (repairMatch && req.method === "POST") {
                const body = await bodyJson(req);
                const result = await recoveryEngine.applyRepair(repairMatch[1], { approved: body.approved === true });
                return send(res, 200, { operation: result }, origin, extensionId);
            }
            if (req.url.split("?")[0] === "/v1/recovery/journal" && req.method === "GET") {
                return send(res, 200, { events: recoveryJournal.list() }, origin, extensionId);
            }

            if (req.url === "/v1/tasks" && req.method === "GET") return send(res, 200, { tasks: await store.listTasks() }, origin, extensionId);
            if (req.url === "/v1/tasks" && req.method === "POST") {
                const body = await bodyJson(req);
                const id = typeof body.id === "string" && /^work_[a-zA-Z0-9_-]{4,100}$/.test(body.id) ? body.id : "work_" + crypto.randomUUID().replace(/-/g, "");
                let instruction = String(body.instruction || "").trim();
                if (body.workspaceId) instruction = "USER-SELECTED APPROVED WORKSPACE ID: " + String(body.workspaceId).slice(0, 100) + ". Use this exact workspace for file reads and staged edits; do not select another workspace.\n\n" + instruction;
                const task = await store.addTask({ ...body, id, instruction, workspaceId: body.workspaceId || "" });
                return send(res, 202, { task }, origin, extensionId);
            }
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
            if (req.method === "GET" && req.url.split("?")[0] === "/v1/desktop/actions") {
                return send(res, 200, { actions: desktopActions.catalog() }, origin, extensionId);
            }
            if (req.method === "POST" && req.url.split("?")[0] === "/v1/desktop/actions") {
                const result = await desktopActions.execute(await bodyJson(req));
                return send(res, 200, { ok: true, result }, origin, extensionId);
            }
            if (req.method === "POST" && req.url === "/v1/desktop/launch") {
                const body = await bodyJson(req);
                const result = await launchApp(body.app);
                return send(res, 200, result, origin, extensionId);
            }
            if (req.method === "GET" && requestPath === "/v1/desktop-executor/status") {
                return send(res, 200, { executor: desktopExecutor.status() }, origin, extensionId);
            }
            if (req.method === "POST" && requestPath === "/v1/desktop-executor/consent") {
                const body = await bodyJson(req);
                return send(res, 200, { consent: desktopExecutor.grantConsent(body) }, origin, extensionId);
            }
            if (req.method === "DELETE" && requestPath === "/v1/desktop-executor/consent") {
                return send(res, 200, { consent: desktopExecutor.revokeConsent() }, origin, extensionId);
            }
            if (req.method === "POST" && requestPath === "/v1/desktop-executor/capture") {
                return send(res, 200, { capture: await desktopExecutor.capture() }, origin, extensionId);
            }
            if (req.method === "GET" && requestPath === "/v1/desktop-executor/actions") {
                const query = new URL(req.url, "http://127.0.0.1").searchParams;
                return send(res, 200, { actions: desktopExecutor.listActions({ status: query.get("status") || undefined, limit: query.get("limit") || undefined }) }, origin, extensionId);
            }
            if (req.method === "POST" && requestPath === "/v1/desktop-executor/actions") {
                const body = await bodyJson(req);
                const action = desktopExecutor.queueAction(body.action, { taskId: body.taskId });
                return send(res, 201, { action }, origin, extensionId);
            }
            if (req.method === "GET" && requestPath === "/v1/desktop-executor/history") {
                const query = new URL(req.url, "http://127.0.0.1").searchParams;
                return send(res, 200, { history: desktopExecutor.history({ limit: query.get("limit") || undefined }) }, origin, extensionId);
            }
            const executorActionMatch = /^\/v1\/desktop-executor\/actions\/([^/]+)\/(approve|execute)$/.exec(requestPath);
            if (executorActionMatch && req.method === "POST") {
                const id = decodeURIComponent(executorActionMatch[1]);
                if (executorActionMatch[2] === "approve") {
                    const body = await bodyJson(req);
                    return send(res, 200, { action: desktopExecutor.approveAction(id, String(body.decision || "")) }, origin, extensionId);
                }
                return send(res, 200, { action: await desktopExecutor.executeAction(id) }, origin, extensionId);
            }
            if (req.method === "POST" && requestPath === "/v1/devices/pairing-codes") {
                const body = await bodyJson(req);
                return send(res, 201, { pairingCode: devicePairing.createPairingCode(body) }, origin, extensionId);
            }
            if (req.method === "GET" && requestPath === "/v1/devices/pairing-codes") {
                return send(res, 200, { pairingCodes: devicePairing.listPairingCodes() }, origin, extensionId);
            }
            if (req.method === "POST" && requestPath === "/v1/devices/pair") {
                const body = await bodyJson(req);
                return send(res, 201, devicePairing.redeemPairingCode(body), origin, extensionId);
            }
            if (req.method === "GET" && requestPath === "/v1/devices") {
                return send(res, 200, { devices: devicePairing.listDevices() }, origin, extensionId);
            }
            if (req.method === "POST" && requestPath === "/v1/devices/revoke-all") {
                return send(res, 200, { revoked: devicePairing.revokeAll() }, origin, extensionId);
            }
            const deviceMatch = /^\/v1\/devices\/([^/]+)(?:\/(revoke|rotate-token|history))?$/.exec(requestPath);
            if (deviceMatch) {
                const id = decodeURIComponent(deviceMatch[1]);
                const sub = deviceMatch[2] || "";
                if (!sub && req.method === "GET") {
                    const device = devicePairing.getDevice(id);
                    return device ? send(res, 200, { device, history: devicePairing.getHistory(id) }, origin, extensionId) : send(res, 404, { error: "device_not_found" }, origin, extensionId);
                }
                if (sub === "history" && req.method === "GET") {
                    try { return send(res, 200, { history: devicePairing.getHistory(id) }, origin, extensionId); }
                    catch (error) { if (error.code === "NOT_FOUND") return send(res, 404, { error: "device_not_found" }, origin, extensionId); throw error; }
                }
                if (sub === "revoke" && req.method === "POST") {
                    try { return send(res, 200, { device: devicePairing.revokeDevice(id) }, origin, extensionId); }
                    catch (error) { if (error.code === "NOT_FOUND") return send(res, 404, { error: "device_not_found" }, origin, extensionId); throw error; }
                }
                if (sub === "rotate-token" && req.method === "POST") {
                    try { return send(res, 200, devicePairing.rotateToken(id), origin, extensionId); }
                    catch (error) { if (error.code === "NOT_FOUND") return send(res, 404, { error: "device_not_found" }, origin, extensionId); throw error; }
                }
            }
            if (req.url === "/v1/worker/status" && req.method === "GET") return send(res, 200, { worker: worker.status() }, origin, extensionId);
            if (req.url === "/v1/worker/start" && req.method === "POST") {
                await providerReady;
                let config;
                try { config = getConfig(); } catch (error) { return send(res, 400, { error: "invalid_worker_config", message: error.message }, origin, extensionId); }
                if (!config) return send(res, 409, { error: "worker_not_configured" }, origin, extensionId);
                return send(res, 202, { worker: worker.start() }, origin, extensionId);
            }
            if (req.url === "/v1/worker/stop" && req.method === "POST") return send(res, 200, { worker: await worker.stop() }, origin, extensionId);
            if (req.url === "/v1/stop-all" && req.method === "POST") {
                await worker.stop();
                desktop.stop();
                desktopExecutor.stopAll();
                return send(res, 200, { paused: await store.stopAll(), worker: worker.status(), desktop: desktop.status(), desktopExecutor: desktopExecutor.status().consent }, origin, extensionId);
            }
            const match = /^\/v1\/tasks\/([^/]+)\/(pause|resume|cancel)$/.exec(req.url);
            if (match && req.method === "POST") {
                const task = await store.changeTask(decodeURIComponent(match[1]), match[2]);
                return task ? send(res, 200, { task }, origin, extensionId) : send(res, 404, { error: "task_not_found" }, origin, extensionId);
            }
            return send(res, 404, { error: "not_found" }, origin, extensionId);
        } catch (error) {
            const status = error instanceof SyntaxError || error.code === "VALIDATION_ERROR" ? 400 : error.code === "BODY_TOO_LARGE" || error.code === "TOO_LARGE" ? 413 : error.code === "CONFLICT" || error.code === "VAULT_LOCKED" ? 409 : error.code === "VAULT_DECRYPT_FAILED" ? 401 : error.code === "FORBIDDEN" ? 403 : error.code === "NOT_FOUND" ? 404 : error.code === "SESSION_REQUIRED" || error.code === "SESSION_STOPPED" ? 409 : error.code === "UNSUPPORTED" || error.code === "WINDOWS_ONLY" ? 501 : error.code === "APPROVAL_REQUIRED" || error.code === "APPROVAL_DENIED" || error.code === "CONSENT_REQUIRED" || error.code === "SENSITIVE_FIELD" ? 403 : error.code === "RATE_LIMITED" ? 429 : error.code === "DEVICE_UNAUTHORIZED" ? 401 : error.code === "PAIRING_INVALID" ? 400 : error.code === "ACTION_FAILED" || error.code === "ACTION_TIMEOUT" ? 502 : error.code === "ENGINE_MISSING" ? 503 : error.code === "UPSTREAM_FAILED" || error.code === "AGENT_HTTP_ERROR" || error.code === "AG_UI_PROTOCOL_ERROR" ? 502 : error.code === "HOST_KEY_UNTRUSTED" || error.code === "SSH_AUTH_FAILED" || error.code === "SSH_SCAN_FAILED" || error.code === "COMPANION_SCAN_FAILED" || error.code === "REMOTE_INVENTORY_INVALID" ? 502 : 500;
            if (status === 500) { console.error("[Trust5 Companion] Request failed:", error); return send(res, 500, { error: "internal_server_error" }, origin, extensionId); }
            return send(res, status, { error: error.message || "request_failed" }, origin, extensionId);
        }
    });
    if (typeof store.recoverInterruptedTasks === "function") server.on("listening", () => store.recoverInterruptedTasks().catch((error) => console.error("[Trust5 Companion] Queue recovery failed:", error)));
    const autoStartWorker = options.autoStartWorker === true || (options.autoStartWorker !== false && process.env.TRUST5_AUTO_START_WORKER === "1");
    if (autoStartWorker) server.on("listening", () => {
        void providerReady.then(() => {
            try {
                const config = getConfig();
                if (!config) {
                    console.warn("[Trust5 Companion] Automatic worker start skipped: configure a model endpoint and model ID first.");
                    return;
                }
                worker.start();
                console.log("[Trust5 Companion] Background task worker auto-started.");
            } catch (error) {
                console.warn("[Trust5 Companion] Automatic worker start failed:", error.message);
            }
        });
    });
    return server;
}
if (require.main === module) {
    const server = createServer();
    server.listen(PORT, HOST, () => console.log("Trust5 Companion listening on http://" + HOST + ":" + PORT + " (scanner connected)"));
}
module.exports = { createServer, authorized, bodyJson, readProviderSettings, writeProviderSettings, validateProviderConfig, resolveLocalPairingToken, resolveLocalExtensionId };
