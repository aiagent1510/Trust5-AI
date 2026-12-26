// Connect Trust5 to the local helper (service/server.mjs) without making the
// user copy the token from .service-data/token.txt.
//
// The helper listens only on 127.0.0.1. GET /pair returns its token only when
// the caller sends the custom x-trust5-pair header and the Host is loopback.
// The helper sends no CORS header for /pair, so a normal website cannot read
// the reply. The extension has host permission for 127.0.0.1 and can.
//
// Pairing only ever talks to a loopback helper. A saved non-local service URL
// is left alone; that setup still uses its own token in Settings.

export const DEFAULT_HELPER_URL = "http://127.0.0.1:47800";
export const HELPER_PAIR_PATH = "/pair";
export const HELPER_PAIR_HEADER = "x-trust5-pair";
export const HELPER_PAIR_HEADER_VALUE = "1";
export const HELPER_EXTENSION_ID_HEADER = "x-trust5-extension-id";
const MIN_TOKEN_LENGTH = 16;
const EXTENSION_ID_RE = /^[a-p]{32}$/;

export function isExtensionId(value) {
  return EXTENSION_ID_RE.test(String(value || ""));
}

function cleanBaseUrl(value) {
  return String(value || "").trim().replace(/\/+$/, "");
}

/** True for http://127.0.0.1:port, http://localhost:port or http://[::1]:port. */
export function isLoopbackHelperUrl(value) {
  const url = cleanBaseUrl(value);
  return /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(url);
}

/** Candidate helper URLs to try, in order. Never includes a non-local host. */
export function helperCandidates(saved = {}) {
  const out = [];
  const savedUrl = cleanBaseUrl(saved && saved.baseUrl);
  if (savedUrl) {
    if (!isLoopbackHelperUrl(savedUrl)) return out;
    out.push(savedUrl);
  }
  if (!out.includes(DEFAULT_HELPER_URL)) out.push(DEFAULT_HELPER_URL);
  return out;
}

async function fetchJson(fetchImpl, url, options, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch { /* ignore */ } }, Math.max(200, Number(timeoutMs) || 2500));
  try {
    const res = await fetchImpl(url, { ...options, signal: ctrl.signal });
    if (!res || !res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Ask a running local helper for its token. Returns { baseUrl, token } on
 * success, or null when no helper answers. Never throws.
 */
export async function pairWithLocalHelper({ saved = {}, extensionId = "", fetchImpl = globalThis.fetch, timeoutMs = 2500 } = {}) {
  if (typeof fetchImpl !== "function") return null;
  const headers = { [HELPER_PAIR_HEADER]: HELPER_PAIR_HEADER_VALUE };
  // The helper saves this id so the Windows launcher can open Trust5 directly
  // and start a scan with no extra clicks. It is not a secret.
  if (isExtensionId(extensionId)) headers[HELPER_EXTENSION_ID_HEADER] = String(extensionId);
  for (const baseUrl of helperCandidates(saved)) {
    const body = await fetchJson(
      fetchImpl,
      `${baseUrl}${HELPER_PAIR_PATH}`,
      { method: "GET", headers, cache: "no-store" },
      timeoutMs,
    );
    if (!body || body.ok !== true || body.service !== "trust5-service") continue;
    const token = typeof body.token === "string" ? body.token.trim() : "";
    if (token.length < MIN_TOKEN_LENGTH) continue;
    return { baseUrl, token };
  }
  return null;
}
