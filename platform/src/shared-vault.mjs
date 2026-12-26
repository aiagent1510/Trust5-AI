// Client for the shared Trust5 vault owned by the local helper.
//
// Trust5 Desktop does not keep a second copy of provider keys. Providers that
// come from the shared vault are marked with credentialRef "shared:<id>" and
// their key is read from the helper on demand. Providers added in the desktop
// app are written to the same vault so the Chrome extension sees them through
// the Trust5 native bridge.
//
// Only loopback helper URLs are accepted. The bearer token is read from a
// local token file and is never sent to a remote host or returned to callers.

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { resolveDataDir } from "../../service/data-dir.mjs";

export function isLoopbackUrl(value) {
  const url = String(value || "").trim().replace(/\/+$/, "");
  return /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(url);
}

function candidateTokenFiles({ dataDir, tokenFile, tokenFiles, rootDir } = {}) {
  const files = [];
  for (const f of [tokenFile, ...(Array.isArray(tokenFiles) ? tokenFiles : [])]) if (f) files.push(resolve(String(f)));
  if (dataDir) {
    const dir = resolve(String(dataDir));
    files.push(join(dir, "token.txt"));
    files.push(join(dir, "..", ".service-data", "token.txt"));
    files.push(join(dir, ".service-data", "token.txt"));
  }
  if (rootDir) {
    // The helper keeps its stable data in %APPDATA%\TrustFive (or ~/.trustfive).
    // Older installs kept the token in .service-data; both are tried.
    files.push(join(resolveDataDir({ rootDir }), "token.txt"));
    files.push(join(resolve(String(rootDir)), ".service-data", "token.txt"));
  }
  return [...new Set(files)];
}

export function createSharedVaultClient({
  helperUrl = "http://127.0.0.1:47800",
  dataDir = "",
  tokenFile = "",
  tokenFiles = [],
  rootDir = "",
  fetchImpl = globalThis.fetch,
  timeoutMs = 2000,
} = {}) {
  const baseUrl = String(helperUrl || "").trim().replace(/\/+$/, "");
  const allowed = isLoopbackUrl(baseUrl) && typeof fetchImpl === "function";
  const files = candidateTokenFiles({ dataDir, tokenFile, tokenFiles, rootDir });

  function readToken() {
    for (const file of files) {
      try {
        if (!existsSync(file)) continue;
        const token = readFileSync(file, "utf8").trim();
        if (token.length >= 16) return token;
      } catch { /* try the next candidate */ }
    }
    return "";
  }

  async function call(path, { method = "GET", body, timeout = timeoutMs } = {}) {
    if (!allowed) return null;
    const token = readToken();
    if (!token) return null;
    const ctrl = new AbortController();
    const timer = setTimeout(() => { try { ctrl.abort(); } catch { /* ignore */ } }, Math.max(200, Number(timeout) || timeoutMs));
    try {
      const res = await fetchImpl(`${baseUrl}${path}`, {
        method,
        headers: {
          accept: "application/json",
          authorization: `Bearer ${token}`,
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        cache: "no-store",
        signal: ctrl.signal,
      });
      let json = null;
      try { json = await res.json(); } catch { /* empty reply */ }
      return { ok: res.ok, status: res.status, body: json || {} };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    helperUrl: baseUrl,
    allowed,
    tokenFiles: files,
    async status() {
      const res = await call("/health", { timeout: 1000 });
      if (!res || !res.ok) return { available: false, vault: { exists: false, locked: true } };
      const body = res.body || {};
      const up = body.ok === true && body.service === "trust5-service";
      return {
        available: up,
        version: body.version || "",
        vault: { exists: !!(body.vault && body.vault.exists), locked: !(body.vault && body.vault.locked === false) },
      };
    },
    async listProviders() {
      const res = await call("/providers");
      return res && res.ok && Array.isArray(res.body.providers) ? res.body.providers : [];
    },
    /** Full records, including keys. Null when the helper is off or the vault is locked. */
    async exportProviders() {
      const res = await call("/bridge/providers");
      return res && res.ok && Array.isArray(res.body.providers) ? res.body.providers : null;
    },
    async getProviderSecret(id) {
      const list = await this.exportProviders();
      if (!list) return null;
      const want = String(id || "").trim().toLowerCase();
      return list.find((p) => String(p && p.id || "").toLowerCase() === want) || null;
    },
    async upsertProvider(input) {
      const res = await call("/providers", { method: "POST", body: input || {} });
      return !!(res && res.ok);
    },
    async removeProvider(id) {
      const res = await call(`/providers/${encodeURIComponent(String(id || ""))}`, { method: "DELETE" });
      return !!(res && res.ok);
    },
  };
}
