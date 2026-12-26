// Connect Trust5 to the local Windows Companion without making the user copy a
// pairing token. The Companion binds to 127.0.0.1 and its GET /v1/pair route
// returns the generated token only with the custom x-trust5-pair header from a
// loopback Host. It sends no CORS header, so normal websites cannot read it.
// Pairing also tells the Companion the exact extension id for its allowlist.

import { isExtensionId } from "./service-pair.js";

export const DEFAULT_COMPANION_URL = "http://127.0.0.1:43127";
export const COMPANION_PAIR_PATH = "/v1/pair";
export const COMPANION_PAIR_HEADER = "x-trust5-pair";
export const COMPANION_EXTENSION_ID_HEADER = "x-trust5-extension-id";
const MIN_TOKEN_LENGTH = 16;

function cleanBaseUrl(value) {
  return String(value || "").trim().replace(/\/+$/, "");
}

export function isLoopbackCompanionUrl(value) {
  return /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(cleanBaseUrl(value));
}

export function companionCandidates(saved = {}) {
  const out = [];
  const savedUrl = cleanBaseUrl(saved && saved.baseUrl);
  if (savedUrl) {
    if (!isLoopbackCompanionUrl(savedUrl)) return out;
    out.push(savedUrl);
  }
  if (!out.includes(DEFAULT_COMPANION_URL)) out.push(DEFAULT_COMPANION_URL);
  return out;
}

export async function pairWithLocalCompanion({ saved = {}, extensionId = "", fetchImpl = globalThis.fetch, timeoutMs = 2500 } = {}) {
  if (typeof fetchImpl !== "function") return null;
  const headers = { [COMPANION_PAIR_HEADER]: "1" };
  if (isExtensionId(extensionId)) headers[COMPANION_EXTENSION_ID_HEADER] = String(extensionId);
  for (const baseUrl of companionCandidates(saved)) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => { try { ctrl.abort(); } catch { /* ignore */ } }, Math.max(200, Number(timeoutMs) || 2500));
    try {
      const res = await fetchImpl(`${baseUrl}${COMPANION_PAIR_PATH}`, { method: "GET", headers, cache: "no-store", signal: ctrl.signal });
      if (!res || !res.ok) continue;
      const body = await res.json();
      if (!body || body.ok !== true || body.service !== "trust5-companion") continue;
      const token = typeof body.token === "string" ? body.token.trim() : "";
      if (token.length < MIN_TOKEN_LENGTH) continue;
      return {
        baseUrl: isLoopbackCompanionUrl(body.baseUrl) ? cleanBaseUrl(body.baseUrl) : baseUrl,
        token,
        scanner: body.scanner && body.scanner.connected === true ? { connected: true, endpoint: String(body.scanner.endpoint || "/v1/system/scan") } : { connected: false },
      };
    } catch {
      /* try the next loopback address */
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}
