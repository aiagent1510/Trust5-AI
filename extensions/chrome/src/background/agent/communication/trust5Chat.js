import { chatCompletionStream } from "../../../services/ai/providerRouter";

// The MV3 worker owns request cancellation while it is alive. Browser fetch is
// abortable; a worker suspension still ends the request and releases resources.
const activeChats = new Map();
const pendingMcpApprovals = new Map();

export function resolveMcpToolApproval(approvalId, approved) {
    const pending = pendingMcpApprovals.get(approvalId);
    if (!pending) return false;
    pending.finish(approved === true);
    return true;
}

function requestMcpToolApproval(details) {
    return new Promise((resolve) => {
        if (details.signal?.aborted) { resolve(false); return; }
        let settled = false;
        const finish = (approved) => {
            if (settled) return;
            settled = true; clearTimeout(timer); details.signal?.removeEventListener("abort", onAbort);
            pendingMcpApprovals.delete(details.approvalId); resolve(approved);
        };
        const onAbort = () => finish(false);
        const timer = setTimeout(() => { chrome.runtime.sendMessage({ type: "MCP_TOOL_APPROVAL_EXPIRED", approvalId: details.approvalId, tabId: details.tabId }); finish(false); }, 90_000);
        pendingMcpApprovals.set(details.approvalId, { finish });
        details.signal?.addEventListener("abort", onAbort, { once: true });
        chrome.runtime.sendMessage({
            type: "MCP_TOOL_APPROVAL_REQUEST", approvalId: details.approvalId, requestId: details.requestId,
            tabId: details.tabId, serverId: details.serverId, serverName: details.serverName,
            serverUrl: details.serverUrl, toolName: details.toolName, description: details.description,
            arguments: details.arguments,
        }, () => {
            if (chrome.runtime.lastError) finish(false);
        });
    });
}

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
            onMcpToolApproval: (details) => requestMcpToolApproval({ ...details, requestId, tabId: message.tabId }),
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
