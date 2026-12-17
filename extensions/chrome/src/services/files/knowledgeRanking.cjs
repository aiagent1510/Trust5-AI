"use strict";

function selectDiverseKnowledgeResults(scored, limit = 5, maxPerDocument = 2) {
    if (!Array.isArray(scored) || !Number.isInteger(limit) || limit < 1 || !Number.isInteger(maxPerDocument) || maxPerDocument < 1) return [];
    const ordered = [...scored].filter((item) => item && typeof item.documentId === "string");
    const distinctDocuments = new Set(ordered.map((item) => item.documentId));
    if (distinctDocuments.size <= 1) return ordered.slice(0, limit);
    const selected = [];
    const selectedItems = new Set();
    const counts = new Map();
    const firstByDocument = new Set();
    for (const item of ordered) {
        if (firstByDocument.has(item.documentId)) continue;
        firstByDocument.add(item.documentId);
        selected.push(item);
        selectedItems.add(item);
        counts.set(item.documentId, 1);
        if (selected.length >= limit) return selected;
    }
    for (const item of ordered) {
        if (selectedItems.has(item)) continue;
        const count = counts.get(item.documentId) || 0;
        if (count >= maxPerDocument) continue;
        selected.push(item);
        counts.set(item.documentId, count + 1);
        if (selected.length >= limit) break;
    }
    return selected;
}

module.exports = { selectDiverseKnowledgeResults };
