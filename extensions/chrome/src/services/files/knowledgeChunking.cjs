"use strict";
const CHUNK_SIZE = 1400;
const CHUNK_OVERLAP = 220;
function tokenize(value) {
    return String(value || "").toLocaleLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").match(/[a-z0-9]{2,}/g) || [];
}
function makeChunks(text, chunkSize = CHUNK_SIZE, overlap = CHUNK_OVERLAP) {
    const normalized = String(text || "").replace(/\r/g, "").replace(/[ \t]+/g, " ").trim();
    const size = Math.max(200, Number(chunkSize) || CHUNK_SIZE);
    const carry = Math.max(0, Math.min(size - 1, Number(overlap) || CHUNK_OVERLAP));
    const chunks = [];
    let start = 0;
    while (start < normalized.length) {
        let end = Math.min(start + size, normalized.length);
        if (end < normalized.length) {
            // Keep worksheet rows, PDF page markers and prose paragraphs intact when a
            // reasonable line boundary exists; fall back to whitespace for long rows.
            const lineBoundary = normalized.lastIndexOf("\n", end);
            const spaceBoundary = normalized.lastIndexOf(" ", end);
            const boundary = lineBoundary > start + size * 0.55 ? lineBoundary : spaceBoundary;
            if (boundary > start + size * 0.65) end = boundary;
        }
        const content = normalized.slice(start, end).trim();
        if (content) chunks.push({ content, start, end });
        if (end >= normalized.length) break;
        const overlapStart = Math.max(start + 1, end - carry);
        const nextLine = normalized.indexOf("\n", overlapStart);
        start = nextLine >= 0 && nextLine < end ? nextLine + 1 : overlapStart;
    }
    return chunks;
}
module.exports = { tokenize, makeChunks };
