// User notifications: a single webhook URL (Slack, Discord or any endpoint that
// accepts {"text": "..."} or {"content": "..."}). Pure (no chrome APIs) so the
// options page and the background worker share one definition. The webhook URL
// is a secret (it can post to the user's channel), so it stays in
// chrome.storage.local and only goes to that exact URL.

export const NOTIFY_TIMEOUT_MS = 15_000;
export const NOTIFY_TEXT_MAX = 1500;

export function normalizeNotifySettings(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  return {
    enabled: r.enabled === true,
    webhookUrl: String(r.webhookUrl || "").trim().slice(0, 500),
  };
}

// https only, except http on the local machine for local relays.
export function webhookUrlOk(url) {
  try {
    const u = new URL(String(url || "").trim());
    if (u.protocol === "https:") return true;
    if (u.protocol === "http:" && /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(u.hostname)) return true;
    return false;
  } catch {
    return false;
  }
}

export function notifyConfigured(raw) {
  const s = normalizeNotifySettings(raw);
  return s.enabled && webhookUrlOk(s.webhookUrl);
}

// Page or model text can carry chat pings. Neutralize Slack (<!channel>) and
// Discord (@everyone) mention tokens so one message cannot ping a whole channel.
function neutralizeMentions(text) {
  return text
    .replace(/<!(channel|here|everyone|all)(\|[^>]*)?>/gi, "[$1]")
    .replace(/<@[!&]?[A-Za-z0-9_-]+(\|[^>]*)?>/g, "[mention]")
    .replace(/(^|[^\w])@(everyone|here)\b/gi, "$1@\u200b$2");
}

export function clampNotifyText(text) {
  let t = neutralizeMentions(String(text || "").trim().toWellFormed());
  if (t.length <= NOTIFY_TEXT_MAX) return t;
  t = neutralizeMentions(t.slice(0, NOTIFY_TEXT_MAX - 1));
  return (t + "…").toWellFormed();
}

// The request for the webhook, as data: { url, method, headers, body }.
// Discord webhooks use "content"; Slack and most others use "text".
export function buildNotifyRequest(settings, message) {
  const s = normalizeNotifySettings(settings);
  const text = clampNotifyText(message);
  const host = new URL(s.webhookUrl).hostname.toLowerCase();
  const isDiscord = /(^|\.)discord(app)?\.com$/.test(host);
  const payload = isDiscord
    ? { content: text, allowed_mentions: { parse: [] } }
    : { text };
  return {
    url: s.webhookUrl,
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(payload),
  };
}
