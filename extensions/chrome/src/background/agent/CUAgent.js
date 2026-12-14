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
        // Hard safety fallback used until a stored preference is read;
        // every run re-reads the configurable agentMaxSteps preference.
        this.maxIterations = MAX_AGENT_ITERATIONS;
        this.trajectory = new TrajectoryManager();
        this.communications = new Communications();
        this.actions = new ActionHandler();
        this.parser = new Parser();
        this.llmEngine = new PolicyEngine();

        console.log("[CUAgent] Agent instance initialized");
    }

    /**
     * Report the configured browser-task step limit. Falls back to the
     * default when the stored preference is unreadable or invalid so the
     * safety limit can never be silently disabled.
     * @returns {Promise<number>} Effective maximum iterations per task
     */
    async getMaxSteps() {
        try {
            const stored = await storageManager.getValue(
                StorageCategoryEnum.Preferences,
                "agentMaxSteps"
            );
            return normalizeAgentMaxSteps(stored);
        } catch (error) {
            console.warn(
                "[CUAgent] Could not read agentMaxSteps, using default:",
                error
            );
            return normalizeAgentMaxSteps(null);
        }
    }

    /**
     * Safely deliver a message to the side panel. A messaging failure
     * (closed panel, invalidated extension context) must never escalate
     * into an unhandled rejection that masks the original task error.
     * @param {string} message - Text to show the user
     * @param {number|null} tabId - Tab context for the message
     */
    reportToPanel(message, tabId) {
        try {
            this.communications.sendTextToSidePanel(message, tabId);
        } catch (error) {
            console.warn(
                "[CUAgent] Could not deliver message to side panel:",
                error
            );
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
        const reportTabId = tabId ?? state.agentTabId;

        try {
            if (tabId !== null && state.agentTabId !== tabId) {
                console.log("[CUAgent] Switching agent context to tab:", tabId);
                this.trajectory.reset();
                state.agentTabId = tabId;
            }

            console.log("[CUAgent] Processing user message:", text);
            this.cancelRequest = false;
            this.trajectory.append({ role: "user", content: text });

            const maxSteps = await this.getMaxSteps();
            this.maxIterations = maxSteps;
            let steps = 0;

            while (!this.cancelRequest) {
                // Runaway-task protection: stop cleanly with a clear report
                // when the configurable step limit is reached.
                if (hasReachedAgentIterationLimit(steps, this.maxIterations)) {
                    console.warn(
                        `[CUAgent] Reached the ${this.maxIterations}-step safety limit for this task`
                    );
                    this.reportToPanel(describeIterationLimit(this.maxIterations), reportTabId);
                    break;
                }
                steps += 1;

                let actionBlocks;
                try {
                    actionBlocks = await this.llmEngine.process(
                        this.trajectory.get()
                    );
                } catch (error) {
                    // Failed model calls get their own diagnosis instead of
                    // masquerading as a browser-action failure.
                    throw new Error(
                        "The browser task stopped because the model call failed: " +
                            (error?.message || String(error))
                    );
                }

                if (this.cancelRequest) break;
                if (!Array.isArray(actionBlocks)) {
                    throw new Error("The browser agent returned an invalid action response.");
                }

                this.trajectory.append({ role: "assistant", content: actionBlocks });
                const textAction = actionBlocks.find((block) => block.type === "text");
                const realAction = actionBlocks.find((block) => block.type === "tool_use");

                if (textAction) {
                    this.reportToPanel(textAction.text, reportTabId);
                }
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
        } catch (error) {
            console.error("[CUAgent] Browser task failed:", error);
            if (!this.cancelRequest) {
                this.reportToPanel(
                    "The browser task stopped because an action failed: " +
                        (error?.message || String(error || "Unknown error")),
                    reportTabId
                );
            }
        } finally {
            // Reset state flags FIRST so a failure in any notification or
            // cleanup step below can never leave the agent marked as busy
            // (which would permanently reject all future tasks).
            this.isRunning = false;
            this.cancelRequest = false;
            state.agentBusy = false;

            // Signal the end of the run; isolated so a messaging failure
            // cannot skip the remaining cleanup.
            try {
                this.communications.finishRun();
            } catch (error) {
                console.warn("[CUAgent] Could not signal run completion:", error);
            }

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
