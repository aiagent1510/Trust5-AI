import sitePermissions from "./agent/sitePermissions.cjs";

export async function requestOriginAccess(value) {
    const originPattern = sitePermissions.getOriginPattern(value);
    if (!originPattern) throw new Error("Enter a valid HTTP or HTTPS provider endpoint.");
    const granted = await chrome.permissions.request({ origins: [originPattern] });
    if (!granted) throw new Error("Chrome did not grant Trust5 access to " + originPattern + ".");
    return { granted: true, originPattern };
}

export async function requestCurrentTabSiteAccess() {
    if (!chrome?.permissions?.request || !chrome?.scripting?.executeScript) {
        throw new Error("This Chrome version does not support Trust5's per-site access flow.");
    }
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const request = sitePermissions.permissionForTab(tab);
    const granted = await chrome.permissions.request({ origins: [request.originPattern] });
    if (!granted) {
        const error = new Error("Chrome did not grant Trust5 access to " + request.host + ".");
        error.code = "PERMISSION_DENIED";
        throw error;
    }
    const existing = await chrome.scripting.executeScript({
        target: { tabId: request.tabId },
        func: () => Boolean(globalThis.__TRUST5_CONTENT_ACTIVE__),
    });
    if (!existing?.[0]?.result) {
        await chrome.scripting.executeScript({
            target: { tabId: request.tabId },
            files: ["dist/main.bundle.js"],
        });
    }
    return { tabId: request.tabId, host: request.host, originPattern: request.originPattern, granted: true };
}
