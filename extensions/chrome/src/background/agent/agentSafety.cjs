/**
 * Safety limits for browser-agent execution.
 * Kept free of browser APIs so the policy can be regression-tested in Node.
 */
const MAX_AGENT_ITERATIONS = 30;

const APPROVAL_REQUIRED_ACTIONS = new Set([
    "type", "key", "hold_key", "left_click", "double_click", "triple_click",
    "right_click", "middle_click", "left_click_drag", "left_mouse_down", "left_mouse_up",
]);

function requiresUserApproval(actionName) {
    return APPROVAL_REQUIRED_ACTIONS.has(String(actionName || "").toLowerCase());
}

function normalizeSiteRule(value) {
    try {
        const text = String(value || "").trim();
        const parsed = new URL(/^[a-z]+:\/\//i.test(text) ? text : "https://" + text);
        if (parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) return null;
        return parsed.hostname.toLowerCase().replace(/^www\./, "");
    } catch (_) { return null; }
}

function isSiteAllowed(url, mode = "any", allowedSites = []) {
    let parsed;
    try { parsed = new URL(url); } catch (_) { return false; }
    if (!["http:", "https:"].includes(parsed.protocol)) return false;
    if (mode !== "allowlist") return true;
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    return Array.isArray(allowedSites) && allowedSites.some((rule) => {
        const normalized = normalizeSiteRule(rule);
        return normalized && (host === normalized || host.endsWith("." + normalized));
    });
}

function hasReachedAgentIterationLimit(iterationCount, limit = MAX_AGENT_ITERATIONS) {
    return Number.isInteger(iterationCount) &&
        Number.isInteger(limit) &&
        limit > 0 &&
        iterationCount >= limit;
}

module.exports = { MAX_AGENT_ITERATIONS, APPROVAL_REQUIRED_ACTIONS, requiresUserApproval, hasReachedAgentIterationLimit, normalizeSiteRule, isSiteAllowed };
