const STOP_WORDS = new Set(["about","after","again","also","and","are","because","been","before","being","between","but","can","could","did","does","for","from","had","has","have","here","how","in","into","its","just","more","most","not","our","out","over","same","should","some","such","than","that","the","their","them","then","there","these","they","this","those","through","too","under","very","was","were","what","when","where","which","while","who","will","with","would","you","your"]);

function tokenizeMemoryText(value) {
    return [...new Set(String(value || "").toLowerCase().match(/[a-z0-9][a-z0-9'-]{1,}/g) || [])]
        .filter((term) => !STOP_WORDS.has(term));
}

function scoreMemoryMatch(query, content) {
    const queryTerms = tokenizeMemoryText(query);
    const contentTerms = new Set(tokenizeMemoryText(content));
    if (!queryTerms.length || !contentTerms.size) return 0;
    const matches = queryTerms.filter((term) => contentTerms.has(term)).length;
    return matches / queryTerms.length;
}


function normalizeMemoryImport(payload) {
    if (!payload || typeof payload !== "object" || payload.format !== "trust5-memory-backup-v1" || !Array.isArray(payload.memories)) {
        throw new Error("This is not a supported Trust5 memory backup.");
    }
    if (payload.memories.length > 500) throw new Error("A memory backup can contain at most 500 notes.");
    const seen = new Set();
    return payload.memories.map((item) => {
        if (!item || typeof item.content !== "string") throw new Error("A memory backup contains an invalid note.");
        const content = item.content.trim();
        if (!content || content.length > 6000) throw new Error("Memory notes must contain 1–6,000 characters.");
        const label = typeof item.label === "string" ? item.label.trim().slice(0, 120) : "";
        return { label: label || "Saved note", content };
    }).filter((item) => {
        const key = item.content.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}
function formatMemoryExport(records) {
    const memories = (Array.isArray(records) ? records : [])
        .filter((item) => item && typeof item.content === "string" && item.content.trim())
        .map((item) => ({
            label: typeof item.label === "string" && item.label.trim() ? item.label.trim().slice(0, 120) : "Saved note",
            content: item.content.trim().slice(0, 6000),
        }));
    return { format: "trust5-memory-backup-v1", exportedAt: new Date().toISOString(), memories };
}
module.exports = { tokenizeMemoryText, scoreMemoryMatch, normalizeMemoryImport, formatMemoryExport };

