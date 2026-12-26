// Bridge build-time extension allowlist. The default ID is the fixed
// development/TrustFive extension ID from versions.lock.json (the manifest
// carries the matching "key"). A store build replaces this ID at build time.
// TRUST5_ALLOWED_EXTENSION_IDS can add ids for local development only.

export const HOST_NAME = "co.uk.trustfive.bridge";
export const BRIDGE_VERSION = "0.1.0";
export const DEFAULT_EXTENSION_ID = "ffbhpfbnjblaomhnaokegekcbaglbolb";
export const STORE_EXTENSION_ID = "kephadopoalnodjmibogekilhfcoahbg";
export const MAX_MESSAGE_BYTES = 1024 * 1024;

export function isValidExtensionId(value) {
  return /^[a-p]{32}$/.test(String(value || ""));
}

export function resolveAllowedIds(env = process.env) {
  const ids = [];
  const add = (value) => {
    const text = String(value || "").trim();
    if (isValidExtensionId(text) && !ids.includes(text)) ids.push(text);
  };
  add(DEFAULT_EXTENSION_ID);
  add(STORE_EXTENSION_ID);
  for (const part of String(env.TRUST5_ALLOWED_EXTENSION_IDS || "").split(/[,\s]+/)) add(part);
  return ids;
}

function extractOriginId(text) {
  const value = String(text || "");
  const m = /chrome-extension:\/\/([a-p]{32})\/?/.exec(value);
  return m ? m[1] : "";
}

/**
 * Check the caller Chrome identifies. Chrome passes the extension origin in
 * argv and some versions set CHROME_EXTENSION_ID. If an id is present and not
 * in the allowlist, the bridge must exit non-zero without replying.
 */
export function verifyCaller({ env = process.env, argv = [], allowedIds = resolveAllowedIds(env) } = {}) {
  const candidates = [];
  const fromEnv = String(env.CHROME_EXTENSION_ID || env.TRUST5_EXTENSION_ID || "").trim();
  if (fromEnv) candidates.push(fromEnv);
  for (const arg of argv) {
    const id = extractOriginId(arg);
    if (id) candidates.push(id);
  }
  if (!allowedIds.length) return { ok: false, extensionId: "", reason: "no_allowlist" };
  for (const id of candidates) {
    if (!allowedIds.includes(id)) return { ok: false, extensionId: id, reason: "caller_not_allowed" };
  }
  return { ok: true, extensionId: candidates[0] || allowedIds[0], reason: "allowed" };
}
