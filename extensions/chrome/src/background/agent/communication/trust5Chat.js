import { chatCompletionStream } from "../../../services/ai/providerRouter";

/**
 * Handles ordinary assistant chat independently of the browser-control agent.
 * API credentials remain in extension-local encrypted storage.
 */
export async function handleTrust5Chat(message) {
    const conversation = Array.isArray(message.conversation) ? message.conversation : [];
    let answer = "";
    try {
        answer = await chatCompletionStream(conversation, (chunk) => {
            chrome.runtime.sendMessage({
                type: "TRUST5_CHAT_CHUNK",
                chunk,
                requestId: message.requestId,
                tabId: message.tabId,
            });
        }, {
            onProviderSwitch: ({ from, to, reason }) => {
                chrome.runtime.sendMessage({
                    type: "TRUST5_PROVIDER_SWITCH",
                    from, to, reason,
                    requestId: message.requestId,
                    tabId: message.tabId,
                });
            },
        });
        if (!answer) {
            chrome.runtime.sendMessage({
                type: "TRUST5_CHAT_CHUNK",
                chunk: "The selected model returned an empty response.",
                requestId: message.requestId,
                tabId: message.tabId,
            });
        }
    } catch (error) {
        chrome.runtime.sendMessage({
            type: "TRUST5_CHAT_ERROR",
            error: error.message || "The AI request failed.",
            requestId: message.requestId,
            tabId: message.tabId,
        });
    } finally {
        chrome.runtime.sendMessage({ type: "TRUST5_CHAT_FINISHED", requestId: message.requestId, tabId: message.tabId, finalText: typeof answer === "string" ? answer : "" });
    }
}
