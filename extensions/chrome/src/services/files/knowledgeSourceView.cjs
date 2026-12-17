"use strict";

function selectKnowledgeSourceContext(document, chunks, selectedChunkIndex) {
    if (!document || typeof document.id !== "string" || !Array.isArray(chunks) || !Number.isInteger(selectedChunkIndex)) return null;
    const ordered = chunks.filter((chunk) => chunk && chunk.documentId === document.id && Number.isInteger(chunk.index))
        .sort((a, b) => a.index - b.index);
    const selectedAt = ordered.findIndex((chunk) => chunk.index === selectedChunkIndex);
    if (selectedAt < 0) return null;
    const nearbyChunks = ordered.slice(Math.max(0, selectedAt - 1), Math.min(ordered.length, selectedAt + 2)).map((chunk) => ({
        index: chunk.index,
        startChar: Number.isFinite(chunk.startChar) ? chunk.startChar : null,
        endChar: Number.isFinite(chunk.endChar) ? chunk.endChar : null,
        content: String(chunk.content || ""),
        selected: chunk.index === selectedChunkIndex,
    }));
    return {
        document: { id: document.id, name: String(document.name || "Untitled document"), type: String(document.type || ""), characterCount: Number(document.characterCount) || 0 },
        selectedChunkIndex,
        totalChunks: ordered.length,
        chunks: nearbyChunks,
    };
}

module.exports = { selectKnowledgeSourceContext };
