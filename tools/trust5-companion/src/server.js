const http = require("node:http");
const crypto = require("node:crypto");
const defaultStore = require("./store");

const MAX_BODY = 16 * 1024;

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
    const token = options.token ?? process.env.TRUST5_COMPANION_TOKEN ?? "";
    const extensionId = options.extensionId ?? process.env.TRUST5_EXTENSION_ID ?? "";
    const store = options.store || defaultStore;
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
            headers["access-control-allow-methods"] = "GET, POST, OPTIONS";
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

    return http.createServer(async (req, res) => {
        const origin = req.headers.origin || "";
        try {
            if (origin && (!extensionId || origin !== "chrome-extension://" + extensionId)) {
                return send(res, 403, { error: "origin_not_allowed" }, origin);
            }
            if (req.method === "OPTIONS") return send(res, 204, {}, origin);

            if (req.method === "GET" && req.url === "/v1/health") {
                const tasks = await store.listTasks();
                const queue = { queued: 0, paused: 0, running: 0, failed: 0 };
                tasks.forEach((task) => {
                    if (Object.prototype.hasOwnProperty.call(queue, task.status)) queue[task.status] += 1;
                });
                return send(res, 200, {
                    ok: true,
                    service: "trust5-companion",
                    version: "0.1.0",
                    runtime: process.platform,
                    authenticated: token.length >= 32,
                    queue,
                    capabilities: ["persistent-queue", "task-control", "stop-all"],
                }, origin);
            }

            if (!authorized(req, token)) return send(res, 401, { error: "unauthorized" }, origin);

            if (req.method === "GET" && req.url === "/v1/tasks") {
                return send(res, 200, { tasks: await store.listTasks() }, origin);
            }
            if (req.method === "POST" && req.url === "/v1/tasks") {
                return send(res, 202, { task: await store.addTask(await readBody(req)) }, origin);
            }
            if (req.method === "POST" && req.url === "/v1/stop-all") {
                return send(res, 200, { paused: await store.stopAll() }, origin);
            }

            const match = String(req.url || "").match(/^\/v1\/tasks\/([^/]+)\/(pause|resume|cancel)$/);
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
                    error.code === "CONFLICT" ? 409 : 500);
            if (status >= 500) {
                return send(res, 500, { error: "internal_server_error" }, origin);
            }
            return send(res, status, { error: error.message || "request_failed" }, origin);
        }
    });
}

if (require.main === module) {
    const port = Number(process.env.TRUST5_COMPANION_PORT || 43127);
    const host = "127.0.0.1";
    const server = createServer();
    server.listen(port, host, () => {
        if (!process.env.TRUST5_COMPANION_TOKEN || process.env.TRUST5_COMPANION_TOKEN.length < 32) {
            console.error("Set TRUST5_COMPANION_TOKEN to a random secret of at least 32 characters.");
        }
        console.log("Trust5 Companion listening on http://" + host + ":" + port);
    });
}

module.exports = { createServer, authorized };