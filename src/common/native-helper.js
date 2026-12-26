// Start the local Trust5 helper from the extension, without asking the user to
// double-click a file. The installer/helper registers the Chrome native host
// "com.trust5.helper"; connectNative wakes it, and the host starts the helper
// if it is not already healthy. Only loopback helpers are auto-started.

import { helperCandidates } from "./service-pair.js";

export const HELPER_NATIVE_HOST = "com.trust5.helper";

/** True when the local helper answers /health as the Trust5 service. */
export async function isHelperHealthy(baseUrl, { fetchImpl = globalThis.fetch, timeoutMs = 1500 } = {}) {
  if (typeof fetchImpl !== "function") return false;
  const url = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(url)) return false;
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch { /* ignore */ } }, Math.max(200, Number(timeoutMs) || 1500));
  try {
    const res = await fetchImpl(`${url}/health`, { cache: "no-store", signal: ctrl.signal });
    if (!res || !res.ok) return false;
    const body = await res.json();
    return !!(body && body.ok === true && body.service === "trust5-service");
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Ask Chrome to launch the registered native host, which starts the helper and
 * replies when it is healthy. Returns true only on an ok reply. Safe in any
 * page: missing runtime, missing native host or timeout all resolve false.
 */
export function startHelperViaNative({ runtime = globalThis.chrome?.runtime, timeoutMs = 12000 } = {}) {
  return new Promise((resolve) => {
    let done = false;
    let port = null;
    let timer = null;
    const finish = (ok) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      try { port?.disconnect(); } catch { /* already gone */ }
      resolve(!!ok);
    };
    try {
      if (!runtime || typeof runtime.connectNative !== "function") return finish(false);
      port = runtime.connectNative(HELPER_NATIVE_HOST);
      if (!port || typeof port.onMessage?.addListener !== "function") return finish(false);
      port.onMessage.addListener((msg) => {
        if (msg && msg.ok === true) finish(true);
        else finish(false);
      });
      port.onDisconnect.addListener(() => {
        // Reading lastError stops Chrome from logging an unchecked error when
        // the host is not installed. The reply may already have been handled.
        void runtime.lastError;
        finish(false);
      });
      timer = setTimeout(() => finish(false), Math.max(1000, Number(timeoutMs) || 12000));
      try { port.postMessage({ type: "start" }); } catch { /* host ignores input */ }
    } catch {
      finish(false);
    }
  });
}

/**
 * Make sure a loopback helper is running: if /health fails, wake it through
 * the native host and wait until /health answers. Never starts anything for a
 * saved non-local service URL. Testable with injected fetch/start/wait.
 */
export async function ensureHelperRunning({
  saved = {},
  fetchImpl = globalThis.fetch,
  startNative = () => startHelperViaNative({}),
  healthTimeoutMs = 1500,
  waitMs = 6000,
  pollMs = 300,
  wait = (ms) => new Promise((r) => setTimeout(r, ms)),
} = {}) {
  const candidates = helperCandidates(saved);
  if (!candidates.length) return { ok: false, started: false, reason: "not-local" };
  for (const baseUrl of candidates) {
    if (await isHelperHealthy(baseUrl, { fetchImpl, timeoutMs: healthTimeoutMs })) {
      return { ok: true, started: false, baseUrl };
    }
  }
  let started = false;
  try {
    started = !!(await startNative());
  } catch {
    started = false;
  }
  if (!started) return { ok: false, started: false };
  const deadline = Date.now() + Math.max(0, Number(waitMs) || 0);
  do {
    for (const baseUrl of candidates) {
      if (await isHelperHealthy(baseUrl, { fetchImpl, timeoutMs: healthTimeoutMs })) {
        return { ok: true, started: true, baseUrl };
      }
    }
    if (Date.now() >= deadline) break;
    await wait(pollMs);
  } while (Date.now() < deadline);
  return { ok: false, started: true };
}
