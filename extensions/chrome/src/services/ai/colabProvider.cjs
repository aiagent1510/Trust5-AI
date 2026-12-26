"use strict";

// Google Colab · Muse provider for the Trust5 Chrome extension.
// OpenAI-compatible, user-entered HTTPS base URL ending in /v1. The address
// is never hard-coded. The API key lives in the existing encrypted ApiKeys
// storage category (key name "colab_muse"). Pure apart from injected fetch in
// callers, so node tests can run it.

const COLAB_PROVIDER = "colab-muse";
const COLAB_LABEL = "Google Colab · Muse";
const COLAB_MODEL = "Muse-Glimmer-1.5-30B-Uncensored-Q4_K_M.gguf";
const COLAB_KEY_NAME = "colab_muse";
const DEFAULT_PRIORITY = 100;

const EXPIRED_MESSAGE = "The Colab endpoint is offline or its address expired. Start the Colab runtime again, then paste the new HTTPS address that ends in /v1.";
const UNAVAILABLE_MESSAGE = "The Colab server is not available right now. The Colab runtime may have stopped. Start it again, then try again.";
const MODEL_MISSING_MESSAGE = "The Colab server is running, but the model was not found. Check the model name.";
const AUTH_MESSAGE = "The Colab server rejected the API key. Check the TRUST5_API_KEY value in the notebook and in Trust5.";
const KEY_MISSING_MESSAGE = "The Colab server needs an API key. Paste the TRUST5_API_KEY value from the notebook.";

function isColabProfile(profile) {
    if (!profile || typeof profile !== "object") return false;
    if (profile.provider === COLAB_PROVIDER) return true;
    return /google colab\s*[·-]?\s*muse|colab\s*[·-]\s*muse/i.test(String(profile.name || profile.providerLabel || ""));
}

/** Convert legacy Colab field names into the current profile fields. */
function normalizeProviderAlias(profile) {
    if (!profile || typeof profile !== "object") return profile;
    const provider = String(profile.provider || "").trim().toLowerCase();
    const looksColab = provider === "colab" || provider === COLAB_PROVIDER || ((provider === "openai-compatible" || provider === "openai") && /colab/i.test(String(profile.name || "") + " " + String(profile.providerLabel || "")));
    if (!looksColab) return profile;
    const out = { ...profile, provider: COLAB_PROVIDER };
    if (out.baseUrl === undefined) out.baseUrl = profile.endpoint ?? profile.endpointUrl ?? "";
    if (out.model === undefined) out.model = profile.modelName ?? "";
    if (out.enabled === undefined && profile.isEnabled !== undefined) out.enabled = profile.isEnabled;
    if (out.enabled === undefined && profile.disabled !== undefined) out.enabled = !profile.disabled;
    if (out.priority === undefined && profile.order !== undefined) out.priority = profile.order;
    return out;
}

/** Validate the user-entered endpoint: public HTTPS ending in /v1. */
function validateColabEndpoint(raw) {
    const value = String(raw || "").trim();
    if (!value) return { ok: false, error: "Enter the Google Colab endpoint. It must be an HTTPS address that ends in /v1." };
    let url;
    try { url = new URL(value); } catch (_) {
        return { ok: false, error: "The Colab endpoint is not a valid URL. Use the HTTPS address from Colab that ends in /v1." };
    }
    if (url.username || url.password) return { ok: false, error: "The Colab endpoint must not contain a username or password." };
    if (url.protocol !== "https:") return { ok: false, error: "The Colab endpoint must use HTTPS and end in /v1." };
    const host = url.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]") {
        return { ok: false, error: "Use the public HTTPS address from Colab, not a local address." };
    }
    const path = url.pathname.replace(/\/+$/, "");
    if (!/\/v1$/.test(path)) return { ok: false, error: "The Colab endpoint must end in /v1. Copy the full TRUST5_ENDPOINT value." };
    if (url.search || url.hash) return { ok: false, error: "The Colab endpoint must not contain a query string or # fragment." };
    return { ok: true, baseUrl: `${url.origin}${path}` };
}

/** Turn a Colab failure into a clear message, or null when it is not one. */
function colabErrorMessage({ status = 0, message = "", body = "" } = {}) {
    const code = Number(status) || 0;
    const combined = `${message || ""} ${body || ""}`;
    if (/<\s*html|err[_-]?ngrok|ngrok.*(?:offline|expired|not found)|tunnel.*(?:expired|offline|not found)|endpoint.*(?:offline|expired)/i.test(combined)) return EXPIRED_MESSAGE;
    if (/model.{0,40}(?:not found|does not exist|is missing)|no such model|unknown model|model_not_found/i.test(combined)) return MODEL_MISSING_MESSAGE;
    if (code === 401 || code === 403) return AUTH_MESSAGE;
    if (code === 404) return MODEL_MISSING_MESSAGE;
    if (code >= 500) return UNAVAILABLE_MESSAGE;
    if (code === 0 && /failed to fetch|networkerror|load failed|fetch failed|econnrefused|connection refused|err_connection_refused|enotfound|err_name_not_resolved|network request failed|offline|socket|timed? ?out|timeout|abort/i.test(combined)) {
        return "Cannot reach the Colab server. The Colab runtime may have stopped or its address expired. Start it again and paste the new HTTPS address.";
    }
    return null;
}

function providerPriority(profile) {
    const value = Number(profile && profile.priority);
    if (!Number.isFinite(value)) return DEFAULT_PRIORITY;
    return Math.max(1, Math.min(999, Math.round(value)));
}

function providerEnabled(profile) {
    return !(profile && profile.enabled === false);
}

/**
 * Ordered failover list: enabled profiles only, priority low-to-high, stable
 * on ties. The active profile is skipped. Pure.
 */
function orderProfilesForFailover(profiles, activeId) {
    return (Array.isArray(profiles) ? profiles : [])
        .map((profile, index) => ({ profile, index }))
        .filter(({ profile }) => profile && profile.id !== activeId && providerEnabled(profile))
        .sort((a, b) => providerPriority(a.profile) - providerPriority(b.profile) || a.index - b.index)
        .map((x) => x.profile);
}

/**
 * Import legacy Colab settings when present. Only empty fields are filled and
 * an existing profile is never overwritten. Pure.
 */
function importLegacyColab(profiles, legacy = {}) {
    const list = (Array.isArray(profiles) ? profiles : []).map((p) => (p && typeof p === "object" ? normalizeProviderAlias(p) : p));
    const src = legacy && typeof legacy === "object" ? (legacy.colabSettings || legacy.colab || legacy.colabMuse || legacy["colab-muse"] || legacy) : {};
    const baseUrl = String(src.colabEndpoint ?? src.colabBaseUrl ?? src.endpoint ?? src.endpointUrl ?? (src.provider === COLAB_PROVIDER ? src.baseUrl : "") ?? "").trim() ||
        String(legacy.colabEndpoint ?? legacy.colabBaseUrl ?? "").trim();
    const model = String(src.colabModel ?? src.colabModelName ?? (src.provider === COLAB_PROVIDER ? src.model : "") ?? "").trim() ||
        String(legacy.colabModel ?? "").trim();
    const enabledRaw = src.colabEnabled ?? (legacy && legacy.colabEnabled) ?? src.enabled;
    const disabledRaw = src.colabDisabled ?? (legacy && legacy.colabDisabled) ?? src.disabled;
    const priorityRaw = src.colabPriority ?? (legacy && legacy.colabPriority) ?? src.priority ?? src.order;
    const hasPriority = priorityRaw !== undefined && Number.isFinite(Number(priorityRaw));
    const hasAny = baseUrl || model || enabledRaw !== undefined || disabledRaw !== undefined || hasPriority;
    if (!hasAny) return { profiles: list, changed: false, imported: false };

    const index = list.findIndex((p) => p && isColabProfile(p));
    if (index >= 0) {
        const current = { ...list[index] };
        const before = JSON.stringify(current);
        if (!String(current.baseUrl || "").trim()) current.baseUrl = baseUrl || current.baseUrl || "";
        if (!String(current.model || "").trim()) current.model = model || COLAB_MODEL;
        if (current.enabled === undefined && (enabledRaw !== undefined || disabledRaw !== undefined)) current.enabled = disabledRaw === true ? false : enabledRaw === false ? false : true;
        if (current.priority === undefined && hasPriority) current.priority = providerPriority({ priority: priorityRaw });
        if (JSON.stringify(current) !== before) {
            list[index] = current;
            return { profiles: list, changed: true, imported: true };
        }
        return { profiles: list, changed: false, imported: true };
    }
    if (!baseUrl) return { profiles: list, changed: false, imported: false };
    let id = COLAB_PROVIDER;
    for (let n = 2; list.some((p) => p && p.id === id); n += 1) id = `${COLAB_PROVIDER}-${n}`;
    list.push({
        id,
        name: COLAB_LABEL,
        provider: COLAB_PROVIDER,
        model: model || COLAB_MODEL,
        baseUrl,
        keyName: COLAB_KEY_NAME,
        providerLabel: COLAB_LABEL,
        requiresKey: true,
        apiMode: "chat-completions",
        enabled: disabledRaw === true ? false : enabledRaw === false ? false : true,
        priority: hasPriority ? providerPriority({ priority: priorityRaw }) : DEFAULT_PRIORITY,
    });
    return { profiles: list, changed: true, imported: true };
}

/** Build a minimal Colab chat completion request. Pure; throws clear errors. */
function buildChatCompletionRequest(profile, apiKey, prompt) {
    const check = validateColabEndpoint(profile && profile.baseUrl);
    if (!check.ok) throw new Error(check.error);
    const key = String(apiKey || "").trim();
    if (!key) throw new Error(KEY_MISSING_MESSAGE);
    const model = String((profile && profile.model) || "").trim();
    if (!model) throw new Error("Enter the model name for the Colab profile.");
    return {
        url: `${check.baseUrl}/chat/completions`,
        options: {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
            body: JSON.stringify({
                model,
                messages: [{ role: "user", content: prompt || "Reply with exactly: TRUST5_OK" }],
                temperature: 0,
                max_tokens: 24,
                stream: false,
            }),
        },
    };
}

/** Read the answer text from an OpenAI-compatible chat completion reply. */
function parseChatReply(data) {
    return data?.choices?.[0]?.message?.content || "";
}

module.exports = {
    COLAB_PROVIDER,
    COLAB_LABEL,
    COLAB_MODEL,
    COLAB_KEY_NAME,
    DEFAULT_PRIORITY,
    KEY_MISSING_MESSAGE,
    isColabProfile,
    normalizeProviderAlias,
    validateColabEndpoint,
    colabErrorMessage,
    providerPriority,
    providerEnabled,
    orderProfilesForFailover,
    importLegacyColab,
    buildChatCompletionRequest,
    parseChatReply,
};
