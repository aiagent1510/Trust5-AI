
let trust5UpdateReady = false;
let trust5UpdateVersion = "";
let trust5UpdateEventObserved = false;

// Wait for persisted readiness before answering a check. This prevents a fast
// panel-open message racing the asynchronous storage read on service-worker start.
const trust5UpdateStateReady = new Promise((resolve) => {
    chrome.storage.local.get(["trust5.updateReady", "trust5.updateVersion"], (stored) => {
        if (!trust5UpdateEventObserved) {
            trust5UpdateReady = stored["trust5.updateReady"] === true;
            trust5UpdateVersion = stored["trust5.updateVersion"] || "";
        }
        resolve();
    });
});

chrome.runtime.onUpdateAvailable.addListener((details) => {
    trust5UpdateEventObserved = true;
    trust5UpdateReady = true;
    trust5UpdateVersion = details?.version || "";
    chrome.storage.local.set({ "trust5.updateReady": true, "trust5.updateVersion": trust5UpdateVersion });
    chrome.runtime.sendMessage({ type: "TRUST5_UPDATE_AVAILABLE", version: details?.version || "" }).catch(() => {});
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type === "TRUST5_CHECK_FOR_UPDATES") {
        trust5UpdateStateReady.then(() => {
            if (trust5UpdateReady) {
                sendResponse({ status: "update_ready", version: trust5UpdateVersion });
                return;
            }
            if (typeof chrome.runtime.requestUpdateCheck !== "function") {
                sendResponse({ status: "unsupported", message: "Chrome manages updates for this installation." });
                return;
            }
            chrome.runtime.requestUpdateCheck((status, details) => {
                if (chrome.runtime.lastError) {
                    sendResponse({ status: "error", message: chrome.runtime.lastError.message });
                    return;
                }
                if (status === "update_available") {
                    sendResponse({ status, version: details?.version || "" });
                    return;
                }
                sendResponse({ status });
            });
        }).catch(() => sendResponse({ status: "error", message: "Could not read update state." }));
        return true;
    }
    if (message?.type === "TRUST5_APPLY_UPDATE") {
        if (!trust5UpdateReady) {
            sendResponse({ status: "not_ready", message: "Chrome has not finished downloading the update yet." });
            return false;
        }
        trust5UpdateReady = false;
        trust5UpdateVersion = "";
        chrome.storage.local.remove(["trust5.updateReady", "trust5.updateVersion"]);
        sendResponse({ status: "restarting" });
        setTimeout(() => chrome.runtime.reload(), 150);
        return false;
    }
});

import { state } from "./agent/state.js";
import { getDebuggerInstance } from "./debuggerActions.js";
import { setupAgentMessageListeners } from "./agent/communication/agentListeners.js";
import reminderScheduler from "../services/work/reminderScheduler.cjs";
import sitePermissions from "./agent/sitePermissions.cjs";
const { handleReminderAlarm, restoreScheduledReminders } = reminderScheduler;

// Init agent listeners
setupAgentMessageListeners();

chrome.runtime.onInstalled.addListener(() => {
    console.log("Trust5 installed or updated.");
    chrome.storage.local.set({ isPanelOpen: false });
    restoreScheduledReminders().catch((error) => console.error("[Trust5] Could not restore reminders:", error));
});

chrome.runtime.onStartup.addListener(() => {
    restoreScheduledReminders().catch((error) => console.error("[Trust5] Could not restore reminders:", error));
});

chrome.alarms.onAlarm.addListener((alarm) => {
    handleReminderAlarm(alarm).catch((error) => console.error("[Trust5] Reminder alarm failed:", error));
});
chrome.notifications.onClicked.addListener((notificationId) => {
    if (String(notificationId).startsWith("trust5-reminder-")) {
        chrome.tabs.create({ url: chrome.runtime.getURL("sidebar.html") });
    }
});


chrome.action.onClicked.addListener((tab) => {
    chrome.sidePanel.open({ tabId: tab.id });
});

// Inject page controls only after the user has granted the exact site origin.
// The extension no longer has permanent access to every website.
async function injectPageControlsWhenGranted(tabId, url) {
    const pattern = sitePermissions.getOriginPattern(url);
    if (!pattern) return;
    const granted = await chrome.permissions.contains({ origins: [pattern] });
    if (!granted) return;
    const existing = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => Boolean(globalThis.__TRUST5_CONTENT_ACTIVE__),
    });
    if (!existing?.[0]?.result) {
        await chrome.scripting.executeScript({ target: { tabId }, files: ["main.bundle.js"] });
    }
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.status === "complete" && tab?.url) {
        injectPageControlsWhenGranted(tabId, tab.url).catch((error) => {
            if (!/Cannot access contents|missing host permission|Cannot access a chrome/i.test(error?.message || "")) {
                console.warn("[Trust5] Could not inject page controls:", error);
            }
        });
    }
});

chrome.permissions.onRemoved.addListener(async (removed) => {
    const patterns = Array.isArray(removed?.origins) ? removed.origins : [];
    if (!patterns.length) return;
    try {
        const tabs = await chrome.tabs.query({});
        const affected = tabs.filter((tab) => {
            const pattern = sitePermissions.getOriginPattern(tab.url);
            return pattern && patterns.includes(pattern);
        });
        if (affected.some((tab) => tab.id === state.activeTabId)) {
            await cleanupDebuggerHandler(true);
        }
        for (const tab of affected) {
            try { await chrome.tabs.sendMessage(tab.id, { type: "TRUST5_SITE_ACCESS_REVOKED" }); } catch (_) {}
        }
    } catch (error) {
        console.warn("[Trust5] Could not clean up revoked site access:", error);
    }
});

chrome.runtime.onMessage.addListener((message, _, sendResponse) => {
    if (message.type === "PANEL_OPENED") {
        console.log("Side panel opened via message");
        state.isPanelOpen = true;
        chrome.storage.local.set({ isPanelOpen: true });

        if (!state.isCopilotMode) {
            initializeDebuggerHandler();
        } else {
            console.log("In copilot mode - skipping debugger initialization");
        }

        sendResponse({ status: "Polling started" });
        return true;
    } else if (message.type === "PANEL_CLOSED") {
        console.log("Side panel closed via message");
        state.isPanelOpen = false;
        chrome.storage.local.set({ isPanelOpen: false });

        cleanupDebuggerHandler();

        sendResponse({ status: "Polling stopped" });
        return true;
    }
});

export async function initializeDebuggerHandler() {
    if (state.debuggerHandler) {
        console.log("Debugger already initialized, performing health check...");
        const isHealthy = await verifyDebuggerHealth();
        if (isHealthy) {
            console.log("Existing debugger is healthy");
            return;
        }
        console.log("Existing debugger is unhealthy, reinitializing...");
        await cleanupDebuggerHandler();
    }

    console.log("Initializing debugger handler");

    try {
        state.debuggerHandler = getDebuggerInstance();

        const [activeTab] = await chrome.tabs.query({
            active: true,
            currentWindow: true,
        });

        if (!activeTab) {
            throw new Error("No active tab found for debugger initialization");
        }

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
        if (!activeTab) {
            throw new Error("No active tab found during recovery");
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
