"use strict";
function normalizeAllowedDomain(value) {
    const raw = String(value || "").trim().toLowerCase();
    if (!raw || raw.length > 253 || /\s/.test(raw)) return "";
    let parsed;
    try { parsed = new URL(raw.includes("://") ? raw : "https://" + raw); }
    catch (_) { return ""; }
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password ||
        parsed.search || parsed.hash || parsed.port || (parsed.pathname !== "/" && parsed.pathname !== "")) return "";
    let hostname = parsed.hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
    if (!hostname || hostname.includes(":") || hostname === "localhost" || /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) return "";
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
