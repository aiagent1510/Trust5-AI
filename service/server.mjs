#!/usr/bin/env node
// Trust5 local service.
//
// A small, dependency-free HTTP service that runs on 127.0.0.1 beside the
// extension. It owns the persistent database (SQLite) and the encrypted
// vault, so wiping or reinstalling the Chrome extension never loses data.
// Every route except /health needs a bearer token.
//
//   node service/server.mjs                 # port 47800, data in .service-data
//   TRUST5_DATA_DIR=... TRUST5_PORT=47800 TRUST5_SERVICE_TOKEN=... node service/server.mjs
//
// Started with no arguments it prints the token path on first run.

import { createServer } from "node:http";
import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { Vault, VaultError, encryptBundle, decryptBundle } from "./vault.mjs";
import { Store, StoreError } from "./store.mjs";

export const SERVICE_NAME = "trust5-service";
export const SERVICE_VERSION = "0.1.0";
const MAX_BODY = 2 * 1024 * 1024;

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function ensureToken(dataDir) {
  mkdirSync(dataDir, { recursive: true });
  const path = join(dataDir, "token.txt");
  if (existsSync(path)) return readFileSync(path, "utf8").trim();
  const token = randomBytes(32).toString("hex");
  writeFileSync(path, token, { mode: 0o600 });
  return token;
}

function tokenOk(given, expected) {
  if (typeof given !== "string" || !given) return false;
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

function send(res, status, body) {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(json),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(json);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) throw new HttpError(413, "too_large", "Request body is too large");
    chunks.push(c);
  }
  if (!size) return {};
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("not object");
    return v;
  } catch {
    throw new HttpError(400, "bad_json", "Request body must be a JSON object");
  }
}

export function createService({ dataDir, token, quiet = true } = {}) {
  const dir = dataDir || join(process.cwd(), ".service-data");
  const authToken = token || ensureToken(dir);
  const vault = new Vault(dir);
  const store = new Store(dir);

  async function route(method, pathname, query, req) {
    // ── vault ──
    if (method === "POST" && pathname === "/vault/create") {
      const { passphrase } = await readJson(req);
      if (vault.exists) throw new HttpError(409, "vault_exists", "A vault already exists");
      vault.create(passphrase);
      return [201, { created: true, locked: false }];
    }
    if (method === "POST" && pathname === "/vault/unlock") {
      const { passphrase } = await readJson(req);
      vault.unlock(passphrase);
      return [200, { locked: false }];
    }
    if (method === "POST" && pathname === "/vault/lock") {
      vault.lock();
      return [200, { locked: true }];
    }
    if (method === "GET" && pathname === "/vault/status") {
      return [200, { exists: vault.exists, locked: vault.locked }];
    }

    // ── providers (encrypted vault) ──
    if (method === "GET" && pathname === "/providers") {
      return [200, { providers: vault.listProviders() }];
    }
    if (method === "POST" && pathname === "/providers") {
      const body = await readJson(req);
      return [200, { provider: vault.upsertProvider(body) }];
    }
    if (method === "DELETE" && pathname.startsWith("/providers/")) {
      const id = decodeURIComponent(pathname.slice("/providers/".length));
      if (!vault.removeProvider(id)) throw new HttpError(404, "not_found", "Provider not found");
      return [200, { removed: id }];
    }

    // ── vault settings ──
    if (method === "GET" && pathname === "/vault/settings") {
      return [200, { settings: vault.listSettings() }];
    }
    if (method === "PUT" && pathname === "/vault/settings") {
      const { key, value } = await readJson(req);
      return [200, { key, value: vault.setSetting(key, value) }];
    }

    // ── projects ──
    if (method === "GET" && pathname === "/projects") {
      return [200, { projects: store.listProjects() }];
    }
    if (method === "POST" && pathname === "/projects") {
      return [201, { project: store.createProject(await readJson(req)) }];
    }
    const projectMatch = pathname.match(/^\/projects\/([^/]+)$/);
    if (projectMatch) {
      const id = decodeURIComponent(projectMatch[1]);
      if (method === "GET") {
        const p = store.getProject(id);
        if (!p) throw new HttpError(404, "not_found", "Project not found");
        return [200, { project: p }];
      }
      if (method === "PATCH") {
        const p = store.updateProject(id, await readJson(req));
        if (!p) throw new HttpError(404, "not_found", "Project not found");
        return [200, { project: p }];
      }
      if (method === "DELETE") {
        if (!store.deleteProject(id)) throw new HttpError(404, "not_found", "Project not found");
        return [200, { removed: id }];
      }
    }

    // ── memories ──
    if (method === "GET" && pathname === "/memories") {
      return [200, { memories: store.listMemories(query.get("projectId") || "") }];
    }
    if (method === "POST" && pathname === "/memories") {
      return [201, { memory: store.addMemory(await readJson(req)) }];
    }
    if (method === "DELETE" && pathname.startsWith("/memories/")) {
      const id = decodeURIComponent(pathname.slice("/memories/".length));
      if (!store.deleteMemory(id)) throw new HttpError(404, "not_found", "Memory not found");
      return [200, { removed: id }];
    }

    // ── tasks (engineer queue) ──
    if (method === "GET" && pathname === "/tasks") {
      return [200, { tasks: store.listTasks({ status: query.get("status") || "", limit: query.get("limit") || 100 }) }];
    }
    if (method === "POST" && pathname === "/tasks") {
      return [201, { task: store.enqueueTask(await readJson(req)) }];
    }
    if (method === "POST" && pathname === "/tasks/claim") {
      const { taskId = "", worker = "" } = await readJson(req);
      const task = store.claimTask({ taskId, worker });
      if (!task) return [200, { task: null }];
      return [200, { task }];
    }
    const taskMatch = pathname.match(/^\/tasks\/([^/]+)(?:\/(progress|complete|fail|cancel))?$/);
    if (taskMatch) {
      const id = decodeURIComponent(taskMatch[1]);
      const action = taskMatch[2] || "";
      if (method === "GET" && !action) {
        const t = store.getTask(id);
        if (!t) throw new HttpError(404, "not_found", "Task not found");
        return [200, { task: t }];
      }
      if (method === "POST" && action === "progress") {
        const { text } = await readJson(req);
        const t = store.updateTaskProgress(id, text);
        if (!t) throw new HttpError(404, "not_found", "Task not found");
        return [200, { task: t }];
      }
      if (method === "POST" && action === "complete") {
        const { result = "" } = await readJson(req);
        const t = store.finishTask(id, { status: "done", result });
        if (!t) throw new HttpError(404, "not_found", "Task not found");
        return [200, { task: t }];
      }
      if (method === "POST" && action === "fail") {
        const { error = "" } = await readJson(req);
        const t = store.finishTask(id, { status: "failed", error });
        if (!t) throw new HttpError(404, "not_found", "Task not found");
        return [200, { task: t }];
      }
      if (method === "POST" && action === "cancel") {
        const t = store.cancelTask(id);
        if (!t) throw new HttpError(404, "not_found", "Task not found");
        return [200, { task: t }];
      }
    }

    // ── backup ──
    if (method === "POST" && pathname === "/backup/export") {
      const { passphrase } = await readJson(req);
      const bundle = {
        format: "trust5.bundle.v1",
        exportedAt: Date.now(),
        vault: vault.snapshot(),
        store: store.exportAll(),
      };
      return [200, { backup: encryptBundle(bundle, passphrase) }];
    }
    if (method === "POST" && pathname === "/backup/restore") {
      const { backup, passphrase } = await readJson(req);
      const bundle = decryptBundle(backup, passphrase);
      if (!bundle || bundle.format !== "trust5.bundle.v1") throw new HttpError(400, "bad_backup", "Backup has the wrong format");
      vault.restore(bundle.vault);
      const counts = store.importAll(bundle.store || {});
      return [200, { restored: true, ...counts }];
    }

    throw new HttpError(404, "not_found", `No route for ${method} ${pathname}`);
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      const method = req.method || "GET";
      if (method === "GET" && url.pathname === "/health") {
        return send(res, 200, {
          ok: true, service: SERVICE_NAME, version: SERVICE_VERSION,
          vault: { exists: vault.exists, locked: vault.locked },
        });
      }
      const header = req.headers.authorization || "";
      const given = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
      if (!tokenOk(given, authToken)) {
        return send(res, 401, { error: { code: "unauthorized", message: "Missing or wrong bearer token" } });
      }
      const [status, body] = await route(method, url.pathname, url.searchParams, req);
      return send(res, status, body);
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, { error: { code: e.code, message: e.message } });
      if (e instanceof VaultError) {
        const status = e.code === "vault_locked" ? 423 : e.code === "bad_key" ? 401 : e.code === "vault_exists" ? 409 : 400;
        return send(res, status, { error: { code: e.code, message: e.message } });
      }
      if (e instanceof StoreError) {
        const status = e.code === "not_queued" ? 409 : e.code === "not_found" ? 404 : 400;
        return send(res, status, { error: { code: e.code, message: e.message } });
      }
      if (!quiet) console.error(e);
      return send(res, 500, { error: { code: "internal", message: "Internal service error" } });
    }
  });

  function listen(port = 0, host = "127.0.0.1") {
    return new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => {
        const addr = server.address();
        resolve({ port: addr.port, host: addr.address, url: `http://${addr.address}:${addr.port}` });
      });
    });
  }

  async function close() {
    await new Promise((r) => server.close(r));
    store.close();
  }

  return { server, listen, close, vault, store, token: authToken, dataDir: dir };
}

// ── CLI entry point ───────────────────────────────────────────────────────

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const port = Number(process.env.TRUST5_PORT || 47800);
  const dataDir = process.env.TRUST5_DATA_DIR || join(process.cwd(), ".service-data");
  const token = process.env.TRUST5_SERVICE_TOKEN || "";
  const app = createService({ dataDir, token, quiet: false });
  const info = await app.listen(port, "127.0.0.1");
  console.log(`Trust5 service v${SERVICE_VERSION} on ${info.url}`);
  console.log(`Data folder: ${app.dataDir}`);
  console.log(`Token file:  ${join(app.dataDir, "token.txt")}`);
  const stop = async () => { await app.close(); process.exit(0); };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
