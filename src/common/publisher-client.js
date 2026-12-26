// Network calls for the Publishing page: n8n webhooks and the Postiz Public
// API. fetchImpl and timeoutMs are injectable so unit tests need no server.

import { normalizeHttpUrl, parsePostizIntegrations, parsePostizPosts } from "./publisher.js";

export class PublisherHttpError extends Error {
  constructor(message, status = 0, detail = "") {
    super(message);
    this.name = "PublisherHttpError";
    this.status = status;
    this.detail = detail;
  }
}

/** Plain error text from a Postiz (or n8n) error response body. */
export function apiErrorMessage(status, bodyText) {
  const text = String(bodyText || "").trim();
  if (text) {
    try {
      const data = JSON.parse(text);
      const pick = (v) => {
        if (!v) return "";
        if (typeof v === "string") return v;
        if (typeof v.message === "string") return v.message;
        if (Array.isArray(v)) return v.map((x) => (typeof x === "string" ? x : x?.message || "")).filter(Boolean).join("; ");
        return "";
      };
      const msg = pick(data.message) || pick(data.error) || pick(data.errors) || (typeof data === "string" ? data : "");
      if (msg) return clip(msg, 400);
    } catch {
      // Not JSON: fall back to the raw text below.
    }
    if (!/^<!doctype|^<html/i.test(text)) return clip(text, 400);
  }
  if (status === 401) return "Postiz rejected the API key. Check the key in Postiz Settings.";
  if (status === 403) return "Postiz refused this request for this API key.";
  if (status === 404) return "Postiz did not find that address. Check the Postiz URL.";
  if (status === 429) return "Postiz rate limit reached. Wait a little and try again.";
  if (status >= 500) return `Postiz had a server error (${status}). Try again later.`;
  return `Postiz request failed${status ? ` (HTTP ${status})` : ""}.`;
}

function clip(text, max) {
  const s = String(text || "");
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

async function readText(res) {
  if (res && typeof res.text === "function") return res.text().catch(() => "");
  return "";
}

/**
 * One Postiz Public API call. url is the full endpoint, for example
 * https://host/api/public/v1/integrations. Auth is the raw API key.
 */
export async function postizRequest(apiKey, url, { method = "GET", body = null, fetchImpl = globalThis.fetch, timeoutMs = 20_000 } = {}) {
  const key = String(apiKey || "").trim();
  if (!key) throw new PublisherHttpError("Add your Postiz API key in the settings above.", 0);
  if (typeof fetchImpl !== "function") throw new PublisherHttpError("This browser cannot make network requests.", 0);
  const headers = { Authorization: key };
  if (body != null) headers["Content-Type"] = "application/json";
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  let res;
  try {
    res = await fetchImpl(url, {
      method,
      headers,
      body: body != null ? JSON.stringify(body) : undefined,
      signal: ctrl ? ctrl.signal : undefined,
      cache: "no-store",
    });
  } catch (e) {
    if (timer) clearTimeout(timer);
    if (e?.name === "AbortError") {
      throw new PublisherHttpError("Postiz did not answer in time. Check that the server is running.", 0);
    }
    throw new PublisherHttpError("Could not reach Postiz. Check the URL and that the server is running.", 0, String(e?.message || e));
  }
  if (timer) clearTimeout(timer);
  const text = await readText(res);
  const status = Number(res?.status) || 0;
  if (!res || !res.ok) {
    throw new PublisherHttpError(apiErrorMessage(status, text), status, clip(text, 500));
  }
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new PublisherHttpError("Postiz returned an answer that is not JSON. Check that the URL points to Postiz.", status);
  }
}

export async function fetchPostizChannels(apiKey, integrationsUrl, opts = {}) {
  return parsePostizIntegrations(await postizRequest(apiKey, integrationsUrl, { ...opts, method: "GET" }));
}

export async function fetchPostizPosts(apiKey, postsUrl, opts = {}) {
  return parsePostizPosts(await postizRequest(apiKey, postsUrl, { ...opts, method: "GET" }));
}

export async function createPostizDraft(apiKey, createUrl, payload, opts = {}) {
  return postizRequest(apiKey, createUrl, { ...opts, method: "POST", body: payload });
}

export async function changePostizPostStatus(apiKey, statusUrl, status, opts = {}) {
  const payload = { status };
  return postizRequest(apiKey, statusUrl, { ...opts, method: "PUT", body: payload });
}

/**
 * Send one JSON POST to an n8n webhook. Any 2xx answer counts as done.
 * Returns { ok, status, data, text }.
 */
export async function triggerN8nWebhook(rawUrl, payload = {}, { fetchImpl = globalThis.fetch, timeoutMs = 20_000, label = "n8n webhook URL" } = {}) {
  const check = normalizeHttpUrl(rawUrl, label);
  if (!check.ok) throw new PublisherHttpError(check.error, 0);
  if (typeof fetchImpl !== "function") throw new PublisherHttpError("This browser cannot make network requests.", 0);
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  let res;
  try {
    res = await fetchImpl(check.url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: ctrl ? ctrl.signal : undefined,
      cache: "no-store",
    });
  } catch (e) {
    if (timer) clearTimeout(timer);
    if (e?.name === "AbortError") {
      throw new PublisherHttpError("n8n did not answer in time. Check that the server is running.", 0);
    }
    throw new PublisherHttpError("Could not reach n8n. Check the webhook URL and that the server is running.", 0, String(e?.message || e));
  }
  if (timer) clearTimeout(timer);
  const text = await readText(res);
  const status = Number(res?.status) || 0;
  if (!res || !res.ok) {
    const fallback = status === 404
      ? "n8n answered 404. Check the webhook URL and that the workflow is active."
      : `n8n request failed${status ? ` (HTTP ${status})` : ""}.`;
    let msg = apiErrorMessage(status, text);
    // apiErrorMessage names Postiz in its fallback lines; n8n needs its own.
    if (!text || /^<!doctype|^<html/i.test(text.trim()) || /^Postiz /.test(msg)) msg = fallback;
    throw new PublisherHttpError(msg, status, clip(text, 500));
  }
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  return { ok: true, status, data, text: clip(text, 500) };
}
