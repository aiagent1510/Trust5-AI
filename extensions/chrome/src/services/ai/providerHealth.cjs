"use strict";

// Provider health check: one small request to prove a configured model
// profile answers. It uses the stored key if there is one, sends no key when
// the profile is keyless (or local), measures latency, and never returns the
// key in its message. Pure apart from the injected fetch, so node tests can
// run it. Adapted from Trust5 root src/common/provider-health.js (MIT).

const KEY_PATTERNS = [
    /\b(?:sk|or|pk|gsk|hf|xai|pplx)[-_][A-Za-z0-9_-]{8,}/g,
    /\bAIza[0-9A-Za-z_-]{20,}/g,
];

const colabProvider = require("./colabProvider.cjs");

// Default endpoints for providers whose model profiles carry no base URL.
const DEFAULT_HEALTH_BASE_URLS = Object.freeze({
    anthropic: "https://api.anthropic.com/v1",
    gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
});

// Remove the provider key and anything key-shaped from a detail line. A
// provider error body (401s often do this) can echo the key back.
function redactHealthDetail(text, apiKey) {
    let s = String(text == null ? "" : text);
    const key = String(apiKey || "");
    if (key.length >= 4) s = s.split(key).join("[key]");
    for (const re of KEY_PATTERNS) s = s.replace(re, "[key]");
    return s;
}

function trimSlash(url) {
    return String(url || "").replace(/\/+$/, "");
}

function validHttpUrl(url) {
    try {
        const u = new URL(url);
        return /^https?:$/.test(u.protocol);
    } catch (_) {
        return false;
    }
}

function isAnthropic(profile) {
    return profile && (profile.provider === "anthropic" || profile.protocol === "anthropic");
}

function baseUrlFor(profile) {
    const own = trimSlash(profile && profile.baseUrl);
    if (own) return own;
    return trimSlash((profile && DEFAULT_HEALTH_BASE_URLS[profile.provider]) || "");
}

function headersFor(profile, hasKey, json) {
    const h = {};
    if (json) h["content-type"] = "application/json";
    if (isAnthropic(profile)) {
        h["anthropic-version"] = "2023-06-01";
        h["anthropic-dangerous-direct-browser-access"] = "true";
        if (hasKey) h["x-api-key"] = profile.apiKey;
    } else {
        // Same harmless attribution headers as the chat call.
        h["http-referer"] = "https://trustfive.co.uk";
        h["x-title"] = "Trust5";
        if (hasKey) h["authorization"] = `Bearer ${profile.apiKey}`;
    }
    return h;
}

async function httpFailure(res, apiKey, keyless, preText = null) {
    let text = preText != null ? String(preText) : "";
    if (preText == null) {
        try {
            text = await res.text();
        } catch (_) {
            /* ignore */
        }
    }
    let msg = "";
    try {
        const j = JSON.parse(text);
        msg = j?.error?.message || j?.error || j?.message || "";
        if (typeof msg !== "string") msg = JSON.stringify(msg);
    } catch (_) {
        msg = text;
    }
    msg = redactHealthDetail(msg, apiKey).replace(/\s+/g, " ").trim().slice(0, 180);
    let detail = `HTTP ${res.status}${msg ? `: ${msg}` : ""}`;
    if (keyless && [401, 402, 403, 429].includes(res.status)) {
        detail += " This provider needs a key — add one.";
    } else if (res.status === 401 || res.status === 403) {
        detail += " Check the API key.";
    } else if (res.status === 402 || res.status === 429) {
        detail += " Rate limited or out of quota.";
    } else if (res.status === 404) {
        detail += " Check the base URL and model.";
    }
    return detail;
}

/**
 * Make ONE small request to the profile's provider and report what happened.
 *
 * The request is a non-streaming chat ping with a tiny token cap when the
 * profile has a model set, or a model-list GET when it has no model yet.
 * Keyless profiles (and local servers) are tried without a key.
 *
 * @param {object} profile  { provider, baseUrl, model, apiKey? }
 * @param {object} opts     { apiKey, fetchImpl, now, signal, timeoutMs }
 * @returns {Promise<{ ok, status, latencyMs, detail, httpStatus?, keyless }>}
 */
async function checkProviderHealth(profile, opts = {}) {
    const {
        fetchImpl = globalThis.fetch,
        now = Date.now,
        signal,
        timeoutMs = 15000,
    } = opts;
    const apiKey = String(opts.apiKey != null ? opts.apiKey : profile?.apiKey || "").trim();
    const keyless = !apiKey;
    const base = baseUrlFor(profile);
    const model = String(profile?.model || "").trim();
    const anthropic = isAnthropic(profile);
    const colab = !!(profile && profile.provider === "colab-muse");
    const fail = (detail, latencyMs = 0, extra = {}) => ({
        ok: false,
        status: "fail",
        latencyMs,
        detail: redactHealthDetail(detail, apiKey),
        keyless,
        ...extra,
    });

    const finish = (latencyMs, extra = {}) => {
        const detail = model
            ? `Answered in ${latencyMs} ms (model ${model}).`
            : `Answered in ${latencyMs} ms (model list).`;
        return { ok: true, status: "ok", latencyMs, detail: redactHealthDetail(detail, apiKey), keyless, ...extra };
    };

    if (colab) {
        const endpoint = colabProvider.validateColabEndpoint(profile?.baseUrl);
        if (!endpoint.ok) return fail(endpoint.error);
        if (!apiKey) return fail(colabProvider.KEY_MISSING_MESSAGE);
        if (typeof fetchImpl !== "function") return fail("No network fetch is available here.");
        if (signal?.aborted) return fail("Cancelled.");
    } else {
        if (!base) return fail("Set the provider's Base URL first.");
        if (!validHttpUrl(base)) return fail("The Base URL is not a valid http(s) address.");
        if (typeof fetchImpl !== "function") return fail("No network fetch is available here.");
        if (signal?.aborted) return fail("Cancelled.");
    }

    // Colab Health Check always asks GET {baseUrl}/models. Other profiles
    // send a tiny chat ping when a model is set, or GET /models otherwise.
    const url = colab
        ? `${base}/models`
        : model
            ? `${base}/${anthropic ? "messages" : "chat/completions"}`
            : `${base}/models`;
    const init = {
        method: colab ? "GET" : model ? "POST" : "GET",
        headers: headersFor({ ...profile, apiKey }, !keyless, !colab && !!model),
    };
    if (!colab && model) {
        init.body = JSON.stringify(
            anthropic
                ? { model, max_tokens: 8, messages: [{ role: "user", content: "ping" }] }
                : { model, messages: [{ role: "user", content: "ping" }], max_tokens: 8, temperature: 0, stream: false },
        );
    }

    const ctrl = new AbortController();
    let timedOut = false;
    const onAbort = () => ctrl.abort();
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => {
        timedOut = true;
        ctrl.abort();
    }, timeoutMs);
    init.signal = ctrl.signal;

    const started = now();
    let res;
    try {
        res = await fetchImpl(url, init);
    } catch (e) {
        const latencyMs = Math.max(0, Math.round(now() - started));
        if (timedOut) return fail(`No answer within ${Math.round(timeoutMs / 1000)} s.`, latencyMs);
        if (signal?.aborted) return fail("Cancelled.", latencyMs);
        if (colab) {
            const hint = colabProvider.colabErrorMessage({ message: String(e?.message || e) });
            if (hint) return fail(hint, latencyMs);
        }
        return fail(`Network error: ${e?.message || e}`, latencyMs);
    } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener("abort", onAbort);
    }

    const latencyMs = Math.max(0, Math.round(now() - started));
    if (!res || !res.ok) {
        if (colab) {
            let body = "";
            try { body = await res.text(); } catch (_) { /* ignore */ }
            const hint = colabProvider.colabErrorMessage({ status: res?.status, body });
            const detail = hint || (await httpFailure(res, apiKey, keyless, body));
            return fail(detail, latencyMs, typeof res?.status === "number" ? { httpStatus: res.status } : {});
        }
        const detail = await httpFailure(res, apiKey, keyless);
        return fail(detail, latencyMs, typeof res?.status === "number" ? { httpStatus: res.status } : {});
    }
    if (colab) {
        let body = "";
        try { body = await res.text(); } catch (_) { /* ignore */ }
        let ids = [];
        try {
            const data = body ? JSON.parse(body) : {};
            const list = Array.isArray(data) ? data : Array.isArray(data.data) ? data.data : Array.isArray(data.models) ? data.models : [];
            ids = list.map((m) => (typeof m === "string" ? m : m && (m.id || m.name))).filter(Boolean);
        } catch (_) { /* a non-JSON 200 still means the server answered */ }
        if (model && ids.length && !ids.includes(model)) {
            return fail(`The Colab server is running, but the model "${model}" was not found. Check the model name.`, latencyMs, { httpStatus: res.status });
        }
        const detail = `Colab answered GET /models in ${latencyMs} ms${model ? ` (model ${model} listed).` : "."}`;
        return { ok: true, status: "ok", latencyMs, detail: redactHealthDetail(detail, apiKey), keyless, httpStatus: res.status };
    }
    // One small response is all we need; free any body the caller will not read.
    try {
        Promise.resolve(res.body?.cancel?.()).catch(() => {});
    } catch (_) {
        /* ignore */
    }
    return finish(latencyMs);
}

module.exports = {
    DEFAULT_HEALTH_BASE_URLS,
    redactHealthDetail,
    checkProviderHealth,
};
