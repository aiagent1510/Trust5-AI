// Turn raw provider error text into a short message a user can act on.
// Pure logic, no browser APIs, so it runs in tests and in the extension.

function parseBody(raw) {
  const start = raw.indexOf("{");
  if (start === -1) return null;
  try {
    return JSON.parse(raw.slice(start));
  } catch {
    return null;
  }
}

function resetText(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  return ` The free limit resets at ${d.toLocaleString()}.`;
}

// Keep this function idempotent: an already friendly message is returned as is.
export function friendlyProviderError(message) {
  const raw = String(message || "").trim();
  if (!raw) return raw;
  if (/OpenRouter free daily limit reached/i.test(raw)) return raw;

  const body = parseBody(raw);
  const inner =
    (body && typeof body.error === "object" && body.error && typeof body.error.message === "string" && body.error.message) ||
    (body && typeof body.message === "string" && body.message) ||
    (body && typeof body.error === "string" && body.error) ||
    "";

  // OpenRouter's free-model daily cap (HTTP 429, limit_source
  // "openrouter_free_tier_daily"). The reset time is in the response headers.
  if (/free-models-per-day|openrouter_free_tier_daily/i.test(inner + " " + raw)) {
    const headers = body?.error?.metadata?.headers || body?.metadata?.headers || {};
    const reset = Number(headers["X-RateLimit-Reset"] ?? headers["x-ratelimit-reset"]);
    const limit = Number(headers["X-RateLimit-Limit"] ?? headers["x-ratelimit-limit"]);
    const cap = Number.isFinite(limit) && limit > 0 ? ` (${limit} free model requests per day)` : "";
    return (
      `OpenRouter free daily limit reached${cap}.` +
      resetText(reset) +
      " To continue now: add credits in OpenRouter, or add another Free mode provider in Settings → Free mode and switch to it in Settings → Providers."
    );
  }

  // Any other JSON error body: show the provider's own message, not raw JSON.
  if (inner) return inner.slice(0, 300);

  return raw.slice(0, 300);
}
