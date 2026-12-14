import { chatCompletionStream } from "../../../services/ai/providerRouter";

// The MV3 worker owns request cancellation while it is alive. Browser fetch is
// abortable; a worker suspension still ends the request and releases resources.
const activeChats = new Map();

export function cancelTrust5Chat(tabId, requestId) {
    if (requestId) {
        const request = activeChats.get(requestId);
        if (request) {
            request.controller.abort();
            activeChats.delete(requestId);
        }
        return;
    }
    for (const [activeRequestId, request] of activeChats) {
        if (tabId === undefined || tabId === null || request.tabId === tabId) {
            request.controller.abort();
            activeChats.delete(activeRequestId);
        }
    }
}

/** Handles ordinary assistant chat independently of the browser-control agent. */
export async function handleTrust5Chat(message) {
    const conversation = Array.isArray(message.conversation) ? message.conversation : [];
    const requestId = message.requestId || crypto.randomUUID();
    const controller = new AbortController();
    const request = { controller, tabId: message.tabId };
    activeChats.set(requestId, request);
    let answer = "";
    let cancelled = false;
    try {
        answer = await chatCompletionStream(conversation, (chunk) => {
            if (controller.signal.aborted) return;
            chrome.runtime.sendMessage({ type: "TRUST5_CHAT_CHUNK", chunk, requestId, tabId: message.tabId });
        }, {
            signal: controller.signal,
            onProviderSwitch: ({ from, to, reason }) => {
                if (!controller.signal.aborted) chrome.runtime.sendMessage({ type: "TRUST5_PROVIDER_SWITCH", from, to, reason, requestId, tabId: message.tabId });
            },
        });
        if (!answer && !controller.signal.aborted) {
            chrome.runtime.sendMessage({ type: "TRUST5_CHAT_CHUNK", chunk: "The selected model returned an empty response.", requestId, tabId: message.tabId });
        }
    } catch (error) {
        cancelled = controller.signal.aborted || error?.name === "AbortError";
        if (!cancelled) chrome.runtime.sendMessage({ type: "TRUST5_CHAT_ERROR", error: error.message || "The AI request failed.", requestId, tabId: message.tabId });
    } finally {
        if (activeChats.get(requestId) === request) activeChats.delete(requestId);
        chrome.runtime.sendMessage({ type: "TRUST5_CHAT_FINISHED", requestId, tabId: message.tabId, finalText: cancelled ? "" : (typeof answer === "string" ? answer : ""), cancelled });
    }
}
