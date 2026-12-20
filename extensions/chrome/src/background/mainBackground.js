import { state } from "./agent/state.js";
import { getDebuggerInstance } from "./debuggerActions.js";
import { setupAgentMessageListeners } from "./agent/communication/agentListeners.js";
import { handleReminderAlarm, restoreScheduledReminders } from "../services/work/reminderScheduler.js";
import storageManager from "../services/storage/storageManager";
import { StorageCategoryEnum } from "../services/storage/enums";
import siteAccess from "./siteAccess.cjs";
import { ALARM_NAME as UPDATE_ALARM_NAME, scheduleUpdateChecks, runScheduledUpdateCheck } from "../services/updates/updateChecks";
const { isSiteAccessGranted, getActiveAgentTabIds } = siteAccess;

// Init agent listeners
setupAgentMessageListeners();

chrome.runtime.onInstalled.addListener((details) => {
    console.log("Trust5 installed.");
    if (details?.reason === "update") chrome.storage.local.remove(["trust5ExtensionUpdateReady", "trust5GitHubUpdateAvailable"]);
    chrome.storage.local.set({ isPanelOpen: false });
    restoreScheduledReminders().catch((error) => console.warn("Could not restore Trust5 reminders:", error));
    scheduleUpdateChecks().catch((error) => console.warn("Could not schedule Trust5 update checks:", error));
});

chrome.runtime.onStartup.addListener(() => {
    restoreScheduledReminders().catch((error) => console.warn("Could not restore Trust5 reminders:", error));
    scheduleUpdateChecks().catch((error) => console.warn("Could not schedule Trust5 update checks:", error));
});

chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm?.name === UPDATE_ALARM_NAME) {
        runScheduledUpdateCheck().catch((error) => console.warn("Could not check Trust5 updates:", error));
        return;
    }
    handleReminderAlarm(alarm).catch((error) => console.warn("Could not handle Trust5 reminder:", error));
});

chrome.notifications.onClicked.addListener(() => {
    chrome.runtime.openOptionsPage();
});

// Chrome alone downloads and activates the Web Store extension package.
// Persist readiness for the UI; only the user's button calls runtime.reload().
chrome.runtime.onUpdateAvailable.addListener((details) => {
    const version = typeof details?.version === "string" ? details.version : "available";
    chrome.storage.local.set({ trust5ExtensionUpdateReady: version });
    chrome.notifications.create("trust5-extension-update-ready", {
        type: "basic", iconUrl: chrome.runtime.getURL("images/icon128.png"),
        title: "Trust5 update ready · " + version,
        message: "Chrome downloaded the update. Open Trust5 and choose Update & restart when ready.", priority: 1,
    });
});

async function hasSiteAccess(url) {
    try {
        const [mode, allowedSites] = await Promise.all([
            storageManager.getValue(StorageCategoryEnum.Preferences, "sitePermissionMode").catch(() => "any"),
            storageManager.getValue(StorageCategoryEnum.Preferences, "allowedSites").catch(() => []),
        ]);
        return isSiteAccessGranted({
            url,
            mode: mode || "any",
            allowedSites: Array.isArray(allowedSites) ? allowedSites : [],
            containsPermission: (pattern) => chrome.permissions.contains({ origins: [pattern] }),
        });
    } catch (_) { return false; }
}

async function injectContentScriptForTab(tab) {
    if (!tab?.id || !(await hasSiteAccess(tab.url))) return false;
    try {
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["main.bundle.js"] });
        return true;
    } catch (error) {
        console.warn("Trust5 could not start browser controls on this tab. Check its site permission and reload the page:", error?.message || error);
        return false;
    }
}

chrome.action.onClicked.addListener((tab) => {
    if (tab?.id !== undefined) chrome.sidePanel.open({ tabId: tab.id }).catch((error) => console.warn("Could not open Trust5 side panel:", error));
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (state.browserAgentTabId !== tabId || changeInfo.status !== "complete") return;
    injectContentScriptForTab(tab).then((injected) => {
        if (!injected) {
            state.browserAgentTabId = null;
            if (state.debuggerHandler?.tabId === tabId) cleanupDebuggerHandler(true);
            chrome.runtime.sendMessage({ type: "TRUST5_SITE_ACCESS_REQUIRED", tabId });
        }
    });
});

function revalidateAgentTabAccess() {
    const tabIds = getActiveAgentTabIds({ debuggerTabId: state.debuggerHandler?.tabId, browserAgentTabId: state.browserAgentTabId });
    for (const tabId of tabIds) {
        chrome.tabs.get(tabId, (tab) => {
            if (chrome.runtime.lastError || !tab) {
                if (state.browserAgentTabId === tabId) state.browserAgentTabId = null;
                if (state.debuggerHandler?.tabId === tabId) cleanupDebuggerHandler(true);
                return;
            }
            hasSiteAccess(tab.url).then((allowed) => {
                if (allowed) return;
                chrome.tabs.sendMessage(tabId, { type: "TRUST5_DISABLE_CONTENT_SCRIPT" }, () => void chrome.runtime.lastError);
                if (state.browserAgentTabId === tabId) {
                    state.browserAgentTabId = null;
                    chrome.runtime.sendMessage({ type: "TRUST5_SITE_ACCESS_REQUIRED", tabId });
                }
                if (state.debuggerHandler?.tabId === tabId) cleanupDebuggerHandler(true);
            }).catch(() => {
                if (state.browserAgentTabId === tabId) state.browserAgentTabId = null;
                if (state.debuggerHandler?.tabId === tabId) cleanupDebuggerHandler(true);
            });
        });
    }
}

chrome.permissions.onRemoved.addListener(revalidateAgentTabAccess);
chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "local" && Object.prototype.hasOwnProperty.call(changes, StorageCategoryEnum.Preferences)) {
        // Site policy lives inside the preferences record; recheck on every preference update.
        revalidateAgentTabAccess();
        scheduleUpdateChecks().catch((error) => console.warn("Could not refresh Trust5 update schedule:", error));
    }
});

chrome.runtime.onMessage.addListener((message, _, sendResponse) => {
    if (message.type === "PANEL_OPENED") {
        console.log("Side panel opened via message");
        state.isPanelOpen = true;
        chrome.storage.local.set({ isPanelOpen: true });

        if (!state.isCopilotMode) initializeDebuggerHandler();
        else console.log("In assistant mode - browser controls stay unloaded until the user starts Browser agent.");

        sendResponse({ status: "Polling started" });
        return true;
    } else if (message.type === "TRUST5_ENABLE_BROWSER_AGENT") {
        state.browserAgentTabId = Number.isInteger(message.tabId) ? message.tabId : null;
        sendResponse({ active: state.browserAgentTabId !== null });
        return true;
    } else if (message.type === "TRUST5_DISABLE_BROWSER_AGENT") {
        if (state.browserAgentTabId === message.tabId) {
            chrome.tabs.sendMessage(message.tabId, { type: "TRUST5_DISABLE_CONTENT_SCRIPT" }, () => void chrome.runtime.lastError);
            state.browserAgentTabId = null;
        }
        sendResponse({ active: false });
        return true;
    } else if (message.type === "PANEL_CLOSED") {
        console.log("Side panel closed via message");
        state.isPanelOpen = false;
        chrome.storage.local.set({ isPanelOpen: false });
        if (state.browserAgentTabId !== null) {
            chrome.tabs.sendMessage(state.browserAgentTabId, { type: "TRUST5_DISABLE_CONTENT_SCRIPT" }, () => void chrome.runtime.lastError);
            state.browserAgentTabId = null;
        }

        cleanupDebuggerHandler();

        sendResponse({ status: "Polling stopped" });
        return true;
    }
});

export async function initializeDebuggerHandler() {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!activeTab || !(await hasSiteAccess(activeTab.url))) {
        console.info("Debugger not attached: grant Trust5 access to the current site before using browser controls.");
        if (state.debuggerHandler) await cleanupDebuggerHandler(true);
        return false;
    }
    if (state.debuggerHandler && state.debuggerHandler.tabId !== activeTab.id) await cleanupDebuggerHandler(true);
    if (state.debuggerHandler) {
        console.log("Debugger already initialized, performing health check...");
        const isHealthy = await verifyDebuggerHealth();
        if (isHealthy) return true;
        console.log("Existing debugger is unhealthy, reinitializing...");
        await cleanupDebuggerHandler();
    }

    console.log("Initializing debugger handler");

    try {
        state.debuggerHandler = getDebuggerInstance();

        await state.debuggerHandler.initialize(activeTab.id);

        console.log(
            "Debugger successfully initialized with tab:",
            activeTab.id
        );

        setupTabEventListeners();

        await verifyDebuggerAttachment();

        return true;
    } catch (error) {
        console.error("Failed to initialize debugger:", error);

        await attemptDebuggerRecovery();

        return false;
    }
}

async function verifyDebuggerHealth() {
    if (!state.debuggerHandler || !state.debuggerHandler.isAttached) {
        return false;
    }

    try {
        const result = await state.debuggerHandler.executeCommand(
            "Runtime.evaluate",
            { expression: "1+1" }
        );
        return result === 2;
    } catch (error) {
        console.warn("Debugger health check failed:", error);
        return false;
    }
}

async function verifyDebuggerAttachment() {
    if (!state.debuggerHandler || !state.debuggerHandler.isAttached) {
        throw new Error("Debugger is not attached");
    }

    try {
        await state.debuggerHandler.executeCommand("Runtime.evaluate", {
            expression: "console.log('Debugger attachment test')",
        });
        console.log("Debugger attachment verified");
        return true;
    } catch (error) {
        console.error("Debugger attachment verification failed:", error);
        state.debuggerHandler.isAttached = false;
        return false;
    }
}

async function attemptDebuggerRecovery() {
    console.log("Attempting debugger recovery...");

    try {
        await cleanupDebuggerHandler(true);

        await new Promise((resolve) => setTimeout(resolve, 500));

        state.debuggerHandler = getDebuggerInstance();

        const [activeTab] = await chrome.tabs.query({
            active: true,
            currentWindow: true,
        });
        if (!activeTab || !(await hasSiteAccess(activeTab.url))) {
            throw new Error("Site permission is required before debugger recovery");
        }

        await state.debuggerHandler.initialize(activeTab.id);

        console.log("Debugger recovery successful");

        return true;
    } catch (error) {
        console.error("Debugger recovery failed:", error);

        state.debuggerHandler = null;

        return false;
    }
}

function setupTabEventListeners() {
    chrome.tabs.onUpdated.removeListener(handleTabUpdated);
    chrome.tabs.onRemoved.removeListener(handleTabRemoved);

    chrome.tabs.onUpdated.addListener(handleTabUpdated);
    chrome.tabs.onRemoved.addListener(handleTabRemoved);

    console.log("Tab event listeners setup complete");
}

function handleTabUpdated(tabId, changeInfo, tab) {
    if (tabId !== state.activeTabId) return;

    console.log("Active tab updated:", changeInfo);

    if (changeInfo.url && state.activeTabUrl !== changeInfo.url) {
        console.log(
            "Tab URL changed from",
            state.activeTabUrl,
            "to",
            changeInfo.url
        );
        state.activeTabUrl = changeInfo.url;

        verifyDebuggerAttachment().catch(() => {
            console.log(
                "Debugger attachment lost after URL change, reinitializing..."
            );
            initializeDebuggerHandler();
        });
    }

    if (changeInfo.status === "complete") {
        console.log("Tab finished loading, verifying debugger...");
        verifyDebuggerAttachment().catch((error) => {
            console.error(
                "Debugger verification failed after tab load:",
                error
            );
            initializeDebuggerHandler();
        });
    }
}

function handleTabRemoved(tabId, removeInfo) {
    if (tabId !== state.activeTabId) return;

    console.log("Active tab was closed:", removeInfo);

    cleanupDebuggerHandler(true);
}

export async function cleanupDebuggerHandler(force = false) {
    if (!state.debuggerHandler && !force) {
        console.log("No debugger handler to clean up");
        return true;
    }

    console.log("Cleaning up debugger handler");

    try {
        if (state.debuggerHandler) {
            await state.debuggerHandler.cleanup();
        }

        chrome.tabs.onUpdated.removeListener(handleTabUpdated);
        chrome.tabs.onRemoved.removeListener(handleTabRemoved);

        state.debuggerHandler = null;

        console.log("Debugger cleaned up successfully");
        return true;
    } catch (error) {
        console.error("Error cleaning up debugger:", error);

        if (!force) {
            console.log("Attempting forced cleanup...");

            state.debuggerHandler = null;

            chrome.tabs.onUpdated.removeListener(handleTabUpdated);
            chrome.tabs.onRemoved.removeListener(handleTabRemoved);

            return false;
        }

        return false;
    }
}
