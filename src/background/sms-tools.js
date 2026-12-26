// Twilio text-message tools: list texts sent to the agent's Twilio number
// (to read verification codes) and send a text. Every call returns
// { ok, text, ... } for the model, or { ok:false, error }.
// The Account SID and auth token are only placed in the Authorization header.

import {
  SMS_BODY_MAX,
  SMS_TIMEOUT_MS,
  buildSmsRequest,
  clampSmsLimit,
  formatSmsList,
  normalizePhone,
  normalizeSmsMessage,
  phoneOk,
  smsConfigured,
} from "../common/sms.js";

async function callApi(settings, method, path, form, { timeoutMs = SMS_TIMEOUT_MS } = {}) {
  const req = buildSmsRequest(settings, method, path, form);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  let text = "";
  let json = null;
  try {
    res = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body, signal: ctrl.signal });
    text = await res.text();
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
  } catch (e) {
    clearTimeout(timer);
    if (e && e.name === "AbortError") return { ok: false, error: "Twilio did not answer in time. Try again." };
    return { ok: false, error: `Could not reach Twilio: ${String(e?.message || e).slice(0, 200)}` };
  }
  clearTimeout(timer);
  if (!res.ok) {
    const detail = String(json?.message || json?.detail || text || `HTTP ${res.status}`).replace(/\s+/g, " ").slice(0, 200);
    let hint = "";
    if (res.status === 401) hint = " Check the Account SID and auth token in Settings.";
    else if (res.status === 400) hint = " Check the phone numbers use full international form, e.g. +15551234567.";
    else if (res.status === 404) hint = " Check the Account SID and the Twilio number in Settings.";
    return { ok: false, status: res.status, error: `Twilio error ${res.status}: ${detail}.${hint}` };
  }
  return { ok: true, json: json ?? {} };
}

export async function executeSmsTool(name, args = {}, settings) {
  if (!smsConfigured(settings)) {
    return { ok: false, error: "Text messages are not set up. Switch them on and add your Twilio Account SID, auth token and phone number in Settings." };
  }
  const a = args && typeof args === "object" ? args : {};
  const from = normalizePhone(settings.fromNumber);

  switch (name) {
    case "sms_list": {
      const qs = new URLSearchParams();
      qs.set("To", from);
      qs.set("PageSize", String(clampSmsLimit(a.limit)));
      if (a.from) {
        const f = normalizePhone(a.from);
        if (!phoneOk(f)) return { ok: false, error: "Give 'from' as a full phone number, e.g. +15551234567." };
        qs.set("From", f);
      }
      const out = await callApi(settings, "GET", `/Messages.json?${qs.toString()}`);
      if (!out.ok) return out;
      const raw = Array.isArray(out.json?.messages) ? out.json.messages : [];
      const messages = raw.map(normalizeSmsMessage).filter((m) => m.id || m.text);
      return { ok: true, from, messages, text: `Texts for ${from}:\n\n${formatSmsList(messages)}` };
    }
    case "sms_send": {
      const to = normalizePhone(a.to);
      if (!phoneOk(to)) return { ok: false, error: "Give the recipient as a full phone number, e.g. +15551234567." };
      const body = String(a.text || "").trim().slice(0, SMS_BODY_MAX).toWellFormed();
      if (!body) return { ok: false, error: "Give the message text to send." };
      const out = await callApi(settings, "POST", "/Messages.json", { From: from, To: to, Body: body });
      if (!out.ok) return out;
      const sid = out.json?.sid || "";
      return {
        ok: true,
        sid,
        to,
        from,
        text: `Text sent from ${from} to ${to}${sid ? ` (id ${sid})` : ""}. Sending a text costs money on Twilio.`,
      };
    }
    default:
      return { ok: false, error: `Unknown text tool: ${name}` };
  }
}
