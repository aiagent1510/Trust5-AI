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

module.exports = { tokenizeMemoryText, scoreMemoryMatch };
