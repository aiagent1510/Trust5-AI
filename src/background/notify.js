// notify_user: send a short message to the user through their webhook
// (Slack, Discord or any endpoint that takes {"text": ...}). Returns
// { ok, text } for the model, or { ok:false, error }.

import { NOTIFY_TIMEOUT_MS, buildNotifyRequest, clampNotifyText, notifyConfigured } from "../common/notify.js";

// The webhook URL is a secret. If a server echoes it (or a long part of its
// path) in an error body, mask it before the text goes to the model or chat.
export function maskWebhook(text, url) {
  let out = String(text || "").split(String(url || "")).join("[webhook]");
  try {
    const u = new URL(url);
    for (const seg of u.pathname.split("/")) {
      if (seg.length >= 6) out = out.split(seg).join("[webhook]");
    }
  } catch {
    /* not a URL: nothing more to mask */
  }
  return out;
}

export async function executeNotifyTool(name, args = {}, settings) {
  if (name !== "notify_user") return { ok: false, error: `Unknown notification tool: ${name}` };
  if (!notifyConfigured(settings)) {
    return { ok: false, error: "Notifications are not set up. Switch them on and add a webhook URL in Settings." };
  }
  const message = clampNotifyText(args?.message);
  if (!message) return { ok: false, error: "Give a short message to send to the user." };
  const req = buildNotifyRequest(settings, message);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), NOTIFY_TIMEOUT_MS);
  let res;
  try {
    res = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body, signal: ctrl.signal });
  } catch (e) {
    clearTimeout(timer);
    if (e && e.name === "AbortError") return { ok: false, error: "The webhook did not answer in time." };
    const detail = String(e?.message || e).slice(0, 80);
    return { ok: false, error: `Could not reach the webhook (${detail}). Check the URL in Settings and that this PC is online.` };
  }
  clearTimeout(timer);
  if (!res.ok) {
    let detail = "";
    try {
      detail = maskWebhook(String((await res.text()).slice(0, 160)).replace(/\s+/g, " "), req.url);
    } catch {
      /* no body */
    }
    return { ok: false, status: res.status, error: `The webhook refused the message (HTTP ${res.status})${detail ? `: ${detail}` : ""}. Check the webhook URL in Settings.` };
  }
  return { ok: true, text: "Message sent to the user's webhook.", sent: message };
}
