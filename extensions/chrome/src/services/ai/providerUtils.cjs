/**
 * Pure provider and vector helpers shared by the extension and Node tests.
 * Kept free of browser APIs so failure handling and vector scoring can be
 * regression-tested without launching Chrome.
 */
function classifyFailoverError(error) {
    const message = String(error?.message || error || "").toLowerCase();
    const status = Number((message.match(/\b(\d{3})\b/) || [])[1] || 0);
    if (status === 429 || status === 402) return { retry: true, reason: "rate limit or quota reached" };
    if (status >= 500 && status <= 599) return { retry: true, reason: "provider service error" };
    if (/resource_exhausted|quota|billing|rate.?limit|too many requests|capacity|overloaded|temporarily unavailable|failed to fetch|networkerror|could not connect|cannot reach ollama|timed? ?out|timeout/.test(message)) {
        return { retry: true, reason: "provider unavailable or quota reached" };
    }
    return { retry: false, reason: "request rejected; check provider credentials, model and settings" };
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

module.exports = { classifyFailoverError, cosineSimilarity };
