"use strict";
function normalizeAllowedDomain(value) {
    const raw = String(value || "").trim().toLowerCase();
    if (!raw || raw.length > 253 || /[\\s/@?#]/.test(raw)) return "";
    let hostname;
    try { hostname = new URL(raw.includes("://") ? raw : "https://" + raw).hostname.toLowerCase(); }
    catch (_) { return ""; }
    hostname = hostname.replace(/^www\\./, "").replace(/\\.$/, "");
    if (!hostname || hostname.includes(":") || hostname === "localhost" || /^\\d{1,3}(\\.\\d{1,3}){3}$/.test(hostname)) return "";
    return hostname;
}
function isAllowedSite(targetUrl, allowedSites = []) {
    let url;
    try { url = new URL(String(targetUrl || "")); } catch (_) { return false; }
    if (!["http:", "https:"].includes(url.protocol)) return false;
    const host = normalizeAllowedDomain(url.hostname);
    if (!host) return false;
    const domains = (Array.isArray(allowedSites) ? allowedSites : [])
        .map(normalizeAllowedDomain).filter(Boolean);
    return domains.some((domain) => host === domain || host.endsWith("." + domain));
}
module.exports = { normalizeAllowedDomain, isAllowedSite };
