// Scanner sidecar HTTP API. Bound to 127.0.0.1 only. The Tauri shell spawns it
// with --port 0 and reads READY <port> from stdout.

import { createServer } from "node:http";
import {
  openVault,
  resetVault,
  vaultFileStatus,
  VaultError,
  normalizeProviderName,
} from "../../vault/src/index.mjs";
import { defaultRoots, getConsentState, setConsent } from "./consent.js";
import { runScan, ConsentRequiredError } from "./scan.js";
import { validateCandidates } from "./validate.js";
import { createLogger } from "./log.js";
import { MAX_FILE_BYTES, FILE_EXTENSIONS } from "./discover.js";

const MAX_BODY_BYTES = 1024 * 1024;

function sendJson(res, status, body) {
  if (res.writableEnded) return;
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": data.length,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(data);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let failed = false;
    req.on("data", (chunk) => {
      if (failed) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        failed = true;
        reject(Object.assign(new Error("Request body is too large."), { status: 413, code: "body_too_large" }));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (failed) return;
      if (!chunks.length) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        resolve(parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {});
      } catch {
        reject(Object.assign(new Error("Bad JSON request."), { status: 400, code: "bad_json" }));
      }
    });
    req.on("error", (e) => { if (!failed) reject(e); });
  });
}

function hostAllowed(req) {
  const host = String(req.headers.host || "").toLowerCase();
  if (!host) return true;
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host);
}

function vaultErrorStatus(e) {
  const code = e && e.code;
  if (code === "vault_key_unavailable") return 423;
  if (code === "vault_corrupt" || code === "vault_newer_version") return 409;
  if (code === "vault_disk_full") return 507;
  if (code === "vault_lock_timeout") return 503;
  if (code === "vault_invalid_input") return 400;
  return 500;
}

function errorReply(e) {
  if (e instanceof ConsentRequiredError || e?.code === "consent_required") {
    return { status: 403, body: { ok: false, code: "consent_required", error: "Consent is required before scanning this root.", root: e.root || null } };
  }
  if (e && (e.status === 400 || e.status === 413)) {
    return { status: e.status, body: { ok: false, code: e.code || "bad_request", error: e.message } };
  }
  if (e instanceof VaultError || (e && typeof e.code === "string" && e.code.startsWith("vault_"))) {
    return { status: vaultErrorStatus(e), body: { ok: false, code: e.code, error: e.message } };
  }
  return { status: 500, body: { ok: false, code: "scanner_error", error: "The scanner could not complete the request." } };
}

export function createScannerHandler({
  dataDir,
  env = process.env,
  platform = process.platform,
  fetchImpl = globalThis.fetch,
  sleep,
  now = Date.now,
  readFile,
  discover,
  kunji = null,
  logger,
} = {}) {
  const opts = { dataDir, env, platform };
  const log = logger || createLogger({ dataDir });

  return async function handle(req, res) {
    try {
      if (!hostAllowed(req)) {
        return sendJson(res, 403, { ok: false, code: "bad_host", error: "Loopback requests only." });
      }
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const path = url.pathname;
      const method = req.method || "GET";

      if (method === "GET" && path === "/health") {
        return sendJson(res, 200, { ok: true, service: "trustfive-scanner", version: "0.1.0" });
      }

      if (method === "GET" && path === "/consent") {
        let vault = null;
        try { vault = openVault({ ...opts }); } catch { /* consent list still works from consent.json */ }
        try {
          const state = getConsentState({ ...opts, vault });
          const roots = state.map((r) => ({ ...r }));
          return sendJson(res, 200, {
            ok: true,
            roots,
            fileTypes: FILE_EXTENSIONS,
            maxFileBytes: MAX_FILE_BYTES,
            defaultRoots: defaultRoots({ ...opts }).map((r) => r.root),
          });
        } finally {
          try { vault?.close(); } catch { /* ignore */ }
        }
      }

      if (method === "POST" && path === "/consent") {
        const body = await readJsonBody(req);
        const updates = Array.isArray(body.roots) ? body.roots : [];
        if (!updates.length) return sendJson(res, 400, { ok: false, code: "bad_request", error: "A roots list is needed." });
        setConsent(dataDir, updates, env, platform);
        const vault = openVault({ ...opts });
        try {
          for (const item of updates) {
            const root = typeof item === "string" ? item : item && item.root;
            if (!root) continue;
            const granted = typeof item === "object" && item ? item.granted !== false : true;
            vault.recordConsent(root, granted, (item && item.granted_at) || new Date().toISOString());
          }
          const roots = getConsentState({ ...opts, vault }).map((r) => ({ ...r }));
          return sendJson(res, 200, { ok: true, roots });
        } finally {
          vault.close();
        }
      }

      if (method === "GET" && path === "/providers") {
        const vault = openVault({ ...opts });
        try {
          return sendJson(res, 200, { ok: true, providers: vault.listProviders() });
        } finally {
          vault.close();
        }
      }

      if (method === "GET" && path === "/status") {
        const status = vaultFileStatus({ ...opts });
        let vault = null;
        let ok = true;
        let code = null;
        let message = null;
        if (status.exists) {
          try { vault = openVault({ ...opts, createKey: true }); } catch (e) {
            ok = false;
            code = e?.code || "vault_error";
            message = e?.message || "Vault is unavailable.";
          }
        }
        try {
          return sendJson(res, 200, {
            ok: true,
            service: "trustfive-scanner",
            vault: {
              ...status,
              ok,
              ...(code ? { code, error: message } : {}),
              providers: vault ? vault.listProviders().length : 0,
            },
          });
        } finally {
          try { vault?.close(); } catch { /* ignore */ }
        }
      }

      if (method === "POST" && path === "/scan") {
        const body = await readJsonBody(req);
        const vault = openVault({ ...opts });
        try {
          if (Array.isArray(body.roots) && body.roots.length) {
            const rootInputs = body.roots.map((r) => (typeof r === "string" ? r : r && r.root)).filter(Boolean);
            for (const root of rootInputs) {
              if (!vault.isRootConsented(root)) {
                // File consent is also checked in runScan.
                const { isConsentGranted } = await import("./consent.js");
                if (!isConsentGranted({ dataDir, root, env, platform, vault })) throw new ConsentRequiredError(root);
              }
            }
          }
          const result = await runScan({
            vault,
            dataDir,
            roots: Array.isArray(body.roots) && body.roots.length ? body.roots : undefined,
            env,
            platform,
            validate: body.validate === undefined ? false : body.validate,
            fetchImpl,
            sleep,
            now,
            readFile,
            discover,
            kunji,
            logger: log,
          });
          return sendJson(res, 200, result);
        } finally {
          vault.close();
        }
      }

      if (method === "POST" && path === "/validate") {
        const body = await readJsonBody(req);
        const vault = openVault({ ...opts });
        try {
          const ids = Array.isArray(body.ids) ? body.ids.map(Number) : null;
          const providers = Array.isArray(body.providers) ? body.providers.map(normalizeProviderName).filter(Boolean) : null;
          const full = vault.getProviders();
          const items = full.filter((p) => (!ids || ids.includes(p.id)) && (!providers || providers.includes(p.provider)));
          if (!items.length) return sendJson(res, 400, { ok: false, code: "bad_request", error: "No matching providers to validate." });
          const results = await validateCandidates(items, { fetchImpl, sleep, now });
          const byId = new Map(items.map((p) => [p.id, p]));
          const out = [];
          for (const r of results) {
            const p = byId.get(r.item.id);
            if (!p) continue;
            if (r.skipped) {
              out.push({ id: p.id, provider: p.provider, key_hash: p.key_hash, ok: false, skipped: true, reason: r.reason });
              continue;
            }
            if (r.ok) {
              vault.setValidation(p.id, { validatedAt: r.validatedAt, identity: r.identity, scopes: r.scopes, validationError: null });
              out.push({ id: p.id, provider: p.provider, key_hash: p.key_hash, ok: true, status: r.status, validated_at: r.validatedAt, identity: r.identity, scopes: r.scopes });
            } else {
              vault.setValidation(p.id, { validationError: r.validationError });
              out.push({ id: p.id, provider: p.provider, key_hash: p.key_hash, ok: false, status: r.status, validation_error: r.validationError });
            }
          }
          return sendJson(res, 200, { ok: true, results: out, providers: vault.listProviders() });
        } finally {
          vault.close();
        }
      }

      if (method === "POST" && path === "/reset-vault") {
        const body = await readJsonBody(req);
        const out = resetVault({ dataDir, env, platform, keepKey: body.keepKey !== false });
        return sendJson(res, 200, { ok: true, ...out });
      }

      return sendJson(res, 404, { ok: false, code: "not_found", error: "Unknown scanner route." });
    } catch (e) {
      const reply = errorReply(e);
      return sendJson(res, reply.status, reply.body);
    }
  };
}

export function startScannerServer({ port = 0, host = "127.0.0.1", ...options } = {}) {
  const handler = createScannerHandler(options);
  const server = createServer((req, res) => { handler(req, res); });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      const addr = server.address();
      const actualPort = typeof addr === "object" && addr ? addr.port : port;
      resolve({
        server,
        port: actualPort,
        url: `http://${host}:${actualPort}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}
