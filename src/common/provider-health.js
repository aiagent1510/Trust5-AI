// Provider health check: one small request to prove a configured provider
// answers. It uses the stored key if there is one, sends no key when the
// provider is keyless (or local), measures latency, and never returns the key
// in its message. Pure apart from the injected fetch, so node tests can run it.

import { isColabProvider, validateColabEndpoint, colabErrorMessage } from "./colab-provider.js";
import { isKaggleProvider, validateKaggleEndpoint, kaggleErrorMessage } from "./kaggle-provider.js";

const KEY_PATTERNS = [
  /\b(?:sk|or|pk|gsk|hf|xai|pplx)[-_][A-Za-z0-9_-]{8,}/g,
  /\bAIza[0-9A-Za-z_-]{20,}/g,
];

// Remove the provider key and anything key-shaped from a detail line. A
// provider error body (401s often do this) can echo the key back.
export function redactHealthDetail(text, apiKey) {
  let s = String(text ?? "");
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
  } catch {
    return false;
  }
}

function headersFor(provider, hasKey, json) {
  const h = {};
  if (json) h["content-type"] = "application/json";
  if (provider.type === "anthropic") {
    h["anthropic-version"] = "2023-06-01";
    h["anthropic-dangerous-direct-browser-access"] = "true";
    if (hasKey) h["x-api-key"] = provider.apiKey;
  } else {
    // Same harmless attribution headers as the chat call.
    h["http-referer"] = "https://trustfive.co.uk";
    h["x-title"] = "Trust5";
    if (hasKey) h["authorization"] = `Bearer ${provider.apiKey}`;
  }
  return h;
}

async function httpFailure(res, apiKey, keyless, preText = null) {
  let text = preText != null ? String(preText) : "";
  if (preText == null) {
    try {
      text = await res.text();
    } catch {
      /* ignore */
    }
  }
  let msg = "";
  try {
    const j = JSON.parse(text);
    msg = j?.error?.message || j?.error || j?.message || "";
    if (typeof msg !== "string") msg = JSON.stringify(msg);
  } catch {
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
 * Make ONE small request to `provider` and report what happened.
 *
 * The request is a non-streaming chat ping with a tiny token cap when the
 * provider has a model set, or a model-list GET when it has no model yet.
 * Keyless providers (and local servers) are tried without a key.
 *
 * @param {object} provider  { type, baseUrl, apiKey, model }
 * @param {object} opts      { fetchImpl, now, signal, timeoutMs }
 * @returns {Promise<{ ok, status, latencyMs, detail, httpStatus?, keyless }>}
 */
export async function checkProviderHealth(provider, opts = {}) {
  const {
    fetchImpl = globalThis.fetch,
    now = Date.now,
    signal,
    timeoutMs = 15000,
  } = opts;
  const apiKey = String(provider?.apiKey || "").trim();
  const keyless = !apiKey;
  const base = trimSlash(provider?.baseUrl);
  const model = String(provider?.model || "").trim();
  const colab = isColabProvider(provider);
  const kaggle = isKaggleProvider(provider);
  const temporary = colab || kaggle;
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

  if (temporary) {
    const endpoint = colab ? validateColabEndpoint(provider?.baseUrl) : validateKaggleEndpoint(provider?.baseUrl);
    if (!endpoint.ok) return fail(endpoint.error);
    if (!apiKey) {
      return fail(
        colab
          ? "The Colab server needs an API key. Paste the TRUST5_API_KEY value from the notebook."
          : "The Kaggle server needs an API key. Paste the temporary API key from the Kaggle notebook.",
      );
    }
    if (typeof fetchImpl !== "function") return fail("No network fetch is available here.");
    if (signal?.aborted) return fail("Cancelled.");
  } else {
    if (!base) return fail("Set the provider's Base URL first.");
    if (!validHttpUrl(base)) return fail("The Base URL is not a valid http(s) address.");
    if (typeof fetchImpl !== "function") return fail("No network fetch is available here.");
    if (signal?.aborted) return fail("Cancelled.");
  }

  // Temporary endpoints (Colab, Kaggle) always ask GET /models. Other providers
  // send a tiny chat ping when a model is set, or GET /models when no model is set yet.
  const url = temporary ? `${base}/models` : model
    ? `${base}/${provider.type === "anthropic" ? "messages" : "chat/completions"}`
    : `${base}/models`;
  const init = {
    method: temporary ? "GET" : model ? "POST" : "GET",
    headers: headersFor(provider, !keyless, !temporary && !!model),
  };
  if (!temporary && model) {
    init.body = JSON.stringify(
      provider.type === "anthropic"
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
    if (temporary) {
      const hint = colab
        ? colabErrorMessage({ message: String(e?.message || e) })
        : kaggleErrorMessage({ message: String(e?.message || e) });
      if (hint) return fail(hint, latencyMs);
    }
    return fail(`Network error: ${e?.message || e}`, latencyMs);
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", onAbort);
  }

  const latencyMs = Math.max(0, Math.round(now() - started));
  if (!res || !res.ok) {
    if (temporary) {
      let body = "";
      try {
        body = await res.text();
      } catch {
        /* ignore */
      }
      const hint = colab ? colabErrorMessage({ status: res?.status, body }) : kaggleErrorMessage({ status: res?.status, body });
      const detail = hint || (await httpFailure(res, apiKey, keyless, body));
      return fail(detail, latencyMs, typeof res?.status === "number" ? { httpStatus: res.status } : {});
    }
    const detail = await httpFailure(res, apiKey, keyless);
    return fail(detail, latencyMs, typeof res?.status === "number" ? { httpStatus: res.status } : {});
  }
  if (temporary) {
    let body = "";
    try {
      body = await res.text();
    } catch {
      /* ignore */
    }
    let ids = [];
    try {
      const data = body ? JSON.parse(body) : {};
      const list = Array.isArray(data) ? data : Array.isArray(data.data) ? data.data : Array.isArray(data.models) ? data.models : [];
      ids = list.map((m) => (typeof m === "string" ? m : m && (m.id || m.name))).filter(Boolean);
    } catch {
      /* a non-JSON 200 still means the server answered */
    }
    if (model && ids.length && !ids.includes(model)) {
      const missing = colab
        ? `The Colab server is running, but the model "${model}" was not found. Check the model name.`
        : `The Kaggle server is running, but the model "${model}" was not found. Check the model name.`;
      return fail(missing, latencyMs, { httpStatus: res.status });
    }
    const detail = `${colab ? "Colab" : "Kaggle"} answered GET /models in ${latencyMs} ms${model ? ` (model ${model} listed).` : "."}`;
    return { ok: true, status: "ok", latencyMs, detail: redactHealthDetail(detail, apiKey), keyless, httpStatus: res.status };
  }
  // One small response is all we need; free any body the caller will not read.
  try {
    Promise.resolve(res.body?.cancel?.()).catch(() => {});
  } catch {
    /* ignore */
  }
  return finish(latencyMs);
}
