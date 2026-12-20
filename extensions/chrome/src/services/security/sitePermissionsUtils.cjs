const WEB_PROTOCOLS = new Set(["http:", "https:"]);

function normalizeDomain(value) {
    if (typeof value !== "string") return "";
    const raw = value.trim().toLowerCase();
    if (!raw) return "";
    try {
        const parsed = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : "https://" + raw);
        if (parsed.username || parsed.password) return "";
        if (parsed.pathname !== "/" && parsed.pathname !== "") return "";
        return parsed.hostname.toLowerCase().replace(/^www\./, "");
    } catch (_) {
        return "";
    }
}

function domainFromUrl(urlString) {
    if (typeof urlString !== "string" || !urlString.trim()) return "";
    try {
        const parsed = new URL(urlString);
        if (!WEB_PROTOCOLS.has(parsed.protocol) || parsed.username || parsed.password) return "";
        return parsed.hostname.toLowerCase().replace(/^www\./, "");
    } catch (_) {
        return "";
    }
}

function hostMatchesDomain(host, rule) {
    const normalizedHost = String(host || "").toLowerCase().replace(/^www\./, "");
    const normalizedRule = normalizeDomain(rule);
    if (!normalizedHost || !normalizedRule) return false;
    return normalizedHost === normalizedRule || normalizedHost.endsWith("." + normalizedRule);
}

function originPatternForUrl(urlString) {
    try {
        const parsed = new URL(urlString);
        if (!WEB_PROTOCOLS.has(parsed.protocol) || parsed.username || parsed.password) return null;
        const hostname = parsed.hostname.toLowerCase();
        if (!hostname) return null;
        return parsed.protocol + "//" + hostname + "/*";
    } catch (_) {
        return null;
    }
}

function checkSiteAccess(urlString, preferences = {}) {
    const pattern = originPatternForUrl(urlString);
    const domain = domainFromUrl(urlString);
    if (!pattern || !domain) {
        return { allowed: false, reason: "unsupported_url", domain: "", pattern: "" };
    }
    const mode = preferences.sitePermissionMode === "allowlist" ? "allowlist" : "any";
    if (mode === "allowlist") {
        const rules = Array.isArray(preferences.allowedSites) ? preferences.allowedSites : [];
        if (!rules.some((rule) => hostMatchesDomain(domain, rule))) {
            return { allowed: false, reason: "allowlist", domain, pattern };
        }
    }
    return { allowed: true, reason: "", domain, pattern };
}

module.exports = {
    WEB_PROTOCOLS,
    normalizeDomain,
    domainFromUrl,
    hostMatchesDomain,
    originPatternForUrl,
    checkSiteAccess,
};
