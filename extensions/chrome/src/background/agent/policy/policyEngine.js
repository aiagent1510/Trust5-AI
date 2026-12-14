import { state } from "../state";
import LLMConnector from "./llm";
import { getProviderSettings } from "../../../services/ai/providerRouter";

/**
 * LLMPolicy class for processing trajectories through the LLM
 */
class PolicyEngine {
    /**
     * Initialize the LLMPolicy
     * @param {string} llm - The LLM model name
     */
    constructor(llm) {
        this.llm = llm;
        this.model = new LLMConnector();

        console.log("[PolicyEngine] Initialized policy engine");
    }

    /**
     * Process a trajectory through the LLM
     * @param {Array} trajectory - The trajectory to process
     * @return {Promise<Array>} - The processed trajectory
     */
    async process(trajectory) {
        console.log("[PolicyEngine] Processing trajectory:", trajectory);
        const settings = await getProviderSettings();
        if (settings.provider !== "anthropic") {
            throw new Error(
                "Browser Agent currently requires an Anthropic model with computer-use support. " +
                "Your active Trust5 profile is " + settings.provider + " (" +
                (settings.activeModelName || settings.model || "unknown model") +
                "). Switch to an Anthropic profile for Browser Agent, or use Assistant Chat with your selected model."
            );
        }
        const selectedModel = String(settings.anthropicModel || "").trim();
        if (!selectedModel) {
            throw new Error("Your active Anthropic profile has no model identifier. Open Trust5 settings and configure the model.");
        }
        return this.model.getCUCompletion(
            trajectory,
            state.isCopilotMode,
            Number(settings.maxTokens) || 2048,
            selectedModel
        );
    }
}

export default PolicyEngine;
