import { chatCompletion } from "../../../services/ai/providerRouter";

/**
 * Handles ordinary assistant chat independently of the browser-control agent.
 * API credentials remain in extension-local encrypted storage.
 */
export async function handleTrust5Chat(message) {
    const conversation = Array.isArray(message.conversation) ? message.conversation : [];
    try {
        const answer = await chatCompletion(conversation);
        chrome.runtime.sendMessage({
            type: "AI_RESPONSE",
            aiMessage: answer || "The selected model returned an empty response.",
            requestId: message.requestId,
            tabId: message.tabId,
        });
    } catch (error) {
        chrome.runtime.sendMessage({
            type: "TRUST5_CHAT_ERROR",
            error: error.message || "The AI request failed.",
            requestId: message.requestId,
            tabId: message.tabId,
        });
    } finally {
        chrome.runtime.sendMessage({ type: "TRUST5_CHAT_FINISHED", requestId: message.requestId, tabId: message.tabId });
    }
}
