"use strict";

const DEFAULT_ENDPOINTS = { ollama: "http://localhost:11434", "openai-compatible": "http://localhost:1235/v1" };

async function readResponseTextLimited(response, maxBytes = 256 * 1024) {
    const declared = Number(response.headers?.get?.("content-length"));
    if (Number.isFinite(declared) && declared > maxBytes) throw new Error("Local endpoint response exceeded the 256 KB smoke-test limit.");
    if (!response.body?.getReader) {
        const text = await response.text();
        if (Buffer.byteLength(text, "utf8") > maxBytes) throw new Error("Local endpoint response exceeded the 256 KB smoke-test limit.");
        return text;
    }
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) {
            await reader.cancel().catch(() => {});
            throw new Error("Local endpoint response exceeded the 256 KB smoke-test limit.");
        }
        chunks.push(value);
    }
    const combined = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { combined.set(chunk, offset); offset += chunk.byteLength; }
    return new TextDecoder().decode(combined);
}

function parseLoopbackEndpoint(value) {
    let url;
    try { url = new URL(String(value || "")); } catch (_) { throw new Error("Set TRUST5_SMOKE_BASE_URL to a valid local HTTP endpoint."); }
    const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (url.protocol !== "http:" || !["localhost", "127.0.0.1", "::1"].includes(hostname) || url.username || url.password || url.search || url.hash) {
        throw new Error("The local smoke test permits only credential-free HTTP loopback endpoints (localhost, 127.0.0.1, or ::1).");
    }
    return url;
}

async function runLocalSmoke({ env = process.env, fetchImpl = fetch } = {}) {
    if (env.TRUST5_LOCAL_SMOKE !== "1") throw new Error("Live local smoke tests are opt-in. Set TRUST5_LOCAL_SMOKE=1 to confirm that a short test prompt may be sent to your local model.");
    const provider = env.TRUST5_SMOKE_PROVIDER || "ollama";
    if (!Object.prototype.hasOwnProperty.call(DEFAULT_ENDPOINTS, provider)) throw new Error("TRUST5_SMOKE_PROVIDER must be ollama or openai-compatible.");
    const model = String(env.TRUST5_SMOKE_MODEL || "").trim();
    if (!model || model.length > 200) throw new Error("Set TRUST5_SMOKE_MODEL to an installed local model name (maximum 200 characters).");
    const base = parseLoopbackEndpoint(env.TRUST5_SMOKE_BASE_URL || DEFAULT_ENDPOINTS[provider]);
    const marker = "TRUST5_LOCAL_SMOKE_OK";
    const prompt = "This is a local connectivity test. Reply with the exact text " + marker + " and nothing else.";
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 60_000);
    try {
        let url;
        let body;
        if (provider === "ollama") {
            url = new URL("/api/chat", base);
            body = { model, stream: false, messages: [{ role: "user", content: prompt }] };
        } else {
            const normalized = base.pathname.replace(/\/$/, "");
            url = new URL(normalized.endsWith("/chat/completions") ? normalized : normalized + "/chat/completions", base.origin);
            body = { model, stream: false, max_tokens: 32, messages: [{ role: "user", content: prompt }] };
        }
        const response = await fetchImpl(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
            signal: controller.signal,
        });
        const raw = await readResponseTextLimited(response);
        if (!response.ok) throw new Error("Local endpoint returned HTTP " + response.status + ": " + raw.slice(0, 500));
        let data;
        try { data = JSON.parse(raw); } catch (_) { throw new Error("Local endpoint returned invalid JSON."); }
        const content = provider === "ollama" ? data?.message?.content : data?.choices?.[0]?.message?.content;
        if (typeof content !== "string" || !content.trim()) throw new Error("Local endpoint response did not contain assistant text.");
        return { provider, model, endpoint: url.origin + url.pathname, content: content.trim(), markerMatched: content.includes(marker) };
    } finally {
        clearTimeout(timeout);
    }
}

if (require.main === module) {
    runLocalSmoke().then((result) => {
        console.log("Local smoke test succeeded: " + result.provider + " · " + result.model + " · " + result.endpoint);
        console.log("Model reply: " + result.content.slice(0, 300));
        if (!result.markerMatched) console.warn("The endpoint responded, but the model did not echo the requested marker exactly.");
    }).catch((error) => {
        console.error("Local smoke test failed: " + (error.name === "AbortError" ? "timed out after 60 seconds" : error.message));
        process.exitCode = 1;
    });
}

module.exports = { parseLoopbackEndpoint, runLocalSmoke };
