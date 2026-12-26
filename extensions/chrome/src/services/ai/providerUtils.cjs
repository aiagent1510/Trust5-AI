/**
 * Pure provider and vector helpers shared by the extension and Node tests.
 * Kept free of browser APIs so failure handling and vector scoring can be
 * regression-tested without launching Chrome.
 */
function classifyFailoverError(error) {
    const message = String(error?.message || error || "").toLowerCase();
    const status = Number(error?.status || error?.statusCode || error?.response?.status || (message.match(/\b(\d{3})\b/) || [])[1] || 0);
    if (status === 401 || status === 403 || /invalid api key|unauthorized|authentication failed|permission denied/.test(message)) {
        return { retry: false, kind: "authentication", reason: "provider credentials or permissions were rejected" };
    }
    if (status === 400 || status === 404 || status === 422 || /invalid model|unknown model|bad request|unsupported parameter|invalid request/.test(message)) {
        return { retry: false, kind: "invalid-request", reason: "provider rejected the model or request parameters" };
    }
    if (error?.unavailable === true) {
        return { retry: true, kind: "connection", reason: "provider endpoint could not be reached" };
    }
    if (status === 429 || status === 402 || /resource_exhausted|quota|billing|rate.?limit|too many requests|capacity/.test(message)) {
        return { retry: true, kind: "rate-limit", reason: "provider rate limit or quota reached" };
    }
    if (status >= 500 && status <= 599 || /temporarily unavailable|overloaded|provider service error/.test(message)) {
        return { retry: true, kind: "server-error", reason: "provider service is temporarily unavailable" };
    }
    if (/timed? ?out|timeout|deadline exceeded|etimedout/.test(message)) {
        return { retry: true, kind: "timeout", reason: "provider request timed out" };
    }
    if (/failed to fetch|networkerror|could not connect|cannot reach ollama|econnrefused|ehostunreach|enotfound|network request failed/.test(message)) {
        return { retry: true, kind: "connection", reason: "provider endpoint could not be reached" };
    }
    return { retry: false, kind: "unknown", reason: "request failed for an unclassified reason; inspect provider diagnostics" };
}

function cosineSimilarity(left, right) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length || !left.length) return null;
    let dot = 0;
    let leftNorm = 0;
    let rightNorm = 0;
    for (let i = 0; i < left.length; i++) {
        const a = Number(left[i]);
        const b = Number(right[i]);
        if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
        dot += a * b;
        leftNorm += a * a;
        rightNorm += b * b;
    }
    if (!leftNorm || !rightNorm) return null;
    return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm));
}



function splitSpeechText(value, maxLength = 220) {
    const text = String(value || "")
        .replace(/\r/g, "")
        .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, "$1")
        .replace(/https?:\/\/\S+/g, "")
        .replace(/\*\*|__|~~|`/g, "")
        .replace(/^\s{0,3}#{1,6}\s+/gm, "")
        .replace(/\s+/g, " ")
        .trim();
    const limit = Math.max(80, Number(maxLength) || 220);
    const chunks = [];
    let remaining = text;
    while (remaining.length > limit) {
        let boundary = Math.max(
            remaining.lastIndexOf(". ", limit),
            remaining.lastIndexOf("? ", limit),
            remaining.lastIndexOf("! ", limit),
            remaining.lastIndexOf("; ", limit)
        );
        if (boundary < Math.floor(limit * 0.55)) boundary = remaining.lastIndexOf(" ", limit);
        if (boundary <= 0) boundary = limit;
        const end = boundary + (remaining[boundary] === " " ? 1 : 0);
        const chunk = remaining.slice(0, end).trim();
        if (chunk) chunks.push(chunk);
        remaining = remaining.slice(end).trim();
    }
    if (remaining) chunks.push(remaining);
    return chunks;
}

module.exports = { classifyFailoverError, cosineSimilarity, splitSpeechText };
