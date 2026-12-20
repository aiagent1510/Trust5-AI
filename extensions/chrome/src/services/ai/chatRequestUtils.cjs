const REQUEST_SCOPED_TYPES = new Set([
    "TRUST5_CHAT_CHUNK",
    "TRUST5_CHAT_REASONING",
    "TRUST5_CHAT_ERROR",
    "TRUST5_CHAT_FINISHED",
    "TRUST5_PROVIDER_SWITCH",
]);

function shouldAcceptChatMessage(message, currentRequestId, activeTabId) {
    if (message.tabId !== undefined && activeTabId !== null && message.tabId !== activeTabId) {
        return false;
    }
    if (REQUEST_SCOPED_TYPES.has(message.type)) {
        return Boolean(currentRequestId) && message.requestId === currentRequestId;
    }
    return true;
}

function abortActiveChats(activeChats, requestId, tabId) {
    const entries = requestId
        ? [[requestId, activeChats.get(requestId)]]
        : [...activeChats.entries()];
    let stopped = 0;
    for (const [id, active] of entries) {
        if (!active || (tabId !== undefined && active.tabId !== tabId)) continue;
        active.controller.abort();
        activeChats.delete(id);
        stopped += 1;
    }
    return stopped;
}

module.exports = { REQUEST_SCOPED_TYPES, shouldAcceptChatMessage, abortActiveChats };
