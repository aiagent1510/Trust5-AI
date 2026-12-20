import { chatCompletionStream } from "../../../services/ai/providerRouter";
import chatRequestUtils from "../../../services/ai/chatRequestUtils.cjs";

const { abortActiveChats } = chatRequestUtils;
const activeChats = new Map();

/** Abort one in-flight assistant reply, optionally scoped to its tab. */
export function stopTrust5Chat(requestId, tabId) {
    return abortActiveChats(activeChats, requestId, tabId);
}

/** Handles ordinary assistant chat independently of the browser-control agent. */
export async function handleTrust5Chat(message) {
    const requestId = String(message.requestId || Date.now());
    const conversation = Array.isArray(message.conversation) ? message.conversation : [];
    const controller = new AbortController();
    const active = { controller, tabId: message.tabId };
    activeChats.set(requestId, active);
    let answer = "";

    try {
        answer = await chatCompletionStream(conversation, (chunk) => {
            if (controller.signal.aborted) return;
            chrome.runtime.sendMessage({
                type: "TRUST5_CHAT_CHUNK",
                chunk,
                requestId,
                tabId: message.tabId,
            });
        }, {
            signal: controller.signal,
            onReasoning: (reasoningChunk) => {
                if (controller.signal.aborted || !reasoningChunk) return;
                chrome.runtime.sendMessage({
                    type: "TRUST5_CHAT_REASONING",
                    reasoning: reasoningChunk,
                    requestId,
                    tabId: message.tabId,
                });
            },
            onProviderSwitch: ({ from, to, reason }) => {
                if (controller.signal.aborted) return;
                chrome.runtime.sendMessage({
                    type: "TRUST5_PROVIDER_SWITCH",
                    from,
                    to,
                    reason,
                    requestId,
                    tabId: message.tabId,
                });
            },
        });
        if (!answer && !controller.signal.aborted) {
            chrome.runtime.sendMessage({
                type: "TRUST5_CHAT_CHUNK",
                chunk: "The selected model returned an empty response.",
                requestId,
                tabId: message.tabId,
            });
        }
    } catch (error) {
        if (!controller.signal.aborted) {
            chrome.runtime.sendMessage({
                type: "TRUST5_CHAT_ERROR",
                error: error.message || "The AI request failed.",
                requestId,
                tabId: message.tabId,
            });
        }
    } finally {
        if (activeChats.get(requestId) === active) activeChats.delete(requestId);
        chrome.runtime.sendMessage({
            type: "TRUST5_CHAT_FINISHED",
            requestId,
            tabId: message.tabId,
            finalText: typeof answer === "string" ? answer : "",
            cancelled: controller.signal.aborted,
        });
    }
}
