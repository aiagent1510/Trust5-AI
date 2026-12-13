import { CUAgent } from "../CUAgent.js";
import { handleTrust5Chat } from "./trust5Chat";

/**
 * Sets up all message listeners for the extension
 */
export function setupAgentMessageListeners() {
    chrome.runtime.onMessage.addListener((message) => {
        console.log("[Communication] Received message:", message.type);

        const agent = CUAgent.getInstance();

        switch (message.type) {
            case "TRUST5_CHAT":
                handleTrust5Chat(message);
                break;

            case "USER_MESSAGE":
                agent.processUserMessage(message.text, message.tabId);
                break;

            case "RESET_AGENT":
                agent.reset();
                break;

            case "STOP_AGENT":
                agent.stop();
                break;

            case "TOGGLE_COPILOT":
                agent.setCopilotMode(message.isEnabled);
                break;
        }
    });
}
