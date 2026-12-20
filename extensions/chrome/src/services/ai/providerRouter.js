import storageManager from "../storage/storageManager";
import { StorageCategoryEnum } from "../storage/enums";
import providerUtils from "./providerUtils.cjs";
import modelProfileUtils from "./modelProfiles.cjs";
import imagePayloadUtils from "./imagePayloads.cjs";
import streamEventUtils from "./streamEventUtils.cjs";
import responsesApiUtils from "./responsesApiUtils.cjs";

const { extractProviderStreamDelta } = streamEventUtils;
const {
    isResponsesEndpoint,
    buildResponsesRequest,
    extractResponsesStreamDelta,
    extractResponsesCitations,
    formatResponsesSources,
    extractResponsesText,
} = responsesApiUtils;

const { resolveActiveModelProfile, applyModelProfile, normalizeModelProfile, normalizeProviderId, apiKeyNameForProvider, apiKeyNameForBaseUrl, isMetaModelApi, isOpenAICompatibleProvider, providerRequiresApiKey } = modelProfileUtils;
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
    webSearchEnabled: false,
    memoryEnabled: false,
};

const trimSlash = (value) => String(value || "").replace(/\/+$/, "");

function ollama403Help() {
    const extensionOrigin = typeof chrome !== "undefined" && chrome.runtime?.id
        ? `chrome-extension://${chrome.runtime.id}`
        : "chrome-extension://<your-extension-id>";
    // The Ollama tray process inherits its environment when it starts. Updating
    // the registry alone does not update an already-running Ollama process.
    const windowsCommand = `$origin = "${extensionOrigin}"; $old = [Environment]::GetEnvironmentVariable('OLLAMA_ORIGINS', 'User'); $entries = @($old -split ',' | Where-Object { $_ -and $_.Trim() } | ForEach-Object { $_.Trim() }); if ($entries -notcontains $origin) { $entries += $origin }; [Environment]::SetEnvironmentVariable('OLLAMA_ORIGINS', ($entries -join ','), 'User'); $env:OLLAMA_ORIGINS = ($entries -join ','); Write-Host "Saved OLLAMA_ORIGINS for this Windows user:" $env:OLLAMA_ORIGINS`;
    return new Error(
        "Ollama returned HTTP 403 for Trust5 origin " + extensionOrigin + ". " +
        "Trust5 reached an HTTP server, but that server refused the extension request. " +
        "On Windows, open PowerShell (not Command Prompt) and run this command: " + windowsCommand + ". " +
        "IMPORTANT: fully exit Ollama from its tray icon, then sign out of Windows and sign back in before reopening Ollama. " +
        "A normal browser refresh or restarting only the Trust5 tab is not enough: an already-running Ollama process keeps its old environment. " +
        "Then retry Trust5. If it still returns 403, check that Trust5's Ollama URL points to the same Ollama instance you restarted. " +
        "Do not use OLLAMA_ORIGINS=*. For another PC, bind Ollama only to your private LAN and restrict Windows Firewall to trusted devices; never expose port 11434 to the public internet. Set OLLAMA_ORIGINS to this exact Trust5 extension origin on the Ollama host PC."
    );
}

async function preference(key) {
    const value = await storageManager.getValue(PREF, key);
    return value === undefined || value === null || value === "" ? DEFAULTS[key] : value;
}

async function apiKey(provider) {
    return storageManager.getValue(KEYS, provider);
}

// Resolve the stored key for a request. Meta Model API profiles keep their key
// in the Meta slot; a key saved through the generic compatible-endpoint field
// is accepted as a fallback.
async function providerApiKey(provider, baseUrl) {
    const id = normalizeProviderId(provider);
    const names = [];
    if (id === "meta" || (isMetaModelApi(baseUrl) && id === "openai-compatible")) {
        names.push("meta", "openai_compatible");
    } else {
        const name = apiKeyNameForProvider(provider);
        if (name) names.push(name);
    }
    for (const name of names) {
        const value = String(await apiKey(name) || "").trim();
        if (value) return value;
    }
    return "";
}

async function requestJson(url, options, label) {
    let response;
    try {
        response = await fetch(url, options);
    } catch (error) {
        if (label === "Ollama") {
            throw new Error("Cannot reach Ollama. Check that Ollama is running at the configured address and that its CORS settings allow the Trust5 extension.");
        }
        if (String(label).toLowerCase().includes("lm studio")) {
            throw new Error("Cannot reach LM Studio. Open LM Studio, load a model, start its Local Server (normally http://localhost:1234), and enable CORS for browser-extension requests. For another PC, use its private LAN address and allow the port through its private-network firewall only.");
        }
        throw new Error("Could not connect to " + label + ": " + error.message);
    }
    const raw = await response.text();
    let data = {};
    try { data = raw ? JSON.parse(raw) : {}; } catch (_) { data = { raw }; }
    if (!response.ok) {
        if (label === "Ollama" && response.status === 403) throw ollama403Help();
        const detail = data?.error?.message || data?.error || data?.message || response.statusText;
        throw new Error(label + " returned " + response.status + ": " + detail);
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

export async function getProviderSettings() {
    const [
        provider, model, profiles, activeId, autoFailover, fallbackProviders,
        allowCloudFallback, embeddingModel, ollamaBaseUrl, openaiBaseUrl,
        openaiModel, anthropicModel, geminiModel, temperature, maxTokens,
        systemPrompt, voiceOutput, voiceName, voiceRate, voiceVolume, handsFree,
        liveVoiceEnabled, liveVoiceSessionUrl, webSearchEnabled, memoryEnabled,
    ] = await Promise.all([
        preference("provider"), preference("model"), preference("modelProfiles"),
        preference("activeModelProfileId"), preference("autoFailover"),
        preference("fallbackProviders"), preference("allowCloudFallback"),
        preference("embeddingModel"), preference("ollamaBaseUrl"),
        preference("openaiBaseUrl"), preference("openaiModel"),
        preference("anthropicModel"), preference("geminiModel"),
        preference("temperature"), preference("maxTokens"),
        preference("systemPrompt"), preference("voiceOutput"),
        preference("voiceName"), preference("voiceRate"), preference("voiceVolume"),
        preference("handsFree"), preference("liveVoiceEnabled"),
        preference("liveVoiceSessionUrl"), preference("webSearchEnabled"), preference("memoryEnabled"),
    ]);
    const settings = {
        provider,
        model,
        autoFailover,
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
        webSearchEnabled,
        memoryEnabled,
        activeModelProfileId: activeId,
        modelProfiles: Array.isArray(profiles) ? profiles : [],
    };
    // The selected profile is authoritative for every assistant chat request.
    // Legacy provider/model preferences remain available only when no valid profile is selected.
    const applied = applyModelProfile(settings, resolveActiveModelProfile(profiles, activeId));
    // A Meta Model API profile is stored as Custom OpenAI-compatible so the
    // settings page can edit it. Route it through the dedicated Meta provider.
    if (applied.provider === "openai-compatible" && isMetaModelApi(applied.openaiBaseUrl)) {
        return { ...applied, provider: "meta" };
    }
    return applied;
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

    const keyName = apiKeyNameForBaseUrl(selected.provider, selected.baseUrl);
    const key = String(apiKeyOverride || (keyName ? await providerApiKey(selected.provider, selected.baseUrl) : "") || "").trim();
    const authRequired = providerRequiresApiKey(selected.provider);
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
        }, selected.provider === "openai" ? "OpenAI model list" : selected.provider === "lm-studio" ? "LM Studio model list" : "OpenAI-compatible model list");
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
    const keyName = apiKeyNameForBaseUrl(selected.provider, selected.baseUrl);
    const key = String(apiKeyOverride || (keyName ? await providerApiKey(selected.provider, selected.baseUrl) : "") || "").trim();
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
        if (providerRequiresApiKey(selected.provider) && !key) throw new Error("Add the " + selected.provider + " API key in Trust5 settings before testing this profile.");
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
        }, selected.provider === "openai" ? "OpenAI" : selected.provider === "lm-studio" ? "LM Studio" : "OpenAI-compatible endpoint");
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
        const key = await providerApiKey(provider, settings.openaiBaseUrl);
        if (providerRequiresApiKey(provider) && !key) throw new Error("Add the " + provider + " API key in Trust5 settings.");
        const model = overrides.model || settings.openaiModel;
        const headers = {
            "Content-Type": "application/json",
            ...(key ? { Authorization: "Bearer " + key } : {}),
        };
        if (settings.webSearchEnabled === true && isResponsesEndpoint(provider, settings.openaiBaseUrl)) {
            const body = { ...buildResponsesRequest({ model, messages: history, maxTokens, webSearch: true }), stream: false };
            const data = await requestJson(trimSlash(settings.openaiBaseUrl) + "/responses", {
                method: "POST",
                headers,
                body: JSON.stringify(body),
            }, provider === "meta" ? "Meta Model API" : "OpenAI-compatible provider");
            return extractResponsesText(data);
        }
        const data = await requestJson(trimSlash(settings.openaiBaseUrl) + "/chat/completions", {
            method: "POST",
            headers,
            body: JSON.stringify({ model, messages: history.map(imagesForOpenAI), temperature, max_tokens: maxTokens }),
        }, provider === "lm-studio" ? "LM Studio" : "OpenAI-compatible provider");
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
        const url = "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent?key=" + encodeURIComponent(key);
        const data = await requestJson(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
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
        const detail = await response.text();
        if (response.status === 403) throw ollama403Help();
        throw new Error("Ollama model download failed (" + response.status + "): " + detail);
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


async function consumeProviderStream(response, provider, onChunk, label, onReasoning = () => {}) {
    if (!response.ok) {
        const raw = await response.text();
        if (provider === "ollama" && response.status === 403) throw ollama403Help();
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
            try { event = JSON.parse(trimmed); } catch (_) { return; }
            if (event.error) throw new Error(event.error);
            const delta = extractProviderStreamDelta(provider, event);
            if (delta.reasoning) onReasoning(delta.reasoning);
            emit(delta.text);
            return;
        }
        if (!trimmed.startsWith("data:")) return;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === "[DONE]") return;
        let event;
        try { event = JSON.parse(payload); } catch (_) { return; }
        if (provider === "anthropic" && event.type === "error") {
            throw new Error(event.error?.message || "Anthropic stream error.");
        }
        const delta = extractProviderStreamDelta(provider, event);
        if (delta.reasoning) onReasoning(delta.reasoning);
        if (delta.text) emit(delta.text);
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
    return complete;
}

/**
 * Read an OpenAI-compatible Responses stream. Used for web-search answers from
 * Meta Model API, xAI and OpenAI. Answer text streams as it arrives, thinking
 * text goes to the reasoning view, and cited source URLs are appended once.
 */
async function consumeResponsesStream(response, onChunk, onReasoning = () => {}, label = "Provider") {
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
    let finalResponse = null;

    const parseLine = (line) => {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) return;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === "[DONE]") return;
        let event;
        try { event = JSON.parse(payload); } catch (_) { return; }
        const delta = extractResponsesStreamDelta(event);
        if (delta.error) throw new Error(delta.error);
        if (delta.reasoning) onReasoning(delta.reasoning);
        if (delta.text) {
            complete += delta.text;
            onChunk(delta.text);
        }
        if (event.type === "response.completed" && event.response) finalResponse = event.response;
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

    const suffix = formatResponsesSources(extractResponsesCitations(finalResponse), complete);
    if (suffix) {
        complete += suffix;
        onChunk(suffix);
    }
    return complete;
}

const PROVIDER_COOLDOWN_MS = 60 * 1000;
const providerCooldowns = new Map();

async function isProviderConfigured(provider, settings) {
    if (provider === "ollama") return Boolean(String(settings.ollamaBaseUrl || "").trim() && String(settings.model || "").trim());
    if (provider === "openai" || provider === "anthropic" || provider === "gemini" || isOpenAICompatibleProvider(provider)) {
        const keyName = apiKeyNameForBaseUrl(provider, settings.openaiBaseUrl);
        const hasKey = keyName ? Boolean(await providerApiKey(provider, settings.openaiBaseUrl)) : false;
        if (providerRequiresApiKey(provider) && !hasKey) return false;
        if (provider === "anthropic" || provider === "gemini" || provider === "openai" || provider === "meta") return hasKey;
        return Boolean(String(settings.openaiBaseUrl || "").trim() && String(settings.openaiModel || "").trim());
    }
    return false;
}



async function buildStreamRequest(provider, settings, history, temperature, maxTokens, webSearch = false) {
    let url;
    const headers = { "Content-Type": "application/json" };
    let body;
    let protocol = "chat";
    if (provider === "ollama") {
        url = trimSlash(settings.ollamaBaseUrl) + "/api/chat";
        body = { model: settings.model, messages: history.map(imagesForOllama), stream: true, options: { temperature, num_predict: maxTokens } };
    } else if (provider === "openai" || isOpenAICompatibleProvider(provider)) {
        const key = await providerApiKey(provider, settings.openaiBaseUrl);
        if (providerRequiresApiKey(provider) && !key) throw new Error("No " + provider + " API key is configured.");
        if (key) headers.Authorization = "Bearer " + key;
        if (webSearch && isResponsesEndpoint(provider, settings.openaiBaseUrl)) {
            url = trimSlash(settings.openaiBaseUrl) + "/responses";
            body = buildResponsesRequest({ model: settings.openaiModel, messages: history, maxTokens, webSearch: true });
            protocol = "responses";
        } else {
            url = trimSlash(settings.openaiBaseUrl) + "/chat/completions";
            body = { model: settings.openaiModel, messages: history.map(imagesForOpenAI), temperature, max_tokens: maxTokens, stream: true };
        }
    } else if (provider === "anthropic") {
        const key = await apiKey("anthropic");
        if (!key) throw new Error("No Anthropic API key is configured.");
        url = "https://api.anthropic.com/v1/messages";
        headers["x-api-key"] = key;
        headers["anthropic-version"] = "2023-06-01";
        headers["anthropic-dangerous-direct-browser-access"] = "true";
        body = {
            model: settings.anthropicModel, max_tokens: maxTokens, temperature,
            system: history.find((m) => m.role === "system")?.content || settings.systemPrompt,
            messages: history.filter((m) => m.role !== "system").map(imagesForAnthropic), stream: true,
            ...(webSearch ? { tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 5 }] } : {}),
        };
    } else if (provider === "gemini") {
        const key = await apiKey("gemini");
        if (!key) throw new Error("No Gemini API key is configured.");
        const model = settings.geminiModel;
        url = "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":streamGenerateContent?alt=sse&key=" + encodeURIComponent(key);
        body = {
            systemInstruction: { parts: [{ text: history.find((m) => m.role === "system")?.content || settings.systemPrompt }] },
            contents: history.filter((m) => m.role !== "system").map(imagesForGemini),
            generationConfig: { temperature, maxOutputTokens: maxTokens },
            ...(webSearch ? { tools: [{ google_search: {} }] } : {}),
        };
    } else {
        throw new Error("Unsupported Trust5 provider: " + provider);
    }
    return { url, headers, body, protocol };
}

/** Stream assistant output with optional automatic provider failover. */
export async function chatCompletionStream(messages, onChunk = () => {}, overrides = {}) {
    const settings = await getProviderSettings();
    const primary = overrides.provider || settings.provider;
    const systemPrompt = overrides.systemPrompt || settings.systemPrompt;
    const history = normalizeMessages(messages, systemPrompt);
    const temperature = Number.isFinite(settings.temperature) ? settings.temperature : 0.7;
    const maxTokens = Number.isFinite(settings.maxTokens) ? settings.maxTokens : 4096;
    const configuredBackups = Array.isArray(settings.fallbackProviders) ? settings.fallbackProviders : [];
    const hasImages = hasImageAttachments(history);
    // Never forward a screen capture to a secondary provider without a separate explicit choice.
    const enabled = settings.autoFailover === true && overrides.disableFailover !== true && !hasImages;
    const allowCloud = settings.allowCloudFallback === true;
    const candidates = [primary, ...(enabled ? configuredBackups : [])]
        .filter((provider, index, all) => provider && all.indexOf(provider) === index);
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
            const request = await buildStreamRequest(provider, attemptSettings, history, temperature, maxTokens, attemptSettings.webSearchEnabled === true);
            let response;
            try {
                response = await fetch(request.url, {
                    method: "POST", headers: request.headers, body: JSON.stringify(request.body), signal: overrides.signal,
                });
            } catch (error) {
                if (provider === "ollama") {
                    throw new Error("Cannot reach Ollama. Check that Ollama is running and permits requests from the Trust5 extension.");
                }
                if (provider === "lm-studio") {
                    throw new Error("Cannot reach LM Studio. Start its Local Server, load a model, and enable CORS for browser-extension requests. For another PC, use its private LAN address and restrict the server to trusted devices.");
                }
                throw new Error("Could not connect to " + provider + ": " + error.message);
            }
            const onReasoningChunk = (reasoning) => {
                if (typeof overrides.onReasoning === "function") overrides.onReasoning(reasoning);
            };
            const onTextChunk = (chunk) => {
                emitted = true;
                onChunk(chunk);
            };
            const result = request.protocol === "responses"
                ? await consumeResponsesStream(response, onTextChunk, onReasoningChunk, provider)
                : await consumeProviderStream(response, provider, onTextChunk, provider, onReasoningChunk);
            providerCooldowns.delete(provider);
            return result;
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


// Compatibility helpers retained for the full settings workspace.
export async function listCompatibleModels(baseUrl, apiKeyOverride = "", providerName = "OpenAI-compatible") {
    return listProviderModels({
        id: "settings-discovery",
        name: String(providerName || "OpenAI-compatible"),
        provider: "openai-compatible",
        baseUrl: String(baseUrl || "http://localhost:1234/v1"),
        model: "custom-model",
    }, apiKeyOverride);
}

export async function deleteOllamaModel(baseUrl, modelName) {
    const name = String(modelName || "").trim();
    if (!name) throw new Error("Select an Ollama model to delete.");
    const url = trimSlash(baseUrl || DEFAULTS.ollamaBaseUrl) + "/api/delete";
    let response;
    try {
        response = await fetch(url, {
            method: "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name }),
        });
    } catch (error) {
        throw new Error("Cannot reach Ollama to delete the model: " + error.message);
    }
    if (!response.ok) {
        const detail = await response.text();
        if (response.status === 403) throw ollama403Help();
        throw new Error("Ollama model deletion failed (" + response.status + "): " + detail.slice(0, 500));
    }
    return true;
}
