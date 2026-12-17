"use strict";
function safeHttpUrl(value) {
    let url;
    try { url = new URL(String(value || "")); } catch (_) { throw new Error("Enter a complete API or OpenAPI URL."); }
    const local = ["localhost", "127.0.0.1", "[::1]", "::1"].includes(url.hostname);
    if (url.username || url.password || !(url.protocol === "https:" || (url.protocol === "http:" && local))) {
        throw new Error("Only HTTPS URLs or HTTP loopback URLs are allowed. URL credentials are not accepted.");
    }
    return url;
}
async function readResponseTextLimited(response, maxBytes = 1_000_000) {
    const declared = Number(response?.headers?.get?.("content-length") || 0);
    if (declared > maxBytes) throw new Error(`OpenAPI specs larger than ${maxBytes / 1_000_000} MB are not accepted.`);
    if (!response?.body?.getReader) {
        const text = await response.text();
        if (new TextEncoder().encode(text).byteLength > maxBytes) throw new Error(`OpenAPI specs larger than ${maxBytes / 1_000_000} MB are not accepted.`);
        return text;
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let total = 0;
    let text = "";
    while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
            try { await reader.cancel(); } catch (_) { /* best-effort stop */ }
            throw new Error(`OpenAPI specs larger than ${maxBytes / 1_000_000} MB are not accepted.`);
        }
        text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
}
function discoverOpenAiCompatibleApi(spec, specUrl) {
    if (!spec || typeof spec !== "object" || !spec.openapi) throw new Error("The URL did not return a JSON OpenAPI 3 specification.");
    const paths = spec.paths && typeof spec.paths === "object" ? spec.paths : {};
    const chatPath = Object.keys(paths).find((path) => /(?:^|\/)chat\/completions\/?$/i.test(path) && paths[path]?.post) || "";
    const responsePath = Object.keys(paths).find((path) => /(?:^|\/)responses\/?$/i.test(path) && paths[path]?.post) || "";
    if (!chatPath && !responsePath) throw new Error("No POST /chat/completions or POST /responses operation was found. This API may not implement a supported OpenAI protocol.");
    const protocol = chatPath ? "chat-completions" : "responses";
    const selectedPath = chatPath || responsePath;
    const specLocation = safeHttpUrl(specUrl);
    const serverValue = Array.isArray(paths[selectedPath].post.servers) && paths[selectedPath].post.servers[0]?.url
        || Array.isArray(spec.servers) && spec.servers[0]?.url
        || specLocation.origin;
    const base = safeHttpUrl(new URL(serverValue, specLocation).toString());
    const suffix = protocol === "responses" ? "/responses" : "/chat/completions";
    const pathPrefix = selectedPath.slice(0, selectedPath.toLowerCase().lastIndexOf(suffix)).replace(/\/$/, "");
    if (pathPrefix && !base.pathname.endsWith(pathPrefix)) base.pathname = (base.pathname.replace(/\/$/, "") + pathPrefix).replace(/\/{2,}/g, "/");
    base.search = ""; base.hash = "";
    const modelPath = Object.keys(paths).find((path) => /(?:^|\/)models\/?$/i.test(path) && paths[path]?.get);
    return {
        baseUrl: base.toString().replace(/\/$/, ""),
        chatPath,
        responsePath,
        protocol,
        modelDiscovery: Boolean(modelPath),
        title: String(spec.info?.title || "OpenAI-compatible API").slice(0, 120),
        version: String(spec.info?.version || "").slice(0, 40),
    };
}
module.exports = { safeHttpUrl, readResponseTextLimited, discoverOpenAiCompatibleApi };
