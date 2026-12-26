// Kaggle · Qwen3.8-27B Vision Abliterated: a temporary OpenAI-compatible
// endpoint that runs in a Kaggle notebook behind an ngrok or cloudflared
// tunnel. The tunnel address and the temporary API key are typed by the user
// and are never hard-coded. Pure logic, no browser APIs.

export const KAGGLE_CATALOG_ID = "kaggle-qwen";
export const KAGGLE_PROVIDER_NAME = "Kaggle · Qwen3.8-27B Vision Abliterated";
export const KAGGLE_MODEL_LABEL = "Qwen3.8-27B Vision Abliterated — 13 GB quantized";
export const KAGGLE_DEFAULT_MODEL = "qwen3.8-27b-abliterated";

const EXPIRED_MESSAGE =
  "The Kaggle tunnel is offline or its address expired. Start the Kaggle notebook again, then paste the new HTTPS tunnel address that ends in /v1.";
const UNAVAILABLE_MESSAGE =
  "The Kaggle server is not available right now. The Kaggle session may have stopped. Start the notebook again and try again.";
const MODEL_MISSING_MESSAGE =
  "The Kaggle server is running, but the model was not found. Check the model name (qwen3.8-27b-abliterated).";
const AUTH_MESSAGE =
  "The Kaggle server rejected the API key. Check the temporary API key in the notebook and in Trust5.";
const KEY_MISSING_MESSAGE =
  "The Kaggle server needs an API key. Paste the temporary API key from the Kaggle notebook.";

/** True when this provider card is the Kaggle Qwen profile. */
export function isKaggleProvider(provider) {
  if (!provider || typeof provider !== "object") return false;
  if (provider.catalogId === KAGGLE_CATALOG_ID || provider.id === KAGGLE_CATALOG_ID || provider.presetId === KAGGLE_CATALOG_ID) {
    return true;
  }
  return /kaggle\s*[·-]?\s*qwen|qwen\s*[·-]?\s*kaggle/i.test(String(provider.name || ""));
}

/**
 * Validate the user-entered Kaggle tunnel URL. It must be a public HTTPS URL
 * that ends in /v1, with no embedded credentials, query or fragment.
 */
export function validateKaggleEndpoint(raw) {
  const value = String(raw || "").trim();
  if (!value) {
    return { ok: false, error: "Enter the Kaggle tunnel URL. It must be an HTTPS address that ends in /v1." };
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, error: "The Kaggle tunnel URL is not a valid URL. Use the HTTPS tunnel address that ends in /v1." };
  }
  if (url.username || url.password) {
    return { ok: false, error: "The Kaggle tunnel URL must not contain a username or password." };
  }
  if (url.protocol !== "https:") {
    return { ok: false, error: "The Kaggle tunnel URL must use HTTPS and end in /v1." };
  }
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]") {
    return { ok: false, error: "Use the public HTTPS tunnel address from Kaggle, not a local address." };
  }
  const path = url.pathname.replace(/\/+$/, "");
  if (!/\/v1$/.test(path)) {
    return { ok: false, error: "The Kaggle tunnel URL must end in /v1. Copy the full ngrok or cloudflared address and add /v1." };
  }
  if (url.search || url.hash) {
    return { ok: false, error: "The Kaggle tunnel URL must not contain a query string or # fragment." };
  }
  return { ok: true, baseUrl: `${url.origin}${path}` };
}

/** Read the API key from provider.apiKey or the first key in provider.keys. */
export function kaggleKeyOf(provider) {
  if (!provider || typeof provider !== "object") return "";
  const direct = String(provider.apiKey || "").trim();
  if (direct) return direct;
  for (const entry of Array.isArray(provider.keys) ? provider.keys : []) {
    const value = String(entry && typeof entry === "object" ? entry.value || "" : entry || "").trim();
    if (value) return value;
  }
  return "";
}

/** Validate a Kaggle provider profile. Returns every problem as plain English. */
export function validateKaggleProfile(provider) {
  const errors = [];
  const endpoint = validateKaggleEndpoint(provider && provider.baseUrl);
  if (!endpoint.ok) errors.push(endpoint.error);
  if (!String((provider && provider.model) || "").trim()) errors.push("Enter the model name for the Kaggle profile.");
  if (!kaggleKeyOf(provider)) errors.push(KEY_MISSING_MESSAGE);
  return { ok: errors.length === 0, errors, error: errors[0] || null };
}

/**
 * Turn a Kaggle failure (HTTP status, network message or response body) into a
 * clear message. Returns null when the input does not look like a Kaggle error.
 */
export function kaggleErrorMessage({ status = 0, message = "", body = "" } = {}) {
  const code = Number(status) || 0;
  const msg = String(message || "");
  const raw = String(body || "");
  const combined = `${msg} ${raw}`;

  if (
    /<\s*html|err[_-]?ngrok|ngrok.*(?:offline|expired|not found)|cloudflared.*(?:offline|expired|not found)|tunnel.*(?:expired|offline|not found)|(?:endpoint|tunnel|host).*(?:offline|expired)/i.test(
      combined,
    )
  ) {
    return EXPIRED_MESSAGE;
  }
  if (/model.{0,40}(?:not found|does not exist|is missing)|no such model|unknown model|model_not_found/i.test(combined)) {
    return MODEL_MISSING_MESSAGE;
  }
  if (code === 401 || code === 403) return AUTH_MESSAGE;
  if (code === 404) {
    return "The Kaggle server answered 404. Check that the tunnel address ends in /v1 and that the model name is qwen3.8-27b-abliterated.";
  }
  if (code >= 500) return UNAVAILABLE_MESSAGE;
  if (
    code === 0 &&
    /failed to fetch|networkerror|load failed|fetch failed|econnrefused|connection refused|err_connection_refused|enotfound|err_name_not_resolved|network request failed|offline|socket|timed? ?out|timeout|abort/i.test(combined)
  ) {
    return "Cannot reach the Kaggle server. The Kaggle session may have stopped or its tunnel address expired. Start the notebook again and paste the new HTTPS tunnel address.";
  }
  if (code === 0 && /^\s*$/.test(msg) && /^\s*$/.test(raw)) return null;
  return null;
}

/** Raised-by-request message for a Kaggle profile, or null for other providers. */
export function kaggleErrorFor(provider, error) {
  if (!isKaggleProvider(provider)) return null;
  const status = Number(error && (error.status ?? error.statusCode)) || 0;
  const message = String((error && error.message) || error || "");
  return kaggleErrorMessage({ status, message });
}
