import storageManager from "../storage/storageManager";
import { StorageCategoryEnum } from "../storage/enums";
import modelProfileUtils from "./modelProfiles.cjs";

const { normalizeModelProfile, apiKeyNameForProvider } = modelProfileUtils;
const KEYS = StorageCategoryEnum.ApiKeys;
const BLUE_PIXEL = "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAJklEQVR4nO3NsQkAAAjAsP7/tF7hIASyp5pjAoFAIBAIBAKB4Emw";

async function getKey(provider) {
    const name = apiKeyNameForProvider(provider);
    return name ? String(await storageManager.getValue(KEYS, name) || "").trim() : "";
}

async function request(url, headers, body, label) {
    let response;
    try {
        response = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
    } catch (error) {
        throw new Error(label + " connection failed: " + error.message);
    }
    const raw = await response.text();
    let data = {};
    try { data = raw ? JSON.parse(raw) : {}; } catch (_) { data = { message: raw }; }
    if (!response.ok) {
        const detail = data?.error?.message || data?.error || data?.message || response.statusText;
        const error = new Error(label + " returned " + response.status + ": " + detail);
        error.status = response.status;
        throw error;
    }
    return data;
}

function outcome(error) {
    if (error.status === 400 || error.status === 404 || error.status === 405 || error.status === 415 || error.status === 422) {
        return { status: "unsupported", detail: error.message };
    }
    return { status: "unknown", detail: error.message };
}

function openAIBase(profile) {
    return String(profile.baseUrl || (profile.provider === "openai" ? "https://api.openai.com/v1" : "")).replace(/\/+$/, "");
}

export async function testModelCapabilities(profile, apiKeyOverride = "") {
    const selected = normalizeModelProfile(profile);
    const key = String(apiKeyOverride || await getKey(selected.provider) || "").trim();
    const result = {
        provider: selected.provider,
        model: selected.model,
        text: { status: "supported", detail: "The text connection test has already succeeded." },
        vision: { status: "unknown", detail: "Not tested." },
        tools: { status: "unknown", detail: "Not tested." },
        testedAt: new Date().toISOString(),
    };

    const run = async (kind, callback) => {
        try {
            const data = await callback();
            result[kind] = { status: "supported", detail: kind === "vision"
                ? "The model accepted an image and returned a response."
                : "The model returned a structured function/tool call." };
            return data;
        } catch (error) {
            result[kind] = outcome(error);
            return null;
        }
    };

    if (selected.provider === "ollama") {
        const base = selected.baseUrl.replace(/\/+$/, "");
        await run("vision", async () => {
            const data = await request(base + "/api/chat", { "Content-Type": "application/json" }, {
                model: selected.model,
                messages: [{ role: "user", content: "Look at this image. Reply with the single word BLUE if it is blue, otherwise reply UNKNOWN.", images: [BLUE_PIXEL] }],
                stream: false,
                options: { temperature: 0, num_predict: 8 },
            }, "Ollama vision probe");
            const reply = String(data.message?.content || data.response || "").trim();
            if (!reply) throw new Error("Ollama accepted the image request but returned no text.");
            if (/blue/i.test(reply)) return data;
            const error = new Error("Image request was accepted, but the model did not identify the blue test image. Vision is not confirmed.");
            error.status = 0;
            throw error;
        });
        await run("tools", async () => {
            const data = await request(base + "/api/chat", { "Content-Type": "application/json" }, {
                model: selected.model,
                messages: [{ role: "user", content: "Call the trust5_probe function now." }],
                tools: [{ type: "function", function: { name: "trust5_probe", description: "Capability test function", parameters: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] } } }],
                stream: false,
                options: { temperature: 0, num_predict: 32 },
            }, "Ollama tool probe");
            if (!Array.isArray(data.message?.tool_calls) || !data.message.tool_calls.some((call) => call.function?.name === "trust5_probe")) {
                const error = new Error("The model responded without issuing the requested tool call.");
                error.status = 422;
                throw error;
            }
            return data;
        });
        return result;
    }

    if (selected.provider === "openai" || selected.provider === "openai-compatible") {
        const base = openAIBase(selected);
        const headers = { "Content-Type": "application/json", ...(key ? { Authorization: "Bearer " + key } : {}) };
        await run("vision", async () => {
            const data = await request(base + "/chat/completions", headers, {
                model: selected.model,
                messages: [{ role: "user", content: [
                    { type: "text", text: "Look at this image. Reply with the single word BLUE if it is blue, otherwise reply UNKNOWN." },
                    { type: "image_url", image_url: { url: "data:image/png;base64," + BLUE_PIXEL } },
                ] }],
                max_tokens: 12, temperature: 0,
            }, "OpenAI-compatible vision probe");
            const reply = String(data.choices?.[0]?.message?.content || "");
            if (!reply) throw new Error("The endpoint accepted the image request but returned no text.");
            if (/blue/i.test(reply)) return data;
            const error = new Error("Image request was accepted, but the model did not identify the blue test image. Vision is not confirmed.");
            error.status = 422;
            throw error;
        });
        await run("tools", async () => {
            const data = await request(base + "/chat/completions", headers, {
                model: selected.model,
                messages: [{ role: "user", content: "Call the trust5_probe function now." }],
                tools: [{ type: "function", function: { name: "trust5_probe", description: "Capability test function", parameters: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] } } }],
                tool_choice: { type: "function", function: { name: "trust5_probe" } },
                max_tokens: 80, temperature: 0,
            }, "OpenAI-compatible tool probe");
            if (!data.choices?.[0]?.message?.tool_calls?.some((call) => call.function?.name === "trust5_probe")) {
                const error = new Error("The model responded without issuing the requested tool call.");
                error.status = 422;
                throw error;
            }
            return data;
        });
        return result;
    }

    if (selected.provider === "anthropic") {
        const headers = {
            "Content-Type": "application/json", "x-api-key": key,
            "anthropic-version": "2023-06-01",
            "anthropic-dangerous-direct-browser-access": "true",
        };
        await run("vision", async () => {
            const data = await request("https://api.anthropic.com/v1/messages", headers, {
                model: selected.model, max_tokens: 12, temperature: 0,
                messages: [{ role: "user", content: [
                    { type: "text", text: "Look at this image. Reply with the single word BLUE if it is blue, otherwise reply UNKNOWN." },
                    { type: "image", source: { type: "base64", media_type: "image/png", data: BLUE_PIXEL } },
                ] }],
            }, "Anthropic vision probe");
            const reply = (data.content || []).filter((part) => part.type === "text").map((part) => part.text).join("");
            if (/blue/i.test(reply)) return data;
            const error = new Error("Image request was accepted, but the model did not identify the blue test image. Vision is not confirmed.");
            error.status = 422;
            throw error;
        });
        await run("tools", async () => {
            const data = await request("https://api.anthropic.com/v1/messages", headers, {
                model: selected.model, max_tokens: 80,
                tools: [{ name: "trust5_probe", description: "Capability test function", input_schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] } }],
                tool_choice: { type: "tool", name: "trust5_probe" },
                messages: [{ role: "user", content: "Call the trust5_probe function now." }],
            }, "Anthropic tool probe");
            if (!data.content?.some((part) => part.type === "tool_use" && part.name === "trust5_probe")) {
                const error = new Error("The model responded without issuing the requested tool call.");
                error.status = 422;
                throw error;
            }
            return data;
        });
        return result;
    }

    if (selected.provider === "gemini") {
        const endpoint = "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(selected.model) + ":generateContent?key=" + encodeURIComponent(key);
        const headers = { "Content-Type": "application/json" };
        await run("vision", async () => {
            const data = await request(endpoint, headers, {
                contents: [{ role: "user", parts: [
                    { text: "Look at this image. Reply with the single word BLUE if it is blue, otherwise reply UNKNOWN." },
                    { inlineData: { mimeType: "image/png", data: BLUE_PIXEL } },
                ] }],
                generationConfig: { temperature: 0, maxOutputTokens: 12 },
            }, "Gemini vision probe");
            const reply = (data.candidates?.[0]?.content?.parts || []).map((part) => part.text || "").join("");
            if (/blue/i.test(reply)) return data;
            const error = new Error("Image request was accepted, but the model did not identify the blue test image. Vision is not confirmed.");
            error.status = 422;
            throw error;
        });
        await run("tools", async () => {
            const data = await request(endpoint, headers, {
                contents: [{ role: "user", parts: [{ text: "Call the trust5_probe function now." }] }],
                tools: [{ functionDeclarations: [{ name: "trust5_probe", description: "Capability test function", parameters: { type: "OBJECT", properties: { ok: { type: "BOOLEAN" } }, required: ["ok"] } }] }],
                toolConfig: { functionCallingConfig: { mode: "ANY", allowedFunctionNames: ["trust5_probe"] } },
                generationConfig: { temperature: 0, maxOutputTokens: 80 },
            }, "Gemini tool probe");
            if (!(data.candidates?.[0]?.content?.parts || []).some((part) => part.functionCall?.name === "trust5_probe")) {
                const error = new Error("The model responded without issuing the requested function call.");
                error.status = 422;
                throw error;
            }
            return data;
        });
        return result;
    }

    return result;
}
