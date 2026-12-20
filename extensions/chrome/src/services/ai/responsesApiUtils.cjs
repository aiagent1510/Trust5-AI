"use strict";

// Pure helpers for the OpenAI-compatible Responses API used for built-in web
// search. Meta Model API (Muse), xAI (Grok) and OpenAI run web search on
// /responses with a web_search tool. Kept free of browser APIs for tests.

const RESPONSES_WEB_SEARCH_HOSTS = Object.freeze([
    "api.meta.ai",
    "api.x.ai",
    "api.grok.com",
    "api.openai.com",
]);

function hostOf(baseUrl) {
    try {
        return new URL(String(baseUrl || "")).hostname.toLowerCase();
    } catch (_) {
        return "";
    }
}

function isResponsesEndpoint(provider, baseUrl) {
    const id = String(provider || "").toLowerCase();
    const host = hostOf(baseUrl);
    if (!["meta", "xai", "openai", "openai-compatible"].includes(id)) return false;
    if (!RESPONSES_WEB_SEARCH_HOSTS.includes(host)) return false;
    if (id === "openai") return host === "api.openai.com";
    if (id === "meta") return host === "api.meta.ai";
    if (id === "xai") return host === "api.x.ai" || host === "api.grok.com";
    return true;
}

function responsesInput(messages) {
    return (Array.isArray(messages) ? messages : []).map((message) => {
        const role = ["system", "developer", "assistant", "user"].includes(message?.role) ? message.role : "user";
        const text = String(message?.content ?? "");
        const images = Array.isArray(message?.images) ? message.images : [];
        if (!images.length) return { role, content: text };
        const textType = role === "assistant" ? "output_text" : "input_text";
        return {
            role,
            content: [
                ...images.map((image) => ({
                    type: "input_image",
                    image_url: "data:" + image.mimeType + ";base64," + image.data,
                })),
                { type: textType, text },
            ],
        };
    });
}

function buildResponsesRequest({ model, messages, maxTokens, webSearch = true, searchContextSize } = {}) {
    const body = {
        model: String(model || ""),
        input: responsesInput(messages),
        stream: true,
    };
    const limit = Number(maxTokens);
    if (Number.isFinite(limit) && limit > 0) body.max_output_tokens = Math.floor(limit);
    if (webSearch) {
        const tool = { type: "web_search" };
        if (["low", "medium", "high"].includes(searchContextSize)) tool.search_context_size = searchContextSize;
        body.tools = [tool];
    }
    return body;
}

/** Convert one Responses streaming event into answer text, reasoning text or an error. */
function extractResponsesStreamDelta(event) {
    const empty = { text: "", reasoning: "", error: "" };
    if (!event || typeof event !== "object") return empty;
    switch (event.type) {
        case "response.output_text.delta":
            return { text: String(event.delta || ""), reasoning: "", error: "" };
        case "response.refusal.delta":
            return { text: String(event.delta || ""), reasoning: "", error: "" };
        case "response.reasoning_summary_text.delta":
        case "response.reasoning_text.delta":
        case "response.reasoning.delta":
            return { text: "", reasoning: String(event.delta || ""), error: "" };
        case "response.failed":
            return {
                text: "",
                reasoning: "",
                error: String(event.response?.error?.message || event.error?.message || "The provider could not complete the response."),
            };
        case "error":
            return {
                text: "",
                reasoning: "",
                error: String(event.error?.message || event.message || "The provider reported an error."),
            };
        default:
            return empty;
    }
}

function extractResponsesCitations(response) {
    const found = [];
    const seen = new Set();
    const add = (annotation) => {
        if (!annotation || annotation.type !== "url_citation" || !annotation.url) return;
        const url = String(annotation.url);
        if (seen.has(url)) return;
        seen.add(url);
        found.push({ title: String(annotation.title || url), url });
    };
    const output = Array.isArray(response?.output) ? response.output : [];
    for (const item of output) {
        for (const part of Array.isArray(item?.content) ? item.content : []) {
            for (const annotation of Array.isArray(part?.annotations) ? part.annotations : []) add(annotation);
        }
    }
    return found;
}

function formatResponsesSources(citations, answerText = "") {
    const list = Array.isArray(citations) ? citations.filter((item) => item && item.url) : [];
    if (!list.length) return "";
    const text = String(answerText || "");
    const fresh = list.filter((item) => !text.includes(item.url));
    if (!fresh.length) return "";
    return "\n\nSources:\n" + fresh.map((item) => "- " + (item.title || item.url) + ": " + item.url).join("\n") + "\n";
}

function extractResponsesText(data) {
    if (!data || typeof data !== "object") return "";
    const output = Array.isArray(data.output) ? data.output : [];
    let text = "";
    for (const item of output) {
        if (item?.type !== "message") continue;
        for (const part of Array.isArray(item.content) ? item.content : []) {
            if (part?.type === "output_text" && typeof part.text === "string") text += part.text;
        }
    }
    if (text) return text;
    return typeof data.output_text === "string" ? data.output_text : "";
}

module.exports = {
    RESPONSES_WEB_SEARCH_HOSTS,
    isResponsesEndpoint,
    responsesInput,
    buildResponsesRequest,
    extractResponsesStreamDelta,
    extractResponsesCitations,
    formatResponsesSources,
    extractResponsesText,
};
