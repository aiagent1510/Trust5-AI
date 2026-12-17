"use strict";
function safeSourceName(value) {
    return String(value || "Untitled document").replace(/[\r\n\[\]]/g, " ").slice(0, 180);
}
function formatSourceCitation(source = {}) {
    const name = safeSourceName(source.documentName || source.name);
    const chunkNumber = Number.isInteger(source.chunkIndex) ? source.chunkIndex + 1 : null;
    const rangeIsValid = Number.isInteger(source.startChar) && Number.isInteger(source.endChar) && source.startChar >= 0 && source.endChar >= source.startChar;
    const parts = [name];
    if (chunkNumber) parts.push(`chunk ${chunkNumber}`);
    if (rangeIsValid) parts.push(`characters ${source.startChar}-${source.endChar}`);
    return parts.join(", ");
}
module.exports = { safeSourceName, formatSourceCitation };
