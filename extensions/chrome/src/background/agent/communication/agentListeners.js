import { CUAgent } from "../CUAgent.js";
import { cancelTrust5Chat, handleTrust5Chat, resolveMcpToolApproval } from "./trust5Chat";
import { resolveActionApproval } from "./agentCommunication";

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

            case "STOP_CHAT":
                cancelTrust5Chat(message.tabId, message.requestId);
                break;

            case "AGENT_ACTION_APPROVAL_DECISION":
                resolveActionApproval(message.approvalId, message.approved);
                break;

            case "MCP_TOOL_APPROVAL_DECISION":
                resolveMcpToolApproval(message.approvalId, message.approved);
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
