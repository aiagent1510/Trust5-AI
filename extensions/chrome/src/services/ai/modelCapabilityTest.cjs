"use strict";
const TEST_TOOL = { type: "function", function: { name: "trust5_echo", description: "Echo a short test value.", parameters: { type: "object", properties: { value: { type: "string" } }, required: ["value"] } } };
const TINY_RED_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
function route(profile) {
    const provider = String(profile?.provider || "");
    const base = String(profile?.baseUrl || "").replace(/\/+$/, "");
    if (provider === "ollama") return { provider, base: base || "http://localhost:11434", label: "Ollama" };
    if (provider === "anthropic") return { provider, base: "https://api.anthropic.com", label: "Anthropic" };
    if (provider === "gemini") return { provider, base: "https://generativelanguage.googleapis.com", label: "Gemini" };
    if (!base) throw new Error("This model profile has no API base URL.");
    return { provider, base, label: provider };
}
function responseContent(provider, data) {
    if (provider === "ollama") return data.message?.content || data.response || "";
    if (provider === "anthropic") return (data.content || []).filter((part) => part.type === "text").map((part) => part.text).join("");
    if (provider === "gemini") return (data.candidates?.[0]?.content?.parts || []).map((part) => part.text || "").join("");
    return data.choices?.[0]?.message?.content || "";
}
function buildRequest(target, profile, key, kind) {
    const model = String(profile.model || "");
    const prompt = kind === "vision" ? "What is the dominant colour in this image? Reply with one colour." : "Reply with exactly TRUST5_OK.";
    if (target.provider === "ollama") return { url: target.base + "/api/chat", headers: { "Content-Type": "application/json" }, body: { model, stream: false, messages: [{ role: "user", content: prompt, ...(kind === "vision" ? { images: [TINY_RED_PNG] } : {}) }], ...(kind === "tools" ? { tools: [{ type: "function", function: TEST_TOOL.function }] } : {}), options: { temperature: 0, num_predict: 40 } } };
    if (target.provider === "anthropic") {
        const body = { model, max_tokens: 48, messages: [{ role: "user", content: kind === "vision" ? [{ type: "text", text: prompt }, { type: "image", source: { type: "base64", media_type: "image/png", data: TINY_RED_PNG } }] : prompt }] };
        if (kind === "tools") { body.tools = [{ name: "trust5_echo", description: "Echo a short test value.", input_schema: TEST_TOOL.function.parameters }]; body.tool_choice = { type: "tool", name: "trust5_echo" }; }
        return { url: target.base + "/v1/messages", headers: { "Content-Type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" }, body };
    }
    if (target.provider === "gemini") {
        const parts = [{ text: prompt }];
        if (kind === "vision") parts.push({ inlineData: { mimeType: "image/png", data: TINY_RED_PNG } });
        const body = { contents: [{ role: "user", parts }], generationConfig: { temperature: 0, maxOutputTokens: 48 } };
        if (kind === "tools") { body.tools = [{ functionDeclarations: [{ name: "trust5_echo", description: "Echo a short test value.", parameters: { type: "OBJECT", properties: { value: { type: "STRING" } }, required: ["value"] } }] }]; body.toolConfig = { functionCallingConfig: { mode: "ANY", allowedFunctionNames: ["trust5_echo"] } }; }
        return { url: target.base + "/v1beta/models/" + encodeURIComponent(model) + ":generateContent", headers: { "Content-Type": "application/json", "x-goog-api-key": key }, body };
    }
    const url = target.base + "/chat/completions";
    const headers = { "Content-Type": "application/json", ...(key ? { Authorization: "Bearer " + key } : {}) };
    let content = prompt;
    if (kind === "vision") content = [{ type: "text", text: prompt }, { type: "image_url", image_url: { url: "data:image/png;base64," + TINY_RED_PNG } }];
    const body = { model, messages: [{ role: "user", content }], temperature: 0, max_tokens: 48 };
    if (kind === "tools") { body.tools = [TEST_TOOL]; body.tool_choice = { type: "function", function: { name: "trust5_echo" } }; }
    return { url, headers, body };
}
function hasToolCall(provider, data) {
    if (provider === "ollama") return Boolean(data.message?.tool_calls?.some((call) => call.function?.name === "trust5_echo"));
    if (provider === "anthropic") return Boolean(data.content?.some((part) => part.type === "tool_use" && part.name === "trust5_echo"));
    if (provider === "gemini") return Boolean(data.candidates?.[0]?.content?.parts?.some((part) => part.functionCall?.name === "trust5_echo"));
    return Boolean(data.choices?.[0]?.message?.tool_calls?.some((call) => call.function?.name === "trust5_echo"));
}
async function testModelCapabilities(profile, apiKey = "", options = {}) {
    const target = route(profile);
    if (!String(profile?.model || "").trim()) throw new Error("Choose a model before testing capabilities.");
    if (["openai", "anthropic", "gemini", "zai", "openrouter", "groq", "deepseek", "mistral", "xai", "together", "fireworks", "cerebras", "perplexity", "arena", "opencode", "ovhcloud", "huggingface"].includes(target.provider) && !apiKey) throw new Error("Add this profile's API key before testing it.");
    const results = { text: "not-run", tools: "not-run", vision: "not-run" };
    const errors = {};
    const started = Date.now();
    const run = async (kind) => {
        if (options.signal?.aborted) throw new DOMException("Capability test cancelled.", "AbortError");
        options.onProgress?.({ stage: kind, status: "running" });
        try {
            const request = buildRequest(target, profile, apiKey, kind);
            const response = await (options.fetch || globalThis.fetch)(request.url, { method: "POST", headers: request.headers, body: JSON.stringify(request.body), signal: options.signal });
            const raw = await response.text();
            let data = {}; try { data = raw ? JSON.parse(raw) : {}; } catch (_) { throw new Error("Provider returned a non-JSON response."); }
            if (!response.ok) throw new Error(String(data?.error?.message || data?.error?.type || data?.message || response.statusText || "Request failed").slice(0, 500) + " (HTTP " + response.status + ")");
            if (kind === "tools" ? !hasToolCall(target.provider, data) : !String(responseContent(target.provider, data)).trim()) throw new Error(kind === "tools" ? "Model did not request the test tool." : "Model returned no text.");
            results[kind] = "pass"; options.onProgress?.({ stage: kind, status: "pass" });
        } catch (error) {
            if (error.name === "AbortError") throw error;
            results[kind] = "fail"; errors[kind] = String(error.message || error).slice(0, 500); options.onProgress?.({ stage: kind, status: "fail", detail: errors[kind] });
        }
    };
    await run("text"); await run("tools"); await run("vision");
    const passed = Object.values(results).filter((value) => value === "pass").length;
    return { provider: target.provider, model: String(profile.model), results, errors, overall: passed === 3 ? "pass" : passed ? "partial" : "fail", latencyMs: Date.now() - started, testedAt: new Date().toISOString() };
}
module.exports = { route, buildRequest, testModelCapabilities };
