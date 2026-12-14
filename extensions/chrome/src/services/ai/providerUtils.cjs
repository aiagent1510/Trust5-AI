/**
 * Pure provider and vector helpers shared by the extension and Node tests.
 * Kept free of browser APIs so failure handling and vector scoring can be
 * regression-tested without launching Chrome.
 */

// Transient connectivity failures that should allow provider failover.
// Covers fetch/undici/network errors, DNS and socket failures in both
// browsers and Node so a temporarily unreachable provider is never
// misclassified as a permanent configuration problem.
const TRANSIENT_CONNECTION_PATTERN = new RegExp([
    /resource_exhausted|quota|billing|rate.?limit|too many requests|capacity|overloaded|temporarily unavailable/.source,
    /failed to fetch|fetch failed|networkerror|network error|network request failed/.source,
    /could not connect|cannot reach ollama|connection refused|connection reset|connection closed/.source,
    /socket hang up|socket error|econnrefused|econnreset|enotfound|eai_again|econnaborted/.source,
    /timed? ?out|timeout|deadline exceeded/.source,
    /net::err_|err_connection|err_name_not_resolved|err_address_unreachable/.source,
    /offline|service unavailable|bad gateway|gateway timeout/.source,
].join("|"));

/**
 * Classify a provider failure for failover decisions and diagnostics.
 * Distinguishes rate limits, provider server errors, connection errors,
 * timeouts, authentication errors and invalid requests/responses.
 *
 * @param {Error|*} error - Failure raised by a provider request
 * @returns {{retry: boolean, kind: string, reason: string}}
 *   retry  - whether another provider (or retry) may succeed
 *   kind   - machine-readable failure category:
 *            rate-limit, server-error, timeout, connection,
 *            auth, invalid-request, unknown
 *   reason - human-readable explanation
 */
function classifyFailoverError(error) {
    const message = String(error?.message || error || "").toLowerCase();
    const status = Number((message.match(/\b(\d{3})\b/) || [])[1] || 0);

    if (status === 429 || status === 402 || /resource_exhausted|quota|billing|rate.?limit|too many requests/.test(message)) {
        return { retry: true, kind: "rate-limit", reason: "rate limit or quota reached" };
    }
    if (status >= 500 && status <= 599) {
        return { retry: true, kind: "server-error", reason: "provider service error" };
    }
    if (status === 401 || status === 403 || /invalid api key|unauthorized|forbidden|authentication|permission denied|api key.*(invalid|incorrect|missing)|not authenticated/.test(message)) {
        return { retry: false, kind: "auth", reason: "authentication failed; check the provider API key" };
    }
    if (/timed? ?out|timeout|deadline exceeded/.test(message)) {
        return { retry: true, kind: "timeout", reason: "provider connection timed out" };
    }
    if (TRANSIENT_CONNECTION_PATTERN.test(message)) {
        return { retry: true, kind: "connection", reason: "provider unavailable or quota reached" };
    }
    if (status === 400 || status === 404 || status === 422 || /invalid request|invalid model|model not found|not found|unsupported|malformed|invalid response|could not parse/.test(message)) {
        return { retry: false, kind: "invalid-request", reason: "request or response rejected; check provider credentials, model and settings" };
    }
    return { retry: false, kind: "unknown", reason: "request rejected; check provider credentials, model and settings" };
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
