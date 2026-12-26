// Text messages through Twilio: settings shape, request builder, phone cleanup
// and message normalization. Pure (no chrome APIs) so the options page and the
// background worker share one definition.
//
// Incoming texts are read from the Twilio Messages list (filter To = the
// Twilio number), so no webhook or server is needed: the agent polls the list
// with sms_list. The Account SID and auth token stay in chrome.storage.local
// and go only to api.twilio.com.

export const TWILIO_API_BASE = "https://api.twilio.com/2010-04-01";
export const TWILIO_CONSOLE_URL = "https://console.twilio.com";
export const SMS_TIMEOUT_MS = 20_000;
export const SMS_LIST_MAX = 20;
export const SMS_BODY_MAX = 1000;

export function normalizePhone(value) {
  let s = String(value || "").trim();
  if (!s) return "";
  s = s.replace(/[\s().-]+/g, "");
  if (s.startsWith("00")) s = "+" + s.slice(2);
  return s;
}

export function phoneOk(value) {
  return /^\+[1-9]\d{6,14}$/.test(normalizePhone(value));
}

export function normalizeSmsSettings(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  return {
    enabled: r.enabled === true,
    accountSid: String(r.accountSid || "").trim().slice(0, 80),
    authToken: String(r.authToken || "").trim().slice(0, 200),
    fromNumber: normalizePhone(r.fromNumber).slice(0, 20),
  };
}

export function smsConfigured(raw) {
  const s = normalizeSmsSettings(raw);
  return s.enabled && !!s.accountSid && !!s.authToken && phoneOk(s.fromNumber);
}

// UTF-8 safe base64, so odd characters pasted into Settings cannot make
// btoa throw. ASCII SIDs and tokens encode exactly as btoa would.
function toBase64(text) {
  const bytes = new TextEncoder().encode(String(text));
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

// Twilio wants Basic auth: base64(AccountSid:AuthToken).
export function smsAuthHeader(settings) {
  const s = normalizeSmsSettings(settings);
  return "Basic " + toBase64(`${s.accountSid}:${s.authToken}`);
}

// `path` starts with "/" under the account, e.g. "/Messages.json".
export function buildSmsRequest(settings, method, path, form) {
  const s = normalizeSmsSettings(settings);
  const headers = {
    Authorization: smsAuthHeader(s),
    Accept: "application/json",
  };
  const out = {
    url: `${TWILIO_API_BASE}/Accounts/${encodeURIComponent(s.accountSid)}${path}`,
    method,
    headers,
  };
  if (form) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    out.body = new URLSearchParams(form).toString();
  }
  return out;
}

export function clampSmsLimit(n) {
  const v = Number.parseInt(n, 10);
  if (!Number.isFinite(v)) return 10;
  return Math.min(SMS_LIST_MAX, Math.max(1, v));
}

export function normalizeSmsMessage(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  return {
    id: String(r.sid || r.id || "").trim().slice(0, 80),
    from: normalizePhone(r.from || ""),
    to: normalizePhone(r.to || ""),
    text: String(r.body || "").replace(/\s+/g, " ").trim().slice(0, SMS_BODY_MAX),
    at: String(r.date_sent || r.date_created || "").trim().slice(0, 40),
    direction: String(r.direction || "").trim().slice(0, 20),
  };
}

export function formatSmsList(messages) {
  if (!Array.isArray(messages) || !messages.length) {
    return "No text messages found for the agent's number yet. A code can take a few seconds to arrive; wait, then call sms_list again.";
  }
  return messages
    .map((m, i) => {
      const who = m.direction === "outbound-api" || m.direction === "outbound" ? `To: ${m.to}` : `From: ${m.from}`;
      return `${i + 1}. ${who}${m.at ? ` | ${m.at}` : ""}\n   ${m.text || "(empty message)"}`;
    })
    .join("\n\n");
}
