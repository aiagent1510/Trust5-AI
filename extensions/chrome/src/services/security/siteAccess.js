import storageManager from "../storage/storageManager";
import { StorageCategoryEnum } from "../storage/enums";
import { checkSiteAccess } from "./sitePermissionsUtils.cjs";

/**
 * Grant optional host access for one website and inject the page controller.
 * Call this directly from a user click handler so Chrome can show its grant prompt.
 */
export async function ensureSiteAccessForTab(tabId) {
    if (tabId === null || tabId === undefined) throw new Error("No active browser tab was found.");
    const tab = await chrome.tabs.get(tabId);
    const url = tab?.url || tab?.pendingUrl || "";
    const preferences = await storageManager.getCategoryValues(StorageCategoryEnum.Preferences);
    const access = checkSiteAccess(url, preferences);
    if (!access.allowed) {
        if (access.reason === "allowlist") {
            throw new Error("This website (" + access.domain + ") is not on your Trust5 site allowlist. Add it under Settings > Site permissions, or choose Work on any website.");
        }
        throw new Error("Trust5 can use its browser agent only on http or https web pages.");
    }
    let granted = await chrome.permissions.contains({ origins: [access.pattern] });
    if (!granted) {
        granted = await chrome.permissions.request({ origins: [access.pattern] });
    }
    if (!granted) {
        throw new Error("Chrome site access was not granted for " + access.domain + ".");
    }
    const response = await chrome.runtime.sendMessage({ type: "ENSURE_SITE_CONTENT", tabId });
    if (response && response.injected === false) {
        throw new Error("Trust5 could not add its page controller to this tab. Reload the page and try again.");
    }
    return { granted: true, domain: access.domain, origin: access.pattern };
}
