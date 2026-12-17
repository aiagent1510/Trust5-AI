"use strict";
const { isSiteAllowed } = require("./agent/agentSafety.cjs");
function getOriginPermissionPattern(value) {
    let url;
    try { url = new URL(String(value || "")); } catch (_) { return null; }
    if (!["http:", "https:"].includes(url.protocol) || !url.hostname || url.username || url.password) return null;
    return `${url.protocol}//${url.hostname}/*`;
}
async function isSiteAccessGranted({ url, mode = "any", allowedSites = [], containsPermission = async () => false }) {
    const pattern = getOriginPermissionPattern(url);
    if (!pattern || !isSiteAllowed(url, mode, allowedSites)) return false;
    return (await containsPermission(pattern)) === true;
}
function getActiveAgentTabIds({ debuggerTabId, browserAgentTabId } = {}) {
    return [...new Set([debuggerTabId, browserAgentTabId].filter(Number.isInteger))];
}
module.exports = { getOriginPermissionPattern, isSiteAccessGranted, getActiveAgentTabIds };
