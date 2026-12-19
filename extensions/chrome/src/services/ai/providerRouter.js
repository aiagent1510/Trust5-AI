import storageManager from "../storage/storageManager";
import { StorageCategoryEnum } from "../storage/enums";
import providerUtils from "./providerUtils.cjs";
import modelProfileUtils from "./modelProfiles.cjs";
import imagePayloadUtils from "./imagePayloads.cjs";
import modelIntelligence from "./modelIntelligence.cjs";

const { resolveActiveModelProfile, applyModelProfile, normalizeModelProfile, apiKeyNameForProvider, isOpenAICompatibleProvider, providerRequiresApiKey } = modelProfileUtils;
const {
    normalizeImageAttachments,
    imagesForOllama,
    imagesForOpenAI,
    imagesForAnthropic,
    imagesForGemini,
    hasImageAttachments,
} = imagePayloadUtils;

const { classifyFailoverError } = providerUtils;

const PREF = StorageCategoryEnum.Preferences;
const KEYS = StorageCategoryEnum.ApiKeys;

const DEFAULTS = {
    provider: "ollama",
    model: "gemma4:e4b",
    embeddingModel: "nomic-embed-text",
    ollamaBaseUrl: "http://localhost:11434",
    openaiBaseUrl: "https://api.openai.com/v1",
    openaiModel: "gpt-6.2-sol",
    anthropicModel: "claude-sonnet-5-5",
    geminiModel: "gemini-3.8-flash",
    temperature: 0.7,
    maxTokens: 4096,
    systemPrompt: "You are Trust5, a capable, clear and helpful AI assistant. Be accurate, practical and transparent about uncertainty.",
    liveVoiceEnabled: false,
    liveVoiceSessionUrl: "http://127.0.0.1:3215/api/session",
    memoryEnabled: false,
    autoModelRouting: false,
    modelIntelligenceResults: [],
};

const trimSlash = (value) => String(value || "").replace(/\/+$/, "");

function ollamaOrigin() {
    return typeof chrome !== "undefined" && chrome.runtime?.id
        ? `chrome-extension://${chrome.runtime.id}`
        : "chrome-extension://<Trust5-extension-id>";
}

function ollamaForbiddenError() {
    const origin = ollamaOrigin();
    return new Error(`Ollama is rejecting the Trust5 browser extension origin (HTTP 403). Allow this exact origin in OLLAMA_ORIGINS: ${origin}. Windows: in PowerShell, preserve your existing user entries with $old=[Environment]::GetEnvironmentVariable('OLLAMA_ORIGINS','User'); $new=(($old -split ',') + '${origin}' | Where-Object { $_ } | Select-Object -Unique) -join ','; [Environment]::SetEnvironmentVariable('OLLAMA_ORIGINS',$new,'User'). Fully quit and restart Ollama (and Trust5). Diagnostic: open ${trimSlash(DEFAULTS.ollamaBaseUrl)}/api/tags in a browser tab; if that works but Trust5 gets 403, the extension origin is not allowed. Keep Ollama bound to localhost.`);
}

function localConnectionError(label, url, cause) {
    let origin = "the configured local server";
    try { origin = new URL(url).origin; } catch (_) { /* retain generic endpoint */ }
    if (/LM Studio/i.test(label)) {
        return new Error(`Could not reach LM Studio at ${origin}. In LM Studio, open Developer → Local Server, start the server, load a model, and confirm its OpenAI-compatible endpoint is on port 1234. If the server is running, check that Chrome extension requests are allowed by its local-server security/CORS settings. Browser diagnostic: open ${origin}/v1/models; this checks the server endpoint, but a successful browser-tab request alone does not prove extension-origin access. Original error: ${cause?.message || "connection failed"}`);
    }
    if (/Ollama/i.test(label)) return new Error(`Could not reach Ollama at ${origin}. Confirm Ollama is running and listening on this address; for HTTP 403, allow the exact Trust5 extension origin in OLLAMA_ORIGINS and restart Ollama. Original error: ${cause?.message || "connection failed"}`);
    return new Error(`Could not connect to ${label} at ${origin}: ${cause?.message || "connection failed"}`);
}

const OPENAI_COMPATIBLE_PROVIDERS = new Set(getProvidersByFamily("openai-compatible"));
const KEY_REQUIRED_COMPATIBLE_PROVIDERS = new Set(getKeyRequiredProviders().filter((provider) => OPENAI_COMPATIBLE_PROVIDERS.has(provider)));
function compatibleKeyName(provider) { return provider === "openai" ? "openai" : provider === "zai" ? "zai" : provider === "openai-compatible" || provider === "lmstudio" ? "openai_compatible" : provider; }
function compatibleLabel(provider) { return ({ openai: "OpenAI", zai: "Z.ai", openrouter: "OpenRouter", groq: "Groq", deepseek: "DeepSeek", mistral: "Mistral", xai: "xAI", together: "Together AI", fireworks: "Fireworks AI", cerebras: "Cerebras", perplexity: "Perplexity", arena: "Arena API", opencode: "OpenCode Zen", ovhcloud: "OVHcloud AI Endpoints", huggingface: "Hugging Face Inference", lmstudio: "LM Studio" })[provider] || "OpenAI-compatible provider"; }

async function preference(key) {
    const value = await storageManager.getValue(PREF, key);
    return value === undefined || value === null || value === "" ? DEFAULTS[key] : value;
}

async function apiKey(provider, profileId = "") {
    const [storedActiveId, profiles] = await Promise.all([
        preference("activeModelProfileId").catch(() => ""),
        storageManager.getValue(KEYS, "modelProfiles").catch(() => []),
    ]);
    const activeId = profileId || storedActiveId;
    const active = Array.isArray(profiles) ? profiles.find((profile) => profile?.id === activeId && profile.provider === provider) : null;
    if (active?.apiKey) return active.apiKey;
    return storageManager.getValue(KEYS, provider);
}

async function requestJson(url, options, label) {
    let response;
    try {
        response = await fetch(url, options);
    } catch (error) {
        if (error?.name === "AbortError") throw error;
        if (label === "Ollama") {
            throw new Error("Cannot reach Ollama. Check that Ollama is running at the configured address and that its CORS settings allow the Trust5 extension.");
        }
        throw new Error("Could not connect to " + label + ": " + error.message);
    }
    const raw = await response.text();
    let data = {};
    try { data = raw ? JSON.parse(raw) : {}; } catch (_) { data = { raw }; }
    if (!response.ok) {
        if (label === "Ollama" && response.status === 403) throw ollamaForbiddenError();
        if (response.status === 401 && /OpenRouter/i.test(label)) throw new Error("OpenRouter rejected the request (HTTP 401): no valid API key was sent. Add your OpenRouter key in the OpenRouter provider card, then click Save & test. A model ID alone is not an API credential.");
        const detail = data?.error?.message || data?.error || data?.message || data?.raw || response.statusText;
        const readableDetail = typeof detail === "string" ? detail : JSON.stringify(detail);
        throw new Error(label + " returned " + response.status + ": " + String(readableDetail || response.statusText).slice(0, 1200));
    }
    return data;
}

function normalizeMessages(messages, systemPrompt) {
    const safe = Array.isArray(messages) ? messages : [];
    return [
        { role: "system", content: systemPrompt },
        ...safe.filter((m) => ["user", "assistant", "system"].includes(m.role))
            .map((m) => {
                const normalized = { role: m.role, content: String(m.content ?? "") };
                const images = normalizeImageAttachments(m.images);
                if (images.length) normalized.images = images;
                return normalized;
            }),
    ];
}

function ollamaMessages(history) {
    return history.map((message) => ({ role: message.role, content: message.content, ...(message.images?.length ? { images: message.images.map((image) => image.data) } : {}) }));
}
function openAiMessages(history) {
    return history.map((message) => ({
        role: message.role,
        ...(message.tool_call_id ? { tool_call_id: message.tool_call_id } : {}),
        ...(message.tool_calls ? { tool_calls: message.tool_calls } : {}),
        content: message.images?.length ? [
            { type: "text", text: message.content },
            ...message.images.map((image) => ({ type: "image_url", image_url: { url: `data:${image.mimeType};base64,${image.data}` } })),
        ] : message.content,
    }));
}
function anthropicMessages(history) {
    return history.filter((message) => message.role !== "system").map((message) => ({
        role: message.role,
        content: message.images?.length ? [
            { type: "text", text: message.content },
            ...message.images.map((image) => ({ type: "image", source: { type: "base64", media_type: image.mimeType, data: image.data } })),
        ] : message.content,
    }));
}
function geminiContents(history) {
    return history.filter((message) => message.role !== "system").map((message) => ({
        role: message.role === "assistant" ? "model" : "user",
        parts: [{ text: message.content }, ...(message.images || []).map((image) => ({ inlineData: { mimeType: image.mimeType, data: image.data } }))],
    }));
}

export async function getProviderSettings() {
    const [
        provider, model, profiles, activeId, autoFailover, fallbackProviders, autoModelRouting, modelIntelligenceResults,
        allowCloudFallback, embeddingModel, ollamaBaseUrl, openaiBaseUrl,
        openaiModel, anthropicModel, geminiModel, temperature, maxTokens,
        systemPrompt, voiceOutput, voiceName, voiceRate, voiceVolume, handsFree,
        liveVoiceEnabled, liveVoiceSessionUrl, memoryEnabled,
    ] = await Promise.all([
        preference("provider"), preference("model"), preference("modelProfiles"),
        preference("activeModelProfileId"), preference("autoFailover"),
        preference("fallbackProviders"), preference("autoModelRouting"), preference("modelIntelligenceResults"), preference("allowCloudFallback"),
        preference("embeddingModel"), preference("ollamaBaseUrl"),
        preference("openaiBaseUrl"), preference("openaiModel"),
        preference("anthropicModel"), preference("geminiModel"),
        preference("temperature"), preference("maxTokens"),
        preference("systemPrompt"), preference("voiceOutput"),
        preference("voiceName"), preference("voiceRate"), preference("voiceVolume"),
        preference("handsFree"), preference("liveVoiceEnabled"),
        preference("liveVoiceSessionUrl"), preference("memoryEnabled"),
    ]);
    const settings = {
        provider,
        model,
        autoFailover,
        autoModelRouting: autoModelRouting === true,
        modelIntelligenceResults: Array.isArray(modelIntelligenceResults) ? modelIntelligenceResults : [],
        fallbackProviders,
        allowCloudFallback,
        embeddingModel,
        ollamaBaseUrl,
        openaiBaseUrl,
        openaiModel,
        anthropicModel,
        geminiModel,
        temperature: Number(temperature),
        maxTokens: Number(maxTokens),
        systemPrompt,
        voiceOutput,
        voiceName,
        voiceRate: Number(voiceRate),
        voiceVolume: Number(voiceVolume),
        handsFree,
        liveVoiceEnabled,
        liveVoiceSessionUrl,
        memoryEnabled,
        activeModelProfileId: activeId,
        modelProfiles: Array.isArray(profiles) ? profiles : [],
    };
    // The selected profile is authoritative for every assistant chat request.
    // Legacy provider/model preferences remain available only when no valid profile is selected.
    return applyModelProfile(settings, resolveActiveModelProfile(profiles, activeId));
}

export async function listOllamaModels(baseUrl) {
    const url = trimSlash(baseUrl || DEFAULTS.ollamaBaseUrl) + "/api/tags";
    const data = await requestJson(url, { method: "GET" }, "Ollama");
    return (data.models || []).map((item) => ({
        name: item.name,
        size: item.size,
        modifiedAt: item.modified_at,
        family: item.details?.family,
        parameterSize: item.details?.parameter_size,
        quantization: item.details?.quantization_level,
    }));
}

/**
 * Discover models from the selected provider's own account or endpoint.
 * This avoids guessing model IDs and makes the dropdown reflect the models
 * actually exposed to the user's credential.
 */
export async function listProviderModels(profile, apiKeyOverride = "") {
    const selected = normalizeModelProfile(profile);
    if (selected.provider === "ollama") {
        return listOllamaModels(selected.baseUrl);
    }

    const keyName = selected.keyName || apiKeyNameForProvider(selected.provider);
    const key = String(apiKeyOverride || (keyName ? await apiKey(keyName) : "") || "").trim();
    const authRequired = selected.requiresKey;
    if (authRequired && !key) {
        throw new Error("Add or enter the " + selected.provider + " API key, then discover available models.");
    }

    let data;
    if (selected.provider === "openai" || isOpenAICompatibleProvider(selected.provider)) {
        const headers = { "Content-Type": "application/json" };
        if (key) headers.Authorization = "Bearer " + key;
        data = await requestJson(trimSlash(selected.baseUrl) + "/models", {
            method: "GET",
            headers,
        }, selected.provider === "openai" ? "OpenAI model list" : "OpenAI-compatible model list");
        const entries = Array.isArray(data.data) ? data.data : Array.isArray(data.models) ? data.models : [];
        return entries.map((item) => {
            const id = typeof item === "string" ? item : item.id || item.name;
            return id ? { name: String(id), displayName: item.display_name || item.displayName || String(id), ownedBy: item.owned_by || "" } : null;
        }).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
    }

    if (selected.provider === "anthropic") {
        data = await requestJson("https://api.anthropic.com/v1/models?limit=1000&lifecycle%5B%5D=active", {
            method: "GET",
            headers: {
                "x-api-key": key,
                "anthropic-version": "2026-10-21",
                "anthropic-dangerous-direct-browser-access": "true",
            },
        }, "Anthropic model list");
        return (Array.isArray(data.data) ? data.data : []).map((item) => ({
            name: item.id,
            displayName: item.display_name || item.id,
            createdAt: item.created_at || "",
        })).filter((item) => item.name).sort((a, b) => a.name.localeCompare(b.name));
    }

    if (selected.provider === "gemini") {
        data = await requestJson("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000", {
            method: "GET",
            headers: { "x-goog-api-key": key },
        }, "Gemini model list");
        return (Array.isArray(data.models) ? data.models : [])
            .filter((item) => Array.isArray(item.supportedGenerationMethods) && item.supportedGenerationMethods.includes("generateContent"))
            .map((item) => {
                const name = String(item.name || "").replace(/^models\//, "");
                return name ? { name, displayName: item.displayName || name, description: item.description || "" } : null;
            })
            .filter(Boolean)
            .sort((a, b) => a.name.localeCompare(b.name));
    }

    throw new Error("Model discovery is not supported for " + selected.provider + ".");
}

/**
 * Make a small live inference request using the profile being edited.
 * This does not change the active profile or save credentials into profile data.
 */
export async function testModelProfile(profile, apiKeyOverride = "") {
    const selected = normalizeModelProfile(profile);
    const keyName = selected.keyName || apiKeyNameForProvider(selected.provider);
    const key = String(apiKeyOverride || (keyName ? await apiKey(keyName) : "") || "").trim();
    const prompt = "Reply with exactly: TRUST5_OK";
    let reply = "";

    if (selected.provider === "ollama") {
        const data = await requestJson(trimSlash(selected.baseUrl) + "/api/chat", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                model: selected.model,
                messages: [{ role: "user", content: prompt }],
                stream: false,
                options: { temperature: 0, num_predict: 24 },
            }),
        }, "Ollama");
        reply = data.message?.content || data.response || "";
    } else if (selected.provider === "openai" || isOpenAICompatibleProvider(selected.provider)) {
        if (selected.requiresKey && !key) throw new Error("Add the " + selected.providerLabel + " API key in Trust5 settings before testing this profile.");
        const data = await requestJson(trimSlash(selected.baseUrl) + "/chat/completions", {
            method: "POST",
            headers: { "Content-Type": "application/json", ...(key ? { Authorization: "Bearer " + key } : {}) },
            body: JSON.stringify({
                model: selected.model,
                messages: [{ role: "user", content: prompt }],
                temperature: 0,
                max_tokens: 24,
                stream: false,
            }),
        }, selected.provider === "openai" ? "OpenAI" : "OpenAI-compatible endpoint");
        reply = data.choices?.[0]?.message?.content || "";
    } else if (selected.provider === "anthropic") {
        if (!key) throw new Error("Add your Anthropic API key in Trust5 settings before testing this profile.");
        const data = await requestJson("https://api.anthropic.com/v1/messages", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "x-api-key": key,
                "anthropic-version": "2023-06-01",
                "anthropic-dangerous-direct-browser-access": "true",
            },
            body: JSON.stringify({
                model: selected.model,
                max_tokens: 24,
                temperature: 0,
                messages: [{ role: "user", content: prompt }],
            }),
        }, "Anthropic");
        reply = (data.content || []).filter((part) => part.type === "text").map((part) => part.text).join("");
    } else if (selected.provider === "gemini") {
        if (!key) throw new Error("Add your Gemini API key in Trust5 settings before testing this profile.");
        const endpoint = "https://generativelanguage.googleapis.com/v1beta/models/" +
            encodeURIComponent(selected.model) + ":generateContent?key=" + encodeURIComponent(key);
        const data = await requestJson(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                contents: [{ role: "user", parts: [{ text: prompt }] }],
                generationConfig: { temperature: 0, maxOutputTokens: 24 },
            }),
        }, "Gemini");
        reply = (data.candidates?.[0]?.content?.parts || []).map((part) => part.text || "").join("");
    }

    if (!String(reply || "").trim()) {
        throw new Error("The endpoint accepted the request but " + selected.model + " returned no text. Check the model name and provider response format.");
    }
    return { ok: true, provider: selected.provider, model: selected.model, response: String(reply).trim() };
}


/**
 * Run the same practical capability checks against a profile before it is
 * selected for real work. Results are empirical: providers may reject a
 * feature even when their model catalogue claims to support it.
 *
 * onProgress receives { stage, status, detail }. Pass an AbortSignal to stop
 * between checks or cancel an in-flight fetch.
 */
export async function testModelProfileCapabilities(profile, apiKeyOverride = "", options = {}) {
    const selected = normalizeModelProfile(profile);
    const { signal, onProgress = () => {} } = options;
    const keyName = selected.keyName || apiKeyNameForProvider(selected.provider);
    const key = String(apiKeyOverride || (keyName ? await apiKey(keyName) : "") || "").trim();
    const provider = selected.provider;
    const model = selected.model;
    const base = trimSlash(selected.baseUrl);
    const aborted = () => {
        if (signal?.aborted) throw new DOMException("Model test cancelled.", "AbortError");
    };
    const report = (stage, status, detail = "") => onProgress({ stage, status, detail });
    const request = async (url, body, label, headers = {}) => requestJson(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
        signal,
    }, label);

    if (selected.requiresKey && !key) {
        throw new Error("Add the " + provider + " API key before running the capability test.");
    }
    const auth = provider === "openai" || isOpenAICompatibleProvider(provider)
        ? (key ? { Authorization: "Bearer " + key } : {})
        : provider === "anthropic" ? {
            "x-api-key": key,
            "anthropic-version": "2023-06-01",
            "anthropic-dangerous-direct-browser-access": "true",
        } : provider === "gemini" ? { "x-goog-api-key": key } : {};

    const results = { text: "not-run", tools: "not-run", vision: "not-run" };
    const errors = {};
    const prompt = "Reply with exactly TRUST5_OK and nothing else.";
    report("text", "running", "Checking a normal text response");
    try {
        aborted();
        let reply = "";
        if (provider === "ollama") {
            const d = await request(base + "/api/chat", {
                model, messages: [{ role: "user", content: prompt }], stream: false,
                options: { temperature: 0, num_predict: 32 },
            }, "Ollama");
            reply = d.message?.content || d.response || "";
        } else if (provider === "openai" || isOpenAICompatibleProvider(provider)) {
            const d = await request(base + "/chat/completions", {
                model, messages: [{ role: "user", content: prompt }], temperature: 0, max_tokens: 32,
            }, provider, auth);
            reply = d.choices?.[0]?.message?.content || "";
        } else if (provider === "anthropic") {
            const d = await request("https://api.anthropic.com/v1/messages", {
                model, max_tokens: 32, temperature: 0, messages: [{ role: "user", content: prompt }],
            }, "Anthropic", auth);
            reply = (d.content || []).filter(x => x.type === "text").map(x => x.text).join("");
        } else if (provider === "gemini") {
            const d = await request("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
                contents: [{ role: "user", parts: [{ text: prompt }] }],
                generationConfig: { temperature: 0, maxOutputTokens: 32 },
            }, "Gemini", auth);
            reply = (d.candidates?.[0]?.content?.parts || []).map(x => x.text || "").join("");
        }
        if (!reply.trim()) throw new Error("The model returned no text.");
        results.text = "pass";
        report("text", "pass", reply.trim().slice(0, 100));
    } catch (error) {
        if (error.name === "AbortError") throw error;
        results.text = "fail"; errors.text = error.message;
        report("text", "fail", error.message);
    }

    report("tools", "running", "Checking whether the model can request a tool");
    try {
        aborted();
        const toolPrompt = "Use the trust5_echo tool exactly once with the value TRUST5_TOOL_OK. Do not answer normally.";
        let called = false;
        if (provider === "ollama") {
            const d = await request(base + "/api/chat", {
                model, stream: false, messages: [{ role: "user", content: toolPrompt }],
                tools: [{ type: "function", function: { name: "trust5_echo", description: "Return the supplied value.", parameters: { type: "object", properties: { value: { type: "string" } }, required: ["value"] } } }],
                options: { temperature: 0, num_predict: 128 },
            }, "Ollama");
            called = Boolean(d.message?.tool_calls?.some(x => x.function?.name === "trust5_echo"));
        } else if (provider === "openai" || provider === "openai-compatible") {
            const d = await request(base + "/chat/completions", {
                model, messages: [{ role: "user", content: toolPrompt }], temperature: 0, max_tokens: 128,
                tools: [{ type: "function", function: { name: "trust5_echo", description: "Return the supplied value.", parameters: { type: "object", properties: { value: { type: "string" } }, required: ["value"] } } }],
                tool_choice: { type: "function", function: { name: "trust5_echo" } },
            }, provider, auth);
            called = Boolean(d.choices?.[0]?.message?.tool_calls?.some(x => x.function?.name === "trust5_echo"));
        } else if (provider === "anthropic") {
            const d = await request("https://api.anthropic.com/v1/messages", {
                model, max_tokens: 128, messages: [{ role: "user", content: toolPrompt }],
                tools: [{ name: "trust5_echo", description: "Return the supplied value.", input_schema: { type: "object", properties: { value: { type: "string" } }, required: ["value"] } }],
                tool_choice: { type: "tool", name: "trust5_echo" },
            }, "Anthropic", auth);
            called = Boolean(d.content?.some(x => x.type === "tool_use" && x.name === "trust5_echo"));
        } else if (provider === "gemini") {
            const d = await request("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
                contents: [{ role: "user", parts: [{ text: toolPrompt }] }],
                tools: [{ functionDeclarations: [{ name: "trust5_echo", description: "Return the supplied value.", parameters: { type: "OBJECT", properties: { value: { type: "STRING" } }, required: ["value"] } }] }],
                toolConfig: { functionCallingConfig: { mode: "ANY", allowedFunctionNames: ["trust5_echo"] } },
            }, "Gemini", auth);
            called = Boolean(d.candidates?.[0]?.content?.parts?.some(x => x.functionCall?.name === "trust5_echo"));
        }
        if (!called) throw new Error("The model returned a response but did not request the test tool.");
        results.tools = "pass";
        report("tools", "pass", "Model requested trust5_echo.");
    } catch (error) {
        if (error.name === "AbortError") throw error;
        results.tools = "fail"; errors.tools = error.message;
        report("tools", "fail", error.message);
    }

    report("vision", "running", "Checking image understanding with a small test image");
    try {
        aborted();
        // A tiny, known red PNG. It is synthetic and contains no user data.
        const redPng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
        let reply = "";
        if (provider === "ollama") {
            const d = await request(base + "/api/chat", {
                model, stream: false,
                messages: [{ role: "user", content: "What is the dominant colour in this image? Answer with one colour.", images: [redPng] }],
                options: { temperature: 0, num_predict: 24 },
            }, "Ollama");
            reply = d.message?.content || "";
        } else if (provider === "openai" || provider === "openai-compatible") {
            const d = await request(base + "/chat/completions", {
                model, max_tokens: 32, temperature: 0,
                messages: [{ role: "user", content: [
                    { type: "text", text: "What is the dominant colour in this image? Answer with one colour." },
                    { type: "image_url", image_url: { url: "data:image/png;base64," + redPng } },
                ] }],
            }, provider, auth);
            reply = d.choices?.[0]?.message?.content || "";
        } else if (provider === "anthropic") {
            const d = await request("https://api.anthropic.com/v1/messages", {
                model, max_tokens: 32, temperature: 0,
                messages: [{ role: "user", content: [
                    { type: "text", text: "What is the dominant colour in this image? Answer with one colour." },
                    { type: "image", source: { type: "base64", media_type: "image/png", data: redPng } },
                ] }],
            }, "Anthropic", auth);
            reply = (d.content || []).filter(x => x.type === "text").map(x => x.text).join("");
        } else if (provider === "gemini") {
            const d = await request("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
                contents: [{ role: "user", parts: [
                    { text: "What is the dominant colour in this image? Answer with one colour." },
                    { inlineData: { mimeType: "image/png", data: redPng } },
                ] }],
                generationConfig: { temperature: 0, maxOutputTokens: 24 },
            }, "Gemini", auth);
            reply = (d.candidates?.[0]?.content?.parts || []).map(x => x.text || "").join("");
        }
        if (!reply.trim()) throw new Error("The model returned no image description.");
        results.vision = /red/i.test(reply) ? "pass" : "warn";
        if (results.vision === "pass") report("vision", "pass", reply.trim().slice(0, 100));
        else { errors.vision = "Image was accepted, but the answer did not identify red: " + reply.trim(); report("vision", "warn", errors.vision); }
    } catch (error) {
        if (error.name === "AbortError") throw error;
        results.vision = "fail"; errors.vision = error.message;
        report("vision", "fail", error.message);
    }

    return {
        provider, model, results, errors,
        overall: results.text === "pass" && results.tools === "pass" && results.vision === "pass" ? "pass"
            : results.text === "pass" ? "partial" : "fail",
    };
}


/**
 * Provider-neutral function calling for agent runtimes.
 * Tools use the OpenAI function-tool shape: {type:"function", function:{name,description,parameters}}.
 * The raw response is retained so provider-specific continuation metadata is not lost.
 */
export async function toolCompletion(messages, tools, overrides = {}) {
    if (!Array.isArray(tools) || tools.length === 0) throw new Error("At least one browser tool must be supplied.");
    const settings = await getProviderSettings();
    const provider = overrides.provider || settings.provider;
    const model = overrides.model || settings.model;
    const temperature = Number.isFinite(settings.temperature) ? settings.temperature : 0.2;
    const maxTokens = Number.isFinite(settings.maxTokens) ? settings.maxTokens : 2048;
    const keyName = provider === settings.provider ? (settings.apiKeyName || apiKeyNameForProvider(provider)) : apiKeyNameForProvider(provider);
    const keyRequired = provider === settings.provider && typeof settings.apiKeyRequired === "boolean" ? settings.apiKeyRequired : providerRequiresApiKey(provider);
    const key = provider === "ollama" ? "" : String(keyName ? await apiKey(keyName) : "" || "").trim();
    if (keyRequired && !key) throw new Error("Add the " + (settings.activeModelProfileLabel || provider) + " API key in Trust5 settings.");

    const history = (Array.isArray(messages) ? messages : []).map((message) => ({
        role: message.role, content: message.content,
        ...(message.images ? { images: normalizeImageAttachments(message.images) } : {}),
        ...(message.tool_calls ? { tool_calls: message.tool_calls } : {}),
        ...(message.tool_call_id ? { tool_call_id: message.tool_call_id } : {}),
        ...(message.name ? { name: message.name } : {}),
    }));
    const normalizedTools = tools.map((tool) => tool.type === "function" ? tool : ({
        type: "function", function: { name: tool.name, description: tool.description || "", parameters: tool.parameters || { type: "object", properties: {} } },
    }));
    let raw, text = "", calls = [];

    if (provider === "ollama") {
        const data = await requestJson(trimSlash(settings.ollamaBaseUrl) + "/api/chat", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                model,
                messages: history.map((m) => ({
                    role: m.role, content: m.content,
                    ...(m.images?.length ? { images: imagesForOllama(m).images } : {}),
                    ...(m.tool_calls ? { tool_calls: m.tool_calls.map(({ id, type, function: fn }) => ({ id, type, function: fn })) } : {}),
                    ...(m.tool_call_id ? { tool_call_id: m.tool_call_id } : {}),
                    ...(m.name ? { name: m.name } : {}),
                })),
                tools: normalizedTools, stream: false, options: { temperature, num_predict: maxTokens },
            }),
        }, "Ollama");
        raw = data; text = data.message?.content || data.response || "";
        calls = (data.message?.tool_calls || []).map((call, index) => ({
            id: call.id || "ollama_call_" + index, name: call.function?.name, arguments: call.function?.arguments || {},
        }));
    } else if (provider === "openai" || provider === "openai-compatible") {
        const data = await requestJson(trimSlash(settings.openaiBaseUrl) + "/chat/completions", {
            method: "POST", headers: { "Content-Type": "application/json", ...(key ? { Authorization: "Bearer " + key } : {}) },
            body: JSON.stringify({ model, messages: history.map((message) => ({
                ...message,
                ...imagesForOpenAI(message),
                ...(message.tool_calls ? { tool_calls: message.tool_calls.map(({ id, type, function: fn }) => ({ id, type, function: fn })) } : {}),
            })), tools: normalizedTools, temperature, max_tokens: maxTokens }),
        }, provider);
        raw = data;
        const message = data.choices?.[0]?.message || {};
        text = message.content || "";
        calls = (message.tool_calls || []).map((call) => {
            let args = {};
            try { args = typeof call.function?.arguments === "string" ? JSON.parse(call.function.arguments) : (call.function?.arguments || {}); } catch (_) {}
            return { id: call.id, name: call.function?.name, arguments: args };
        });
    } else if (provider === "anthropic") {
        const system = history.find((m) => m.role === "system")?.content || settings.systemPrompt;
        const data = await requestJson("https://api.anthropic.com/v1/messages", {
            method: "POST", headers: {
                "Content-Type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01",
                "anthropic-dangerous-direct-browser-access": "true",
            },
            body: JSON.stringify({
                model, max_tokens: maxTokens, temperature, system,
                messages: history.filter((m) => m.role !== "system").map(imagesForAnthropic),
                tools: normalizedTools.map((tool) => ({
                    name: tool.function.name, description: tool.function.description, input_schema: tool.function.parameters,
                })),
            }),
        }, "Anthropic");
        raw = data;
        text = (data.content || []).filter((part) => part.type === "text").map((part) => part.text).join("\n");
        calls = (data.content || []).filter((part) => part.type === "tool_use").map((part) => ({
            id: part.id, name: part.name, arguments: part.input || {},
        }));
    } else if (provider === "gemini") {
        const data = await requestJson("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
            method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": key },
            body: JSON.stringify({
                systemInstruction: { parts: [{ text: history.find((m) => m.role === "system")?.content || settings.systemPrompt }] },
                contents: history.filter((m) => m.role !== "system").map((m) => ({
                    role: m.role === "assistant" ? "model" : "user",
                    parts: [
                        ...(typeof m.content === "string" && m.content ? [{ text: m.content }] : []),
                        ...(m.images || []).map((img) => ({ inlineData: { mimeType: img.mimeType, data: img.data } })),
                        ...(m.tool_calls || []).map((call) => call.providerPart || ({ functionCall: { name: call.function?.name, args: call.function?.arguments || {} } })),
                        ...(m.tool_call_id ? [{ functionResponse: { name: m.name || "tool", response: { result: m.content } } }] : []),
                    ],
                })),
                tools: [{ functionDeclarations: normalizedTools.map((tool) => ({
                    name: tool.function.name, description: tool.function.description, parameters: tool.function.parameters,
                })) }],
                generationConfig: { temperature, maxOutputTokens: maxTokens },
            }),
        }, "Gemini");
        raw = data;
        const parts = data.candidates?.[0]?.content?.parts || [];
        text = parts.map((part) => part.text || "").join("\n");
        calls = parts.filter((part) => part.functionCall).map((part, index) => ({
            id: part.functionCall.id || "gemini_call_" + index,
            name: part.functionCall.name, arguments: part.functionCall.args || {}, providerPart: part,
        }));
    } else {
        throw new Error("Tool calling is not configured for provider: " + provider);
    }
    return { provider, model, text, toolCalls: calls, raw };
}

export async function chatCompletion(messages, overrides = {}) {
    const settings = await getProviderSettings();
    const provider = overrides.provider || settings.provider;
    const systemPrompt = overrides.systemPrompt || settings.systemPrompt;
    const history = normalizeMessages(messages, systemPrompt);
    const temperature = Number.isFinite(settings.temperature) ? settings.temperature : 0.7;
    const maxTokens = Number.isFinite(settings.maxTokens) ? settings.maxTokens : 4096;

    if (provider === "ollama") {
        const model = overrides.model || settings.model;
        if (!model) throw new Error("Choose an Ollama model in Trust5 settings.");
        const data = await requestJson(trimSlash(settings.ollamaBaseUrl) + "/api/chat", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                model,
                messages: history.map(imagesForOllama),
                stream: false,
                options: { temperature, num_predict: maxTokens },
            }),
        }, "Ollama");
        return data.message?.content || data.response || "";
    }

    if (provider === "openai" || isOpenAICompatibleProvider(provider)) {
        const keyName = provider === settings.provider ? (settings.apiKeyName || apiKeyNameForProvider(provider)) : apiKeyNameForProvider(provider);
        const key = keyName ? await apiKey(keyName) : "";
        const requiresKey = provider === settings.provider && typeof settings.apiKeyRequired === "boolean" ? settings.apiKeyRequired : providerRequiresApiKey(provider);
        if (requiresKey && !key) throw new Error("Add the " + (settings.activeModelProfileLabel || provider) + " API key in Trust5 settings.");
        const model = overrides.model || settings.openaiModel;
        const data = await requestJson(trimSlash(settings.openaiBaseUrl) + "/chat/completions", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                ...(key ? { Authorization: "Bearer " + key } : {}),
            },
            body: JSON.stringify({ model, messages: history.map(imagesForOpenAI), temperature, max_tokens: maxTokens }),
        }, "OpenAI-compatible provider");
        return data.choices?.[0]?.message?.content || "";
    }

    if (provider === "anthropic") {
        const key = await apiKey("anthropic");
        if (!key) throw new Error("Add your Anthropic API key in Trust5 settings.");
        const model = overrides.model || settings.anthropicModel;
        const system = history.find((m) => m.role === "system")?.content || systemPrompt;
        const data = await requestJson("https://api.anthropic.com/v1/messages", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "x-api-key": key,
                "anthropic-version": "2023-06-01",
                "anthropic-dangerous-direct-browser-access": "true",
            },
            body: JSON.stringify({
                model,
                max_tokens: maxTokens,
                temperature,
                system,
                messages: history.filter((m) => m.role !== "system").map(imagesForAnthropic),
            }),
        }, "Anthropic");
        return (data.content || []).filter((part) => part.type === "text").map((part) => part.text).join("\n");
    }

    if (provider === "gemini") {
        const key = await apiKey("gemini");
        if (!key) throw new Error("Add your Gemini API key in Trust5 settings.");
        const model = overrides.model || settings.geminiModel;
        const contents = history.filter((m) => m.role !== "system").map(imagesForGemini);
        const system = history.find((m) => m.role === "system")?.content || systemPrompt;
        const url = "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent";
        const data = await requestJson(url, {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-goog-api-key": key },
            body: JSON.stringify({
                systemInstruction: { parts: [{ text: system }] },
                contents,
                generationConfig: { temperature, maxOutputTokens: maxTokens },
            }),
        }, "Gemini");
        return (data.candidates?.[0]?.content?.parts || []).map((part) => part.text || "").join("");
    }

    throw new Error("Unsupported Trust5 provider: " + provider);
}

export const PROVIDER_DEFAULTS = DEFAULTS;

/**
 * Pull a model through the local Ollama server and report streamed progress.
 * The model name is passed to Ollama; Trust5 does not download arbitrary files.
 */
export async function pullOllamaModel(baseUrl, modelName, onProgress = () => {}) {
    if (!String(modelName || "").trim()) throw new Error("Enter an Ollama model name to download.");
    const url = trimSlash(baseUrl || DEFAULTS.ollamaBaseUrl) + "/api/pull";
    let response;
    try {
        response = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: modelName.trim(), stream: true }),
        });
    } catch (error) {
        throw new Error("Cannot reach Ollama to download the model: " + error.message);
    }
    if (!response.ok) {
        if (response.status === 403) throw ollamaForbiddenError();
        const detail = await response.text();
        throw new Error("Ollama model download failed (" + response.status + "): " + (detail || response.statusText || "No response detail."));
    }
    if (!response.body) throw new Error("This browser does not support streamed Ollama downloads.");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
        const { value, done } = await reader.read();
        buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";
        for (const line of lines) {
            if (!line.trim()) continue;
            let event;
            try { event = JSON.parse(line); } catch (_) { continue; }
            if (event.error) throw new Error(event.error);
            onProgress({
                status: event.status || "Downloading",
                total: event.total || 0,
                completed: event.completed || 0,
                percent: event.total ? Math.round((event.completed || 0) / event.total * 100) : null,
            });
        }
        if (done) break;
    }
    if (buffer.trim()) {
        try { const event = JSON.parse(buffer); if (event.error) throw new Error(event.error); onProgress({ status: event.status || "Complete", total: event.total || 0, completed: event.completed || 0, percent: 100 }); } catch (error) { if (error.message) throw error; }
    }
    return true;
}


async function consumeProviderStream(response, provider, onChunk, label, protocol = "chat-completions") {
    if (provider === "ollama" && response.status === 403) throw ollamaForbiddenError();
    if (!response.ok) {
        const raw = await response.text();
        let detail = raw;
        try {
            const data = JSON.parse(raw);
            detail = data?.error?.message || data?.error || data?.message || raw;
        } catch (_) { /* retain response text */ }
        throw new Error(label + " returned " + response.status + ": " + detail);
    }
    if (!response.body) throw new Error(label + " does not support streamed responses in this browser.");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let complete = "";
    const toolCallParts = new Map();
    const responsesToolCalls = new Map();
    let responsesCompleted = false;

    const emit = (chunk) => {
        if (!chunk) return;
        complete += chunk;
        onChunk(chunk);
    };

    const parseLine = (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        if (provider === "ollama") {
            let event;
            try { event = JSON.parse(trimmed); } catch (_) { throw new Error("Malformed Ollama streaming response."); }
            if (event.error) throw new Error(event.error);
            emit(event.message?.content || event.response || "");
            return;
        }
        if (!trimmed.startsWith("data:")) return;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === "[DONE]") return;
        let event;
        try { event = JSON.parse(payload); } catch (_) { throw new Error("Malformed " + label + " streaming response."); }
        if (protocol === "responses") {
            const parsed = parseResponsesEvent(event);
            emit(parsed.text);
            if (parsed.completed) responsesCompleted = true;
            if (parsed.toolCall) collectResponsesToolCall(responsesToolCalls, parsed.toolCall);
        } else if (provider === "anthropic") {
            if (event.type === "content_block_delta" && event.delta?.type === "text_delta") emit(event.delta.text || "");
            if (event.type === "error") throw new Error(event.error?.message || "Anthropic stream error.");
        } else if (provider === "gemini") {
            const text = (event.candidates?.[0]?.content?.parts || []).map((part) => part.text || "").join("");
            emit(text);
        } else {
            const delta = event.choices?.[0]?.delta || {};
            if (typeof delta.content === "string") emit(delta.content);
            for (const part of delta.tool_calls || []) {
                const index = Number(part.index) || 0;
                const existing = toolCallParts.get(index) || { id: "", type: "function", function: { name: "", arguments: "" } };
                if (part.id) existing.id = part.id;
                if (part.type) existing.type = part.type;
                if (part.function?.name) existing.function.name += part.function.name;
                if (part.function?.arguments) existing.function.arguments += part.function.arguments;
                if (existing.function.arguments.length > 20_000) throw new Error("MCP tool arguments exceeded the 20 KB safety limit.");
                toolCallParts.set(index, existing);
            }
        }
    };

    while (true) {
        const { value, done } = await reader.read();
        buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";
        for (const line of lines) parseLine(line);
        if (done) break;
    }
    if (buffer.trim()) parseLine(buffer);
    if (protocol === "responses" && !responsesCompleted) {
        throw new Error("The Responses stream ended before response.completed; no MCP tool call was executed.");
    }
    const toolCalls = protocol === "responses"
        ? [...responsesToolCalls.values()]
        : [...toolCallParts.entries()].sort((a, b) => a[0] - b[0]).map(([, call]) => call);
    return toolCalls.length ? { content: complete, toolCalls } : complete;
}

const PROVIDER_COOLDOWN_MS = 60 * 1000;
const providerCooldowns = new Map();

async function isProviderConfigured(provider, settings) {
    if (provider === "ollama") return Boolean(String(settings.ollamaBaseUrl || "").trim() && String(settings.model || "").trim());
    if (provider === "openai" || provider === "anthropic" || provider === "gemini" || isOpenAICompatibleProvider(provider)) {
        const keyName = provider === settings.provider ? (settings.apiKeyName || apiKeyNameForProvider(provider)) : apiKeyNameForProvider(provider);
        const hasKey = keyName ? Boolean(await apiKey(keyName)) : false;
        const requiresKey = provider === settings.provider && typeof settings.apiKeyRequired === "boolean" ? settings.apiKeyRequired : providerRequiresApiKey(provider);
        if (requiresKey && !hasKey) return false;
        if (provider === "anthropic" || provider === "gemini" || provider === "openai") return hasKey;
        return Boolean(String(settings.openaiBaseUrl || "").trim() && String(settings.openaiModel || "").trim());
    }
    return false;
}

function applyProfileSettings(settings, profile) {
    if (!profile) return settings;
    settings.provider = profile.provider;
    settings.activeModelProfileId = profile.id;
    if (profile.provider === "ollama") { settings.model = profile.model || settings.model; settings.ollamaBaseUrl = profile.baseUrl || settings.ollamaBaseUrl; }
    else if (profile.provider === "zai") { settings.zaiModel = profile.model || settings.zaiModel; settings.zaiBaseUrl = profile.baseUrl || settings.zaiBaseUrl; }
    else if (profile.provider === "anthropic") settings.anthropicModel = profile.model || settings.anthropicModel;
    else if (profile.provider === "gemini") settings.geminiModel = profile.model || settings.geminiModel;
    else {
        settings.openaiModel = profile.model || settings.openaiModel;
        settings.openaiBaseUrl = profile.baseUrl || settings.openaiBaseUrl;
        settings.compatibleEndpoints = { ...settings.compatibleEndpoints, [profile.provider]: { ...(settings.compatibleEndpoints?.[profile.provider] || {}), baseUrl: profile.baseUrl || settings.compatibleEndpoints?.[profile.provider]?.baseUrl || settings.openaiBaseUrl, model: profile.model || settings.compatibleEndpoints?.[profile.provider]?.model || settings.openaiModel, protocol: profile.protocol || settings.compatibleEndpoints?.[profile.provider]?.protocol || "chat-completions" } };
    }
    return settings;
}



async function buildStreamRequest(provider, settings, history, temperature, maxTokens, modelOverride, tools = [], profile = null) {
    let url;
    const headers = { "Content-Type": "application/json" };
    let body;
    if (provider === "ollama") {
        url = trimSlash(settings.ollamaBaseUrl) + "/api/chat";
        body = { model: settings.model, messages: history.map(imagesForOllama), stream: true, options: { temperature, num_predict: maxTokens } };
    } else if (provider === "openai" || isOpenAICompatibleProvider(provider)) {
        const keyName = provider === settings.provider ? (settings.apiKeyName || apiKeyNameForProvider(provider)) : apiKeyNameForProvider(provider);
        const key = keyName ? await apiKey(keyName) : "";
        const requiresKey = provider === settings.provider && typeof settings.apiKeyRequired === "boolean" ? settings.apiKeyRequired : providerRequiresApiKey(provider);
        if (requiresKey && !key) throw new Error("No " + provider + " API key is configured.");
        url = trimSlash(settings.openaiBaseUrl) + "/chat/completions";
        if (key) headers.Authorization = "Bearer " + key;
        body = { model: settings.openaiModel, messages: history.map(imagesForOpenAI), temperature, max_tokens: maxTokens, stream: true };
    } else if (provider === "anthropic") {
        const key = await apiKey("anthropic", profile?.id || settings.activeModelProfileId);
        if (!key) throw new Error("No Anthropic API key is configured.");
        url = "https://api.anthropic.com/v1/messages";
        headers["x-api-key"] = key;
        headers["anthropic-version"] = "2023-06-01";
        headers["anthropic-dangerous-direct-browser-access"] = "true";
        body = {
            model: modelOverride || profile?.model || settings.anthropicModel, max_tokens: maxTokens, temperature,
            system: history.find((m) => m.role === "system")?.content || settings.systemPrompt,
            messages: history.filter((m) => m.role !== "system").map(imagesForAnthropic), stream: true,
        };
    } else if (provider === "gemini") {
        const key = await apiKey("gemini", profile?.id || settings.activeModelProfileId);
        if (!key) throw new Error("No Gemini API key is configured.");
        const model = modelOverride || profile?.model || settings.geminiModel;
        url = "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":streamGenerateContent?alt=sse";
        headers["x-goog-api-key"] = key;
        body = {
            systemInstruction: { parts: [{ text: history.find((m) => m.role === "system")?.content || settings.systemPrompt }] },
            contents: history.filter((m) => m.role !== "system").map(imagesForGemini),
            generationConfig: { temperature, maxOutputTokens: maxTokens },
        };
    } else {
        throw new Error("Unsupported Trust5 provider: " + provider);
    }
    return { url, headers, body };
}

async function loadModelMcpTools(provider) {
    const servers = await storageManager.getValue(StorageCategoryEnum.UserData, "mcpServers");
    const configured = (Array.isArray(servers) ? servers : []).filter((server) => server?.allowModelUse === true).slice(0, 10);
    if (!configured.length) return { definitions: [], lookup: new Map() };
    if (!OPENAI_COMPATIBLE_PROVIDERS.has(provider) || provider === "ollama") throw new Error("Model-requested MCP tools currently require an OpenAI-compatible cloud or local API provider. Disable MCP model access or select a compatible provider.");
    const tokens = await storageManager.getValue(StorageCategoryEnum.ApiKeys, "mcpServerTokens") || {};
    const definitions = [];
    const lookup = new Map();
    for (const server of configured) {
        const connected = await listMcpTools({ ...server, token: tokens[server.id] || "" });
        for (const tool of connected.tools) {
            if (definitions.length >= 30) break;
            const safeBase = (String(server.id).replace(/[^a-zA-Z0-9]/g, "").slice(-8) + "_" + tool.name).replace(/[^a-zA-Z0-9_-]/g, "_");
            let functionName = ("mcp_" + safeBase).slice(0, 64);
            let suffix = 2;
            while (lookup.has(functionName)) { functionName = ("mcp_" + safeBase).slice(0, 59) + "_" + suffix++; }
            definitions.push({ type: "function", function: { name: functionName, description: ("MCP server " + server.name + ": " + (tool.description || tool.name)).slice(0, 1000), parameters: tool.inputSchema || { type: "object", properties: {} } } });
            lookup.set(functionName, { server, tool });
        }
    }
    return { definitions, lookup };
}

/** Stream assistant output with optional automatic provider failover. */
export async function chatCompletionStream(messages, onChunk = () => {}, overrides = {}) {
    let settings = await getProviderSettings();
    const systemPrompt = overrides.systemPrompt || settings.systemPrompt;
    const history = normalizeMessages(messages, systemPrompt);
    const hasImages = hasImageAttachments(history);
    const originalProvider = overrides.provider || settings.provider;
    // Auto-routing is opt-in, text-only, and uses only previously tested profiles.
    // Screenshots are deliberately never routed to a different provider.
    if (!overrides.provider && settings.autoModelRouting === true && !hasImages) {
        const latestUserText = [...history].reverse().find((message) => message.role === "user")?.content || "";
        const task = modelIntelligence.classifyTaskIntent(latestUserText);
        const localOnly = settings.provider === "ollama" && settings.allowCloudFallback !== true;
        const preferred = modelIntelligence.selectBestModelCandidate(settings.modelIntelligenceResults, {
            requiredCapabilities: ["text"],
            taskType: task.type,
            preferLocal: true,
            localOnly,
        });
        const selectedProfile = preferred && (settings.modelProfiles || []).find((profile) => profile?.id === preferred.id);
        if (selectedProfile) {
            try {
                const normalized = normalizeModelProfile(selectedProfile);
                if (normalized.id !== settings.activeModelProfileId) {
                    settings = applyModelProfile(settings, normalized);
                    if (typeof overrides.onProviderSwitch === "function") {
                        overrides.onProviderSwitch({ from: originalProvider, to: normalized.provider, reason: "best previously tested model for this task" });
                    }
                }
            } catch (_) { /* Keep the user's active profile if a saved candidate is no longer valid. */ }
        }
    }
    const primary = overrides.provider || settings.provider;
    const temperature = Number.isFinite(settings.temperature) ? settings.temperature : 0.7;
    const maxTokens = Number.isFinite(settings.maxTokens) ? settings.maxTokens : 4096;
    const configuredBackups = Array.isArray(settings.fallbackProviders) ? settings.fallbackProviders : [];
    // Never forward a screen capture to a secondary provider without a separate explicit choice.
    const enabled = settings.autoFailover === true && overrides.disableFailover !== true && !hasImages;
    const allowCloud = settings.allowCloudFallback === true;
    const candidates = [primary, ...(enabled ? configuredBackups : [])]
        .filter((provider, index, all) => provider && all.indexOf(provider) === index);
    const savedProfiles = await storageManager.getValue(KEYS, "modelProfiles").catch(() => []);
    const profileList = Array.isArray(savedProfiles) ? savedProfiles : [];
    let lastError;
    let pendingSwitch = null;

    for (let index = 0; index < candidates.length; index += 1) {
        const provider = candidates[index];
        if (index > 0 && primary === "ollama" && provider !== "ollama" && !allowCloud) continue;
        const coolingUntil = providerCooldowns.get(provider) || 0;
        if (index > 0 && coolingUntil > Date.now()) continue;
        const backupProfile = index > 0 && provider !== primary
            ? (settings.modelProfiles || []).find((profile) => profile?.provider === provider)
            : null;
        if (index > 0 && provider !== primary && !backupProfile) continue;
        if (index > 0 && backupProfile) {
            try {
                const normalized = normalizeModelProfile(backupProfile);
                if (!(await isProviderConfigured(provider, applyModelProfile(settings, normalized)))) continue;
            } catch (_) { continue; }
        } else if (index > 0 && !(await isProviderConfigured(provider, settings))) continue;
        const attemptSettings = backupProfile
            ? applyModelProfile(settings, normalizeModelProfile(backupProfile))
            : settings;

        // Announce only when a configured backup is actually about to receive the request.
        if (index > 0 && pendingSwitch && typeof overrides.onProviderSwitch === "function") {
            overrides.onProviderSwitch({ from: pendingSwitch.from, to: provider, reason: pendingSwitch.reason });
        }
        pendingSwitch = null;

        let emitted = false;
        try {
            const request = await buildStreamRequest(provider, attemptSettings, history, temperature, maxTokens);
            let response;
            try {
                response = await fetch(request.url, {
                    method: "POST", headers: request.headers, body: JSON.stringify(request.body), signal: overrides.signal,
                });
            } catch (error) {
                if (provider === "ollama") {
                    throw new Error("Cannot reach Ollama. Check that Ollama is running and permits requests from the Trust5 extension.");
                }
            }
        } catch (error) {
            lastError = error;
            // Screen captures are sensitive. Never replay them to backup providers automatically.
            if (hasImages) {
                throw new Error(error.message + " Trust5 did not send this screen image to a backup provider. Check that the active model supports image input, then try again.");
            }
            // Never replay a prompt after any text has reached the user: that would duplicate output.
            if (emitted) throw error;
            const classification = classifyFailoverError(error);
            if (!classification.retry) throw error;
            providerCooldowns.set(provider, Date.now() + PROVIDER_COOLDOWN_MS);
            const next = candidates.slice(index + 1).find((candidate) => (
                !(primary === "ollama" && candidate !== "ollama" && !allowCloud) &&
                (providerCooldowns.get(candidate) || 0) <= Date.now()
            ));
            if (!enabled || !next) throw new Error(error.message + (enabled ? " No configured, available backup provider could be used." : " Turn on Automatic failover and configure a backup provider in Trust5 settings to retry automatically."));
            pendingSwitch = { from: provider, reason: classification.reason };
        }
    }
    throw lastError || new Error("No eligible AI provider is available. Check your failover settings and configured API keys.");
}


/**
 * Task-aware candidate ranking. Scores are based on measured model health and
 * empirically tested capabilities, not vendor marketing labels.
 */
export function classifyTrust5Task(instruction, context = {}) {
    return modelIntelligence.classifyTaskIntent(instruction, context);
}

export function rankTrust5Models(candidates, options = {}) {
    return modelIntelligence.rankModelCandidates(candidates, options);
}


/**
 * Run real, opt-in capability checks across saved profiles and rank them for
 * the requested task. Checks are sequential to avoid flooding local GPUs or
 * provider rate limits. No credentials are returned or persisted.
 */
export async function evaluateTrust5Models(profiles, options = {}) {
    const requested = options.instruction
        ? modelIntelligence.classifyTaskIntent(options.instruction, options.context || {})
        : { type: options.taskType || "general", requiredCapabilities: options.requiredCapabilities || ["text"] };
    const candidates = [];
    const results = [];
    for (const rawProfile of (Array.isArray(profiles) ? profiles : []).slice(0, 20)) {
        if (options.signal?.aborted) throw new DOMException("Model evaluation cancelled.", "AbortError");
        let profile;
        try { profile = normalizeModelProfile(rawProfile); }
        catch (error) { results.push({ profile: rawProfile?.name || "Unknown profile", error: error.message }); continue; }
        const started = Date.now();
        let evidence;
        try {
            evidence = await testModelProfileCapabilities(profile, "", {
                signal: options.signal,
                onProgress: (event) => options.onProgress?.({ profile: profile.name, ...event }),
            });
        } catch (error) {
            if (error.name === "AbortError") throw error;
            evidence = { results: { text: "fail", tools: "fail", vision: "fail" }, overall: "fail", errors: { test: error.message } };
        }
        const latencyMs = Math.max(1, Date.now() - started);
        const capabilities = {
            text: evidence.results?.text === "pass",
            tools: evidence.results?.tools === "pass",
            vision: evidence.results?.vision === "pass",
        };
        candidates.push({
            id: profile.id, name: profile.name, provider: profile.provider, model: profile.model,
            local: profile.provider === "ollama" || /localhost|127\.0\.0\.1/.test(profile.baseUrl),
            capabilities, taskTypes: [],
            health: { successRate: evidence.overall === "pass" ? 1 : evidence.overall === "partial" ? 0.5 : 0, sampleCount: 1, latencyMs, lastCheckedAt: Date.now() },
            evidence,
        });
        results.push({ profile: profile.name, latencyMs, evidence });
    }
    const ranked = modelIntelligence.rankModelCandidates(candidates, {
        requiredCapabilities: requested.requiredCapabilities,
        taskType: requested.type,
        preferLocal: options.preferLocal === true,
        costSensitive: options.costSensitive === true,
    });
    return { task: requested, ranked, results, evaluatedAt: new Date().toISOString() };
}
