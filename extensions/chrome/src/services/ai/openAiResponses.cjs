"use strict";

function responseContent(message) {
    const content = [];
    if (message.content) content.push({ type: "input_text", text: String(message.content) });
    for (const image of message.images || []) {
        if (image && /^image\/(png|jpeg|webp)$/.test(image.mimeType || "") && typeof image.data === "string") {
            content.push({ type: "input_image", image_url: `data:${image.mimeType};base64,${image.data}` });
        }
    }
    return content;
}

function buildResponsesRequest({ model, messages, maxTokens, temperature, stream = false, tools = [], toolChoice = "auto" }) {
    const system = messages.find((message) => message.role === "system")?.content || "";
    const input = [];
    for (const message of messages) {
        if (message.role === "system") continue;
        if (message.role === "tool") {
            if (!message.tool_call_id) throw new Error("OpenAI Responses tool results require a matching call ID.");
            input.push({ type: "function_call_output", call_id: String(message.tool_call_id), output: String(message.content || "") });
        } else if (message.role === "assistant" && Array.isArray(message.tool_calls)) {
            for (const call of message.tool_calls) {
                if (call?.type !== "function" || !call.id || !call.function?.name) throw new Error("OpenAI Responses function-call history is malformed.");
                const rawArguments = call.function.arguments;
                const argumentsText = typeof rawArguments === "string" ? rawArguments : JSON.stringify(rawArguments || {});
                input.push({ type: "function_call", call_id: String(call.id), name: String(call.function.name), arguments: argumentsText });
            }
            if (message.content) input.push({ role: "assistant", content: String(message.content) });
        } else if (["user", "assistant"].includes(message.role)) {
            input.push(message.role === "assistant"
                ? { role: "assistant", content: String(message.content || "") }
                : { role: "user", content: responseContent(message) });
        }
    }
    return {
        model,
        ...(system ? { instructions: system } : {}),
        input,
        max_output_tokens: maxTokens,
        // Reasoning models reject temperature; leave sampling at the provider default for those models.
        ...(!/^(?:o[1-9]|gpt-[56])/i.test(String(model || "")) && Number.isFinite(temperature) ? { temperature } : {}),
        stream: Boolean(stream),
        store: false,
        ...(tools.length ? { tools: tools.map((tool) => ({
            type: "function", name: tool.function.name,
            description: tool.function.description || "",
            parameters: tool.function.parameters || { type: "object", properties: {} },
        })), tool_choice: toolChoice } : {}),
    };
}

function extractResponsesText(response) {
    if (typeof response?.output_text === "string") return response.output_text;
    return (Array.isArray(response?.output) ? response.output : [])
        .flatMap((item) => Array.isArray(item?.content) ? item.content : [])
        .filter((item) => item?.type === "output_text" && typeof item.text === "string")
        .map((item) => item.text).join("");
}


function extractResponsesToolCalls(response) {
    const calls = new Map();
    for (const item of Array.isArray(response?.output) ? response.output : []) {
        if (item?.type !== "function_call") continue;
        collectResponsesToolCall(calls, {
            id: String(item.call_id || item.id || ""),
            type: "function",
            function: { name: item.name, arguments: item.arguments || "{}" },
        });
    }
    return Array.from(calls.values()).map((call) => {
        let args;
        try {
            args = JSON.parse(call.function.arguments || "{}");
        } catch (_) {
            throw new Error("The Responses API returned invalid JSON for function arguments; the call was not executed.");
        }
        if (!args || typeof args !== "object" || Array.isArray(args)) {
            throw new Error("The Responses API returned non-object function arguments; the call was not executed.");
        }
        return { id: call.id, name: call.function.name, arguments: args };
    });
}

function collectResponsesToolCall(calls, toolCall) {
    if (!toolCall || typeof toolCall.id !== "string" || !toolCall.id.trim() || typeof toolCall.function?.name !== "string" || !toolCall.function.name.trim()) {
        throw new Error("The Responses API returned a function call without a valid call ID or name; it was not executed.");
    }
    if (calls.has(toolCall.id)) throw new Error("The Responses API returned a duplicate function call ID; no MCP call was executed.");
    if (calls.size >= 10) throw new Error("The Responses API returned too many MCP function calls.");
    const args = String(toolCall.function.arguments || "{}");
    if (args.length > 20_000) throw new Error("MCP tool arguments exceeded the 20 KB safety limit.");
    calls.set(toolCall.id, { ...toolCall, function: { ...toolCall.function, arguments: args } });
}

function parseResponsesEvent(event) {
    if (event?.type === "response.completed") return { text: "", completed: true };
    if (event?.type === "response.incomplete") throw new Error("The Responses API ended before completing the response; no MCP tool call was executed.");
    if (event?.type === "response.output_text.delta" && typeof event.delta === "string") return { text: event.delta };
    if (event?.type === "response.output_item.done" && event.item?.type === "function_call") {
        return { text: "", toolCall: { id: event.item.call_id, type: "function", function: { name: event.item.name, arguments: event.item.arguments || "{}" } } };
    }
    if (event?.type === "response.function_call_arguments.done") return { text: "", argumentsDone: true };
    if (event?.type === "response.failed") throw new Error(event.response?.error?.message || "OpenAI Responses request failed.");
    if (event?.type === "error") throw new Error(event.message || event.error?.message || "OpenAI Responses stream error.");
    return { text: "" };
}

module.exports = { buildResponsesRequest, extractResponsesText, extractResponsesToolCalls, parseResponsesEvent, collectResponsesToolCall };
