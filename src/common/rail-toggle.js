// Bottom-rail icon toggles: the same icon opens its page on the first click
// and closes that page on the next click. Pure URL matching helpers.

/** URL without its #hash and ?query, for comparing extension pages. */
export function basePageUrl(url) {
  return String(url || "").split("#")[0].split("?")[0];
}

/** True when tabUrl is the extension page pageUrl (any hash or query). */
export function isExtensionPageUrl(tabUrl, pageUrl) {
  if (!tabUrl || !pageUrl) return false;
  return basePageUrl(tabUrl) === basePageUrl(pageUrl);
}

/**
 * True when tabUrl is the local router dashboard for rootUrl. Both loopback
 * names (127.0.0.1 and localhost) count as the same router on the same port.
 */
export function isRouterDashboardUrl(tabUrl, rootUrl) {
  try {
    const url = new URL(String(tabUrl || ""));
    const root = new URL(String(rootUrl || "http://127.0.0.1:4000"));
    if (!/^https?:$/.test(url.protocol)) return false;
    const loop = new Set(["127.0.0.1", "localhost", "[::1]"]);
    const u = url.hostname.toLowerCase();
    const r = root.hostname.toLowerCase();
    const hostOk = u === r || (loop.has(u) && loop.has(r));
    const port = url.port || (url.protocol === "https:" ? "443" : "80");
    const rootPort = root.port || (root.protocol === "https:" ? "443" : "80");
    return hostOk && port === rootPort;
  } catch {
    return false;
  }
}
