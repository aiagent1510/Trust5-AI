import { state } from "./agent/state.js";
import { getDebuggerInstance } from "./debuggerActions.js";
import { setupAgentMessageListeners } from "./agent/communication/agentListeners.js";
import cdpHealthUtils from "../utils/cdpHealthUtils.cjs";
import sitePermissions from "./agent/sitePermissions.cjs";

const { isRuntimeEvaluationHealthy } = cdpHealthUtils;

// Reports write failures instead of silently dropping the panel state.
function persistPanelOpen(isOpen) {
    chrome.storage.local.set({ isPanelOpen: isOpen }, () => {
        if (chrome.runtime.lastError) {
            console.warn(
                "[Background] Could not persist panel state:",
                chrome.runtime.lastError.message
            );
        }
    });
}

// Init agent listeners
setupAgentMessageListeners();

chrome.runtime.onInstalled.addListener(() => {
    console.log("Sidekick installed.");
    persistPanelOpen(false);
});

chrome.action.onClicked.addListener((tab) => {
    chrome.sidePanel.open({ tabId: tab.id });
});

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
        await chrome.scripting.executeScript({ target: { tabId }, files: ["dist/main.bundle.js"] });
    }
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.status === "complete" && tab?.url) {
        injectPageControlsWhenGranted(tabId, tab.url).catch((error) => {
            // Permission can disappear between the contains check and injection.
            if (!/Cannot access contents|missing host permission|Cannot access a chrome/i.test(error?.message || "")) {
                console.warn("[Background] Could not inject Trust5 page controls:", error);
            }
        });
    }
});

// If a user revokes a site's optional host permission, stop any debugger
// session targeting that page. Trust5 never silently re-requests access.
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
        console.warn("[Background] Could not clean up revoked site access:", error);
    }
});

chrome.runtime.onMessage.addListener((message, _, sendResponse) => {
    if (message.type === "PANEL_OPENED") {
        console.log("Side panel opened via message");
        state.isPanelOpen = true;
        persistPanelOpen(true);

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
        persistPanelOpen(false);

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
        // chrome.debugger.sendCommand resolves with the full CDP envelope
        // ({ result: { type, value } }), not the raw expression value.
        // Inspecting the envelope through isRuntimeEvaluationHealthy keeps
        // healthy debuggers from being reported as unhealthy.
        const response = await state.debuggerHandler.executeCommand(
            "Runtime.evaluate",
            { expression: "1+1", returnByValue: true }
        );
        return isRuntimeEvaluationHealthy(response);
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