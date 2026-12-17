"use strict";

function summarizeChatHistory(storage, query = "") {
    const needle = String(query || "").trim().toLocaleLowerCase();
    return Object.keys(storage || {}).filter((key) => key.startsWith("trust5.chat.") && Array.isArray(storage[key]) && storage[key].length).map((key) => {
        const messages = storage[key];
        const searchable = messages.map((message) => String(message?.content || "")).join("\n");
        const userTitle = messages.find((message) => message?.type === "user" && String(message.content || "").trim());
        const title = String(userTitle?.content || "Untitled conversation").trim().slice(0, 120);
        const dated = messages.map((message) => Date.parse(message?.createdAt || "")).filter(Number.isFinite);
        const updatedAt = dated.length ? Math.max(...dated) : null;
        const index = needle ? searchable.toLocaleLowerCase().indexOf(needle) : 0;
        if (needle && index < 0) return null;
        const start = Math.max(0, index - 60);
        const snippet = searchable.slice(start, start + 180).replace(/\s+/g, " ").trim();
        return { key, tabId: key.slice("trust5.chat.".length), title, messageCount: messages.length, updatedAt, snippet, messages };
    }).filter(Boolean).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

function getChatKeysOlderThan(storage, retentionDays, now = Date.now()) {
    const days = Number(retentionDays);
    if (!Number.isFinite(days) || days <= 0) return [];
    const cutoff = now - days * 24 * 60 * 60 * 1000;
    return summarizeChatHistory(storage).filter((chat) => chat.updatedAt !== null && chat.updatedAt < cutoff).map((chat) => chat.key);
}

module.exports = { summarizeChatHistory, getChatKeysOlderThan };
