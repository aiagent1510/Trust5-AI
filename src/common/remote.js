// Remote chat: talk to Trust5 from Telegram or by text message while away
// from the PC. Pure (no chrome APIs) so the options page, the background
// worker and the tests share one definition.
//
// The bridge polls Telegram's getUpdates and the Twilio message list, so no
// public web server or webhook is needed. Only the one approved Telegram chat
// and the one approved phone number may command the agent. The bot token stays
// in chrome.storage.local and goes only to api.telegram.org.

import { normalizePhone, phoneOk, smsConfigured } from "./sms.js";

export const REMOTE_STATE_KEY = "trust5.remoteState.v1";
export const REMOTE_ALARM = "trust5:remote";
export const TELEGRAM_API_BASE = "https://api.telegram.org";
export const TELEGRAM_TEXT_MAX = 4000;
export const REMOTE_SMS_TEXT_MAX = 900; // keep a reply to a few SMS segments (SMS_BODY_MAX is 1000)
export const REMOTE_STEPS_MAX = 12;

export function normalizeChatId(value) {
  const s = String(value ?? "").trim();
  return /^-?\d{4,20}$/.test(s) ? s : "";
}

export function normalizeRemoteSettings(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  return {
    enabled: r.enabled === true,
    telegramEnabled: r.telegramEnabled === true,
    telegramToken: String(r.telegramToken || "").trim().slice(0, 120),
    telegramChatId: normalizeChatId(r.telegramChatId),
    smsEnabled: r.smsEnabled === true,
    smsAllowFrom: normalizePhone(r.smsAllowFrom).slice(0, 20),
  };
}

// A bot token from @BotFather looks like "123456789:AAH...": digits, a colon,
// then a long run of URL-safe characters.
export function telegramTokenOk(token) {
  return /^\d{6,12}:[A-Za-z0-9_-]{25,}$/.test(String(token || "").trim());
}

// Polling starts as soon as the switch is on and a token is saved, even
// before the chat ID is set: that is how the bot notice ("send a message to
// your bot") finds the user's chat ID for the Find button.
export function telegramBridgeConfigured(remote) {
  const s = normalizeRemoteSettings(remote);
  return s.enabled && s.telegramEnabled && telegramTokenOk(s.telegramToken);
}

export function telegramConfigured(remote) {
  const s = normalizeRemoteSettings(remote);
  return telegramBridgeConfigured(s) && !!s.telegramChatId;
}

// Text replies reuse the Twilio details from the Text messages settings, plus
// the owner's own mobile number as the allowlist.
export function remoteSmsConfigured(remote, sms) {
  const s = normalizeRemoteSettings(remote);
  return s.enabled && s.smsEnabled && smsConfigured(sms) && phoneOk(s.smsAllowFrom);
}

export function remoteConfigured(remote, sms) {
  return telegramBridgeConfigured(remote) || remoteSmsConfigured(remote, sms);
}

// The bot token sits in the API URL, so it can show up in network errors and
// echoed response text. Mask the whole token and its secret half. The URL is
// only ever built at call time and never returned in an error.
export function maskTelegramToken(text, token) {
  let out = String(text || "");
  const t = String(token || "").trim();
  if (!t) return out;
  out = out.split(t).join("[bot-token]");
  const colon = t.indexOf(":");
  const secret = colon >= 0 ? t.slice(colon + 1) : "";
  if (secret.length >= 8) out = out.split(secret).join("[bot-token]");
  return out;
}

// Telegram request as data: { url, method, headers, body }. The token is in
// the URL path, as Telegram requires.
export function buildTelegramRequest(token, method, payload) {
  const cleanMethod = String(method || "").replace(/[^A-Za-z]/g, "");
  const url = `${TELEGRAM_API_BASE}/bot${String(token || "").trim()}/${cleanMethod}`;
  if (payload === undefined) return { url, method: "GET", headers: {} };
  return {
    url,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  };
}

// "/start", "/start@MyBot", "/help me" -> { isCommand, cmd, rest }.
export function parseTelegramCommand(text) {
  const t = String(text || "").trim();
  const m = /^\/([A-Za-z0-9_]{1,32})(?:@[A-Za-z0-9_]{1,64})?(?:\s+([\s\S]*))?$/.exec(t);
  if (!m) return { isCommand: false, cmd: "", rest: t };
  return { isCommand: true, cmd: m[1].toLowerCase(), rest: String(m[2] || "").trim() };
}

// Long replies are split so each Telegram message stays under the Bot API's
// 4096-character limit (with a small margin).
export function splitTelegramText(text, max = TELEGRAM_TEXT_MAX) {
  let rest = String(text ?? "").toWellFormed().trim();
  if (!rest) return [];
  const out = [];
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    if (cut < Math.floor(max * 0.5)) cut = rest.lastIndexOf(" ", max);
    if (cut < Math.floor(max * 0.5)) cut = max;
    out.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) out.push(rest);
  return out;
}

// A text reply must fit a few SMS segments; cut cleanly at a word when there
// is one near the end.
export function clampRemoteReply(text, max = REMOTE_SMS_TEXT_MAX) {
  const t = String(text ?? "").trim().toWellFormed();
  if (t.length <= max) return t;
  const room = Math.max(1, max - 1); // leave one character for the ellipsis
  let cut = t.lastIndexOf(" ", room);
  if (cut < Math.floor(room * 0.6)) cut = room;
  return (t.slice(0, cut).trimEnd() + "…").toWellFormed();
}

