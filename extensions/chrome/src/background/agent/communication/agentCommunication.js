import { mapActionToTitle } from "../../../utils/actionResponseHandler";
import { state } from "../state";

const pendingApprovals = new Map();
const APPROVAL_TIMEOUT_MS = 2 * 60 * 1000;

export function resolveActionApproval(approvalId, approved) {
    const pending = pendingApprovals.get(approvalId);
    if (!pending) return false;
    clearTimeout(pending.timeout);
    pendingApprovals.delete(approvalId);
    pending.resolve(approved === true);
    return true;
}

function summarizeAction(actionData) {
    const params = actionData?.params || {};
    const detail = params.text || params.coordinate?.join(", ") || params.scroll_direction || "";
    const safeDetail = String(detail).slice(0, 200);
    return safeDetail ? `${actionData.name}: ${safeDetail}` : String(actionData?.name || "browser action");
}

/**
 * Handles communication between the agent and UI components
 */
export class Communications {
    requestActionApproval(actionData) {
        const approvalId = crypto.randomUUID();
        return new Promise((resolve) => {
            const timeout = setTimeout(() => resolveActionApproval(approvalId, false), APPROVAL_TIMEOUT_MS);
            pendingApprovals.set(approvalId, { resolve, timeout });
            chrome.runtime.sendMessage({
                type: "AGENT_ACTION_APPROVAL_REQUEST",
                approvalId,
                actionName: String(actionData?.name || "browser action"),
                summary: summarizeAction(actionData),
                tabId: state.agentTabId,
                expiresAt: Date.now() + APPROVAL_TIMEOUT_MS,
            });
        });
    }

    cancelPendingApprovals() {
        for (const approvalId of pendingApprovals.keys()) resolveActionApproval(approvalId, false);
    }

    /**
     * Send an AI message to the sidepanel
     * @param {string} message - The message text to send
     */
    sendTextToSidePanel(message, tabId = state.agentTabId) {
        console.log("[Communications] Sending assistant response to side panel (content omitted).");
        chrome.runtime.sendMessage({
            type: "AI_RESPONSE",
            aiMessage: message,
            tabId,
        });
    }

    sendActionToSidePanel(actionName) {
        console.log("[Communications] Send action to sidepanel:", actionName);

        const actionTitle = mapActionToTitle(actionName);
        chrome.runtime.sendMessage({
            type: "ACTION_RESPONSE",
            title: actionTitle,
            tabId: state.agentTabId,
        });
    }

    /**
     * Signal that the current run has finished
     */
    finishRun() {
        console.log("[Communications] Finishing run");
        chrome.runtime.sendMessage({
            type: "FINISH_RUN",
            tabId: state.agentTabId,
        });
    }

    /**
     * Signal that the current run has finished
     */
    errorMessage() {
        console.log("[Communications] Sending error message");
        chrome.runtime.sendMessage({
            type: "ERROR_RESPONSE",
            tabId: state.agentTabId,
        });
    }

    /**
     * Get the Device Pixel Ratio from the active tab
     * @returns {Promise<number>} The device pixel ratio
     */
    async getDPR() {
        console.log("[Communications] Request DPR from content script");

        return new Promise((resolve) => {
            try {
                chrome.tabs.query(
                    { active: true, currentWindow: true },
                    (tabs) => {
                        if (!tabs || !tabs[0] || !tabs[0].id) {
                            console.warn(
                                "[Communications] No active tab found, using default DPR of 1.25"
                            );
                            resolve(1.25);
                            return;
                        }

                        chrome.tabs.sendMessage(
                            tabs[0].id,
                            { type: "GET_DPR" },
                            (response) => {
                                if (chrome.runtime.lastError) {
                                    console.warn(
                                        "[Communications] Error getting DPR:",
                                        chrome.runtime.lastError
                                    );
                                    resolve(1.25);
                                    return;
                                }

                                if (
                                    response &&
                                    typeof response.dpr === "number"
                                ) {
                                    console.log(
                                        "[Communications] Retrieved DPR:",
                                        response.dpr
                                    );
                                    resolve(response.dpr);
                                } else {
                                    console.warn(
                                        "[Communications] Invalid DPR response, using default 1.0"
                                    );
                                    resolve(1.25);
                                }
                            }
                        );
                    }
                );
            } catch (error) {
                console.error("[Communications] Error in getDPR:", error);
                resolve(1.25);
            }
        });
    }

    async sendCopilotCue(actionData) {
        console.log(`[Communications] Sending copilot cue: ${actionData.name}`);

        chrome.runtime.sendMessage({
            type: "COPILOT_WAIT_RESPONSE",
        });

        const tabs = await new Promise((resolve) => {
            chrome.tabs.query({ active: true, currentWindow: true }, resolve);
        });

        if (!tabs || !tabs[0]) {
            console.error("[Communications] No active tab found");
            return Promise.reject("No active tab found");
        }

        return new Promise((resolve, reject) => {
            let timeoutId;
            const cleanup = () => {
                clearTimeout(timeoutId);
                chrome.runtime.onMessage.removeListener(messageListener);
            };
            const messageListener = (message) => {
                if (
                    message.type === "COPILOT_DONE_RESPONSE" &&
                    message.actionName === actionData.name
                ) {
                    console.log(
                        `[Communications] Received copilot done response for: ${actionData.name}`
                    );
                    cleanup();
                    resolve(message);
                }
            };

            chrome.runtime.onMessage.addListener(messageListener);
            timeoutId = setTimeout(() => {
                console.log(
                    `[Communications] Action timed out after 60 seconds: ${actionData.name}`
                );
                cleanup();
                reject(new Error("Action timed out after 60 seconds"));
            }, 60000);

            chrome.tabs.sendMessage(tabs[0].id, {
                type: "COPILOT_CUE",
                actionName: actionData.name,
                payload: actionData.params,
            }, () => {
                if (chrome.runtime.lastError) {
                    const message = chrome.runtime.lastError.message;
                    cleanup();
                    reject(new Error("Could not send browser action: " + message));
                }
            });

            console.log(
                `[Communications] COPILOT_CUE message sent for action: ${actionData.name}`
            );
        });
    }

    async sendAutopilotCue(actionData) {
        console.log(
            `[Communications] Sending autopilot cue: ${actionData.name}`
        );

        return new Promise((resolve) => {
            // Get the active tab
            chrome.tabs.query(
                { active: true, currentWindow: true },
                async (tabs) => {
                    if (tabs.length === 0) {
                        console.warn(
                            "[Communications] No active tab found for sending autopilot cue"
                        );
                        resolve(false);
                        return;
                    }

                    const activeTabId = tabs[0].id;

                    // Send the message to the content script
                    chrome.tabs.sendMessage(
                        activeTabId,
                        {
                            type: "AUTOPILOT_CUE",
                            actionName: actionData.name,
                            payload: actionData.params,
                        },
                        (response) => {
                            if (chrome.runtime.lastError) {
                                console.log(
                                    `[Communications] Error sending autopilot cue: ${chrome.runtime.lastError.message}`
                                );
                                resolve(false);
                            } else {
                                console.log(
                                    `[Communications] Autopilot cue acknowledged for action: ${actionData.name}`
                                );
                                resolve(true);
                            }
                        }
                    );
                }
            );
        });
    }
}
