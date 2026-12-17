"use strict";

const TASK_PROMPTS = Object.freeze({
    chat: "Reply with exactly: TRUST5_CHAT_OK",
    coding: "Write a JavaScript function named add that returns the sum of two numbers. Return only a short code block.",
    vision: "Describe the contents of the supplied test image in one short sentence. If you cannot inspect images, say IMAGE_UNSUPPORTED.",
    browser: "Call the supplied function trust5_probe with {\\"status\\":\\"ok\\"}. Do not answer in prose.",
});

const TEST_IMAGE = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI2NCIgaGVpZ2h0PSI2NCI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiBmaWxsPSJ3aGl0ZSIvPjxjaXJjbGUgY3g9IjMyIiBjeT0iMzIiIHI9IjE4IiBmaWxsPSIjMDA4OGZmIi8+PC9zdmc+";

function safeEndpoint(baseUrl) {
    const parsed = new URL(String(baseUrl || ""));
    const local = ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname);
    if (parsed.protocol !== "https:" && !(local && parsed.protocol === "http:")) {
        throw new Error("Benchmark only allows HTTPS providers or localhost.");
    }
    if (parsed.username || parsed.password) throw new Error("Credentials must not be embedded in provider URLs.");
    return parsed.toString().replace(/\/+$/, "");
}

function extractMessage(data) {
    const message = data?.choices?.[0]?.message || {};
    const content = typeof message.content === "string" ? message.content : Array.isArray(message.content)
        ? message.content.map((part) => part.text || "").join(" ") : "";
    return { content, toolCalls: Array.isArray(message.tool_calls) ? message.tool_calls : [] };
}

async function benchmarkOpenAICompatible(profile, task = "chat", options = {}) {
    const prompt = TASK_PROMPTS[task];
    if (!prompt) throw new Error("Unsupported benchmark task.");
    const base = safeEndpoint(profile.baseUrl);
    const model = String(profile.model || "").trim();
    if (!model) throw new Error("Choose a model before benchmarking.");
    const key = String(options.apiKey || "").trim();
    const headers = { "Content-Type": "application/json" };
    if (key) headers.Authorization = "Bearer " + key;
    const userContent = task === "vision" ? [
        { type: "text", text: prompt },
        { type: "image_url", image_url: { url: TEST_IMAGE } },
    ] : prompt;
    const body = {
        model,
        messages: [{ role: "user", content: userContent }],
        max_tokens: task === "coding" ? 160 : 64,
        temperature: 0,
        stream: false,
    };
    if (task === "browser") {
        body.tools = [{
            type: "function",
            function: {
                name: "trust5_probe",
                description: "A harmless local benchmark function. Do not perform any external action.",
                parameters: { type: "object", properties: { status: { type: "string" } }, required: ["status"], additionalProperties: false },
            },
        }];
        body.tool_choice = { type: "function", function: { name: "trust5_probe" } };
    }
    const controller = new AbortController();
    const timeoutMs = Math.max(3000, Math.min(30000, Number(options.timeoutMs) || 15000));
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    const startedAt = Date.now();
    try {
        const response = await (options.fetchImpl || fetch)(base + "/chat/completions", {
            method: "POST", headers, body: JSON.stringify(body), signal: controller.signal,
        });
        const latencyMs = Date.now() - startedAt;
        const raw = await response.text();
        let data = {};
        try { data = raw ? JSON.parse(raw) : {}; } catch (_) { data = {}; }
        if (!response.ok) {
            return { task, passed: false, status: response.status === 429 ? "rate-limited" : response.status === 401 || response.status === 403 ? "needs-key" : "error", httpStatus: response.status, latencyMs, message: String(data?.error?.message || data?.error || response.statusText || "Request failed").slice(0, 220) };
        }
        const result = extractMessage(data);
        const text = result.content.trim();
        let passed = Boolean(text);
        if (task === "chat") passed = /TRUST5_CHAT_OK/i.test(text);
        if (task === "coding") passed = /function\s+add|const\s+add|=>/.test(text) && /return|\+/.test(text);
        if (task === "vision") passed = Boolean(text) && !/IMAGE_UNSUPPORTED/i.test(text);
        if (task === "browser") passed = result.toolCalls.some((call) => call.function?.name === "trust5_probe");
        return { task, passed, status: passed ? "passed" : "unsupported-or-failed", httpStatus: response.status, latencyMs, message: passed ? "Task probe passed." : "Endpoint responded, but the model did not pass this task probe.", preview: text.slice(0, 240), toolCalls: result.toolCalls.length };
    } catch (error) {
        return { task, passed: false, status: error?.name === "AbortError" ? "timeout" : "network-error", httpStatus: 0, latencyMs: Date.now() - startedAt, message: String(error?.message || error).slice(0, 220) };
    } finally {
        clearTimeout(timeout);
    }
}

module.exports = { TASK_PROMPTS, safeEndpoint, benchmarkOpenAICompatible };
