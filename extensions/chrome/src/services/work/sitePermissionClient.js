import sitePermissions from "../../background/agent/sitePermissions.cjs";

export async function hasOriginAccess(value) {
    const originPattern = sitePermissions.getOriginPattern(value);
    if (!originPattern) return false;
    return chrome.permissions.contains({ origins: [originPattern] });
}

export async function requestOriginAccess(value) {
    const originPattern = sitePermissions.getOriginPattern(value);
    if (!originPattern) throw new Error("Enter a valid HTTP or HTTPS provider endpoint.");
    const granted = await chrome.permissions.request({ origins: [originPattern] });
    if (!granted) throw new Error("Chrome did not grant Trust5 access to " + originPattern + ".");
    return { granted: true, originPattern };
}

export async function requestWebsiteAccess(value) {
    const originPattern = sitePermissions.getOriginPattern(value);
    if (!originPattern) throw new Error("Enter a valid HTTP or HTTPS website address.");
    const granted = await chrome.permissions.request({ origins: [originPattern] });
    if (!granted) throw new Error("Chrome did not grant Trust5 access to " + originPattern + ".");
    const tabs = await chrome.tabs.query({ url: originPattern });
    let injectedCount = 0;
    for (const tab of tabs) {
        if (!Number.isInteger(tab.id)) continue;
        const existing = await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            func: () => Boolean(globalThis.__TRUST5_CONTENT_ACTIVE__),
        });
        if (!existing?.[0]?.result) {
            await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["dist/main.bundle.js"] });
            injectedCount += 1;
        }
    }
    return { granted: true, originPattern, host: new URL(value).hostname, injectedCount };
}

export async function requestCurrentTabSiteAccess(tabInput = null) {
    if (!chrome?.permissions?.request || !chrome?.scripting?.executeScript) {
        throw new Error("This Chrome version does not support Trust5's per-site access flow.");
    }
    const tab = tabInput || (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
    const request = sitePermissions.permissionForTab(tab);
    // Invoke the permission prompt before awaiting anything when a tab is
    // supplied by the click handler, preserving Chrome's user-gesture context.
    const permissionRequest = chrome.permissions.request({ origins: [request.originPattern] });
    const granted = await permissionRequest;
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
