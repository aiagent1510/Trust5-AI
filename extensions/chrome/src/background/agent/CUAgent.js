import {
    cleanupDebuggerHandler,
    initializeDebuggerHandler,
} from "../mainBackground";
import { ActionHandler, RESULT_SCREENSHOT } from "./actions.js";
import { Communications } from "./communication/agentCommunication.js";
import { Parser } from "./parser.js";
import PolicyEngine from "./policy/policyEngine.js";
import { state } from "./state";
import { TrajectoryManager } from "./trajectoryManager";
import { MAX_AGENT_ITERATIONS, hasReachedAgentIterationLimit } from "./agentSafety.cjs";
import storageManager from "../../services/storage/storageManager";
import { StorageCategoryEnum } from "../../services/storage/enums";
import agentLimits from "../../utils/agentLimits.cjs";
import siteAccess from "./siteAccess.cjs";

const { normalizeAgentMaxSteps, describeIterationLimit } = agentLimits;

// Singleton instance
let instance = null;

/**
 * Main agent class that handles core functionality
 */
export class CUAgent {
    /**
     * Get the singleton instance of CUAgent
     * @returns {CUAgent} The singleton instance
     */
    static getInstance() {
        if (!instance) {
            console.log("[CUAgent] Initializing agent instance");
            instance = new CUAgent();
        }
        return instance;
    }

    constructor() {
        this.cancelRequest = false;
        this.isRunning = false;
        this.maxIterations = MAX_AGENT_ITERATIONS;
        this.trajectory = new TrajectoryManager();
        this.communications = new Communications();
        this.actions = new ActionHandler();
        this.parser = new Parser();
        this.llmEngine = new PolicyEngine();

        console.log("[CUAgent] Agent instance initialized");
    }

    async getMaxSteps() {
        try {
            const stored = await storageManager.getValue(StorageCategoryEnum.Preferences, "agentMaxSteps");
            return normalizeAgentMaxSteps(stored);
        } catch (error) {
            console.warn("[CUAgent] Could not read agentMaxSteps; using safe default:", error);
            return normalizeAgentMaxSteps(null);
        }
    }

    async assertSiteAccess(tabId = null) {
        const mode = await storageManager.getValue(StorageCategoryEnum.Preferences, "sitePermissionMode");
        if (mode !== "allowlist") return true;
        const allowedSites = await storageManager.getValue(StorageCategoryEnum.Preferences, "allowedSites");
        let targetTabId = tabId ?? state.agentTabId;
        if (targetTabId === null || targetTabId === undefined) {
            const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
            targetTabId = activeTab?.id;
        }
        if (targetTabId === null || targetTabId === undefined) {
            throw new Error("Trust5 could not identify the browser tab. Select a website and try again.");
        }
        const tab = await chrome.tabs.get(targetTabId);
        if (!siteAccess.isAllowedSite(tab?.url, allowedSites)) {
            let host = "this page";
            try { host = new URL(tab?.url || "").hostname || host; } catch (_) {}
            throw new Error("Browser Agent access is blocked for " + host + ". Add this domain under Trust5 Settings → Website access, or switch back to Work on any website.");
        }
        return true;
    }

    reportToPanel(message, tabId) {
        try {
            this.communications.sendTextToSidePanel(message, tabId);
        } catch (error) {
            console.warn("[CUAgent] Could not deliver message to side panel:", error);
        }
    }

    /**
     * Process a user message
     */
    async processUserMessage(text, tabId = null) {
        // This agent controls one browser debugger target and one trajectory.
        // Reject overlapping runs instead of allowing requests to corrupt each
        // other's history, cancellation state or active-tab context.
        if (this.isRunning) {
            this.reportToPanel(
                "Trust5 is already carrying out a browser task. Wait for it to finish or stop it before starting another.",
                tabId ?? state.agentTabId
            );
            return;
        }

        this.isRunning = true;
        state.agentBusy = true;
        let finished = false;
        const finish = () => {
            if (finished) return;
            finished = true;
            try {
                this.communications.finishRun();
            } catch (error) {
                // UI notification failures must never leave the agent marked busy.
                console.error("[CUAgent] Could not send run-finished notification:", error);
            }
        };

        try {
            if (tabId !== null && state.agentTabId !== tabId) {
                console.log("[CUAgent] Switching agent context to tab:", tabId);
                this.trajectory.reset();
                state.agentTabId = tabId;
            }

            await this.assertSiteAccess(tabId);
            console.log("[CUAgent] Processing user message:", text);
            this.cancelRequest = false;
            this.trajectory.append({ role: "user", content: text });

            this.maxIterations = await this.getMaxSteps();
            let iterationCount = 0;
            let hitIterationLimit = false;
            while (!this.cancelRequest) {
                if (hasReachedAgentIterationLimit(iterationCount, this.maxIterations)) {
                    hitIterationLimit = true;
                    break;
                }
                iterationCount += 1;
                let actionBlocks;
                try {
                    actionBlocks = await this.llmEngine.process(this.trajectory.get());
                } catch (error) {
                    throw new Error("The browser task stopped because the model call failed: " + (error?.message || String(error)));
                }
                if (this.cancelRequest) break;
                if (!Array.isArray(actionBlocks)) {
                    throw new Error("The browser agent returned an invalid action response.");
                }

                this.trajectory.append({ role: "assistant", content: actionBlocks });
                const textAction = actionBlocks.find((block) => block.type === "text");
                const realAction = actionBlocks.find((block) => block.type === "tool_use");

                if (textAction) this.communications.sendTextToSidePanel(textAction.text);
                if (!realAction) break;
                if (this.cancelRequest) break;

                const actionPayload = this.parser.convertToActionData(realAction.input);
                const [result, type] = state.isCopilotMode
                    ? await this.actions.copilotAction(actionPayload)
                    : await this.actions.sendAction(actionPayload);

                if (this.cancelRequest) break;

                let content;
                if (type === RESULT_SCREENSHOT) {
                    content = [{
                        type: "image",
                        source: { type: "base64", media_type: "image/png", data: result },
                    }];
                } else {
                    content = result;
                }

                this.trajectory.append({
                    role: "user",
                    content: [{
                        type: "tool_result",
                        tool_use_id: realAction.id,
                        content,
                    }],
                });
            }
            if (hitIterationLimit && !this.cancelRequest) {
                this.reportToPanel(describeIterationLimit(this.maxIterations), tabId ?? state.agentTabId);
            }
        } catch (error) {
            console.error("[CUAgent] Browser task failed:", error);
            if (!this.cancelRequest) {
                this.reportToPanel(
                    "The browser task stopped because an action failed: " +
                    (error?.message || String(error || "Unknown error")),
                    tabId ?? state.agentTabId
                );
            }
        } finally {
            finish();
            this.isRunning = false;
            this.cancelRequest = false;
            state.agentBusy = false;
            // If the user changed tabs during a task, reattach only after the
            // task has stopped so the in-flight action cannot jump targets.
            try {
                const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
                if (activeTab?.id !== undefined && state.debuggerHandler?.tabId !== activeTab.id) {
                    await state.debuggerHandler?.handleTabActivated({ tabId: activeTab.id });
                }
            } catch (error) {
                console.warn("[CUAgent] Could not restore debugger to the active tab:", error);
            }
        }
    }

    /**
     * Reset the agent
     */
    async reset() {
        console.log("[CUAgent] Resetting agent");

        this.trajectory.reset();
        state.agentTabId = null;
    }

    /**
     * Stop any ongoing agent operations
     */
    async stop() {
        console.log("[CUAgent] Stopping agent operation");

        this.cancelRequest = true;
        try {
            await this.performStopCleanup();
        } catch (error) {
            console.error("[CUAgent] Stop cleanup failed:", error);
        }
    }

    /**
     * Set the copilot mode
     */
    async setCopilotMode(isEnabled) {
        console.log("[CUAgent] Setting copilot mode to:", isEnabled);

        state.isCopilotMode = isEnabled;
        if (state.isPanelOpen) {
            if (state.isCopilotMode) {
                cleanupDebuggerHandler();
            } else {
                initializeDebuggerHandler();
            }
        }
    }

    async performStopCleanup() {
        console.log("Performing cleanup after stopping");

        this.trajectory.cleanupLastAction();
    }
}