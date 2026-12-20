"use strict";

// Pure parsing helpers for provider streaming events. Kept free of browser
// APIs so reasoning and answer deltas can be unit tested in Node.

function textFromContent(value) {
    if (typeof value === "string") return value;
    if (Array.isArray(value)) {
        return value.map((part) => {
            if (typeof part === "string") return part;
            if (part && typeof part.text === "string") return part.text;
            return "";
        }).join("");
    }
    if (value && typeof value.text === "string") return value.text;
    return "";
}

function extractReasoningValue(delta) {
    if (!delta || typeof delta !== "object") return "";
    const direct = [delta.reasoning_content, delta.reasoning, delta.thinking];
    for (const value of direct) {
        const text = textFromContent(value);
        if (text) return text;
    }
    if (Array.isArray(delta.reasoning_details)) {
        return delta.reasoning_details.map((item) => {
            const candidate = item && typeof item === "object" ? (item.text ?? item.summary ?? item.content) : item;
            return textFromContent(candidate);
        }).join("");
    }
    return "";
}

/**
 * Convert one parsed provider stream event into answer text and reasoning text.
 * Supports Ollama, Anthropic thinking blocks, Gemini thought parts and
 * OpenAI-compatible reasoning deltas (Meta Muse, xAI Grok, DeepSeek, OpenRouter).
 */
function extractProviderStreamDelta(provider, event) {
    const empty = { text: "", reasoning: "" };
    if (!event || typeof event !== "object") return empty;

    if (provider === "ollama") {
        const message = event.message || {};
        return {
            text: textFromContent(message.content ?? event.response ?? ""),
            reasoning: textFromContent(message.thinking ?? event.thinking ?? ""),
        };
    }

    if (provider === "anthropic") {
        if (event.type === "content_block_delta") {
            if (event.delta?.type === "text_delta") return { text: String(event.delta.text || ""), reasoning: "" };
            if (event.delta?.type === "thinking_delta") return { text: "", reasoning: String(event.delta.thinking || "") };
        }
        return empty;
    }

    if (provider === "gemini") {
        const parts = event.candidates?.[0]?.content?.parts || [];
        let text = "";
        let reasoning = "";
        for (const part of parts) {
            if (!part || typeof part.text !== "string") continue;
            if (part.thought === true) reasoning += part.text;
            else text += part.text;
        }
        return { text, reasoning };
    }

    const choice = event.choices?.[0];
    const delta = choice?.delta || choice?.message || {};
    return {
        text: textFromContent(delta.content),
        reasoning: extractReasoningValue(delta),
    };
}

module.exports = {
    extractProviderStreamDelta,
};
