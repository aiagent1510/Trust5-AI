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
import { stopCompanionDesktopSession } from "../../services/work/companionClient";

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

    /**
     * Process a user message
     */
    async processUserMessage(text, tabId = null) {
        // This agent controls one browser debugger target and one trajectory.
        // Reject overlapping runs instead of allowing requests to corrupt each
        // other's history, cancellation state or active-tab context.
        if (this.isRunning) {
            this.communications.sendTextToSidePanel(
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

            const targetTabId = tabId ?? state.agentTabId;
            if (targetTabId !== null && targetTabId !== undefined) {
                const tab = await chrome.tabs.get(targetTabId);
                const siteMode = await storageManager.getValue(StorageCategory.Preferences, "sitePermissionMode");
                const allowedSites = await storageManager.getValue(StorageCategory.Preferences, "allowedSites");
                if (!isSiteAllowed(tab.url, siteMode, allowedSites)) {
                    this.communications.sendTextToSidePanel("Trust5 is restricted from this website. Add its domain in Settings → Site permissions, or switch to work-on-any-site mode.", targetTabId);
                    return;
                }
            }

            console.log("[CUAgent] Processing user message (content omitted for privacy).");
            this.cancelRequest = false;
            this.trajectory.append({ role: "user", content: text });

            let iterationCount = 0;
            let hitIterationLimit = false;
            while (!this.cancelRequest) {
                if (hasReachedAgentIterationLimit(iterationCount, this.maxIterations)) {
                    hitIterationLimit = true;
                    break;
                }
                iterationCount += 1;
                const actionBlocks = await this.llmEngine.process(this.trajectory.get());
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

                const rawActionInput = realAction.name === "workspace_files"
                    ? { ...realAction.input, action: realAction.input.operation }
                    : realAction.name === "project_maintenance" ? { ...realAction.input, action: "run_check" } : realAction.input;
                const actionPayload = this.parser.convertToActionData(rawActionInput);
                if (state.isCopilotMode && ["windows_desktop", "workspace_files", "project_maintenance"].includes(realAction.name)) {
                    throw new Error("Computer, workspace-edit and maintenance actions are disabled in Copilot mode. Switch to Autopilot to use permitted tools.");
                }
                const [result, type] = realAction.name === "windows_desktop"
                    ? await this.actions.sendDesktopAction(actionPayload)
                    : realAction.name === "workspace_files"
                        ? await this.actions.sendWorkspaceAction(actionPayload)
                        : realAction.name === "project_maintenance"
                            ? await this.actions.sendMaintenanceAction(actionPayload)
                            : state.isCopilotMode && actionPayload.name !== "read_page"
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
                        tool_name: realAction.name,
                        tool_use_id: realAction.id,
                        content,
                    }],
                });
            }
            if (hitIterationLimit && !this.cancelRequest) {
                this.communications.sendTextToSidePanel(
                    `The browser task was stopped after reaching its safety limit of ${this.maxIterations} steps. You can give Trust5 a more specific instruction to continue.`
                );
            }
        } catch (error) {
            console.error("[CUAgent] Browser task failed:", error);
            if (!this.cancelRequest) {
                this.communications.sendTextToSidePanel(
                    "The browser task stopped because an action failed: " +
                    (error?.message || "Unknown error")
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
        this.communications.cancelPendingApprovals();
        try {
            await stopCompanionDesktopSession().catch(() => {});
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
