const http = require("node:http");
const crypto = require("node:crypto");
const { listTasks, addTask, changeTask, stopAll } = require("./store");

const HOST = "127.0.0.1";
const PORT = Number(process.env.TRUST5_COMPANION_PORT || 43127);
const TOKEN = process.env.TRUST5_COMPANION_TOKEN;
const EXTENSION_ID = process.env.TRUST5_EXTENSION_ID || "";
const MAX_BODY = 16 * 1024;

function send(res, status, body, origin = "") {
    const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "vary": "Origin" };
    if (origin && EXTENSION_ID && origin === "chrome-extension://" + EXTENSION_ID) {
        headers["access-control-allow-origin"] = origin;
        headers["access-control-allow-methods"] = "GET, POST, OPTIONS";
        headers["access-control-allow-headers"] = "Authorization, Content-Type";
    }
    res.writeHead(status, headers);
    res.end(JSON.stringify(body));
}
function authorized(req) {
    if (!TOKEN || TOKEN.length < 32) return false;
    const supplied = (req.headers.authorization || "").replace(/^Bearer\\s+/i, "");
    const a = Buffer.from(supplied);
    const b = Buffer.from(TOKEN);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}
async function bodyJson(req) {
    let raw = "";
    for await (const chunk of req) {
        raw += chunk;
        if (raw.length > MAX_BODY) throw new Error("Request body too large.");
    }
    return raw ? JSON.parse(raw) : {};
}
const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin || "";
    try {
        if (origin && (!EXTENSION_ID || origin !== "chrome-extension://" + EXTENSION_ID)) return send(res, 403, { error: "origin_not_allowed" }, origin);
        if (req.method === "OPTIONS") return send(res, 204, {}, origin);
        if (req.url === "/v1/health" && req.method === "GET") {
            const tasks = await listTasks();
            const queue = { queued: 0, paused: 0, running: 0, failed: 0 };
            tasks.forEach((task) => { if (Object.prototype.hasOwnProperty.call(queue, task.status)) queue[task.status]++; });
            return send(res, 200, { ok: true, service: "trust5-companion", version: "0.1.0", runtime: process.platform, authenticated: !!TOKEN, queue, capabilities: ["persistent-queue", "task-control", "stop-all"] }, origin);
        }
        if (!authorized(req)) return send(res, 401, { error: "unauthorized" }, origin);
        if (req.url === "/v1/tasks" && req.method === "GET") return send(res, 200, { tasks: await listTasks() }, origin);
        if (req.url === "/v1/tasks" && req.method === "POST") return send(res, 202, { task: await addTask(await bodyJson(req)) }, origin);
        if (req.url === "/v1/stop-all" && req.method === "POST") return send(res, 200, { paused: await stopAll() }, origin);
        const match = req.url.match(/^\\/v1\\/tasks\\/([^/]+)\\/(pause|resume|cancel)$/);
        if (match && req.method === "POST") {
            const task = await changeTask(decodeURIComponent(match[1]), match[2]);
            return task ? send(res, 200, { task }, origin) : send(res, 404, { error: "task_not_found" }, origin);
        }
        return send(res, 404, { error: "not_found" }, origin);
    } catch (error) {
        return send(res, error instanceof SyntaxError ? 400 : 409, { error: error.message || "request_failed" }, origin);
    }
});
server.listen(PORT, HOST, () => {
    if (!TOKEN || TOKEN.length < 32) console.error("Set TRUST5_COMPANION_TOKEN to a random secret of at least 32 characters.");
    console.log("Trust5 Companion listening on http://" + HOST + ":" + PORT);
});
