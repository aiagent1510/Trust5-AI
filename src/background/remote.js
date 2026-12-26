// Remote chat channels: Telegram bot (long polling getUpdates) and Twilio
// texts (poll the message list). Every call returns plain data; the service
// worker owns storage and runs the agent. No token is ever placed in an error
// or result: the bot token is masked, Twilio credentials only go in the
// Authorization header for api.twilio.com.

import {
  REMOTE_SMS_TEXT_MAX,
  buildTelegramRequest,
  clampRemoteReply,
  maskTelegramToken,
  normalizeRemoteSettings,
  splitTelegramText,
  telegramBridgeConfigured,
  telegramConfigured,
  telegramTokenOk,
  remoteSmsConfigured,
} from "../common/remote.js";
import {
  SMS_TIMEOUT_MS,
  buildSmsRequest,
  normalizePhone,
  normalizeSmsSettings,
  phoneOk,
  smsConfigured,
} from "../common/sms.js";

const TELEGRAM_TIMEOUT_MS = 20_000;
const TELEGRAM_LONG_POLL_TIMEOUT_MS = 35_000;

async function telegramCall(token, method, payload, { fetchImpl = fetch, timeoutMs = TELEGRAM_TIMEOUT_MS } = {}) {
  const clean = String(token || "").trim();
  if (!telegramTokenOk(clean)) {
    return { ok: false, error: "The Telegram bot token does not look right. Copy it again from @BotFather." };
  }
  const req = buildTelegramRequest(clean, method, payload);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  let text = "";
  let json = null;
  try {
    res = await fetchImpl(req.url, { method: req.method, headers: req.headers, body: req.body, signal: ctrl.signal });
    text = await res.text();
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
  } catch (e) {
    clearTimeout(timer);
    if (e && e.name === "AbortError") return { ok: false, error: "Telegram did not answer in time. Try again." };
    return { ok: false, error: `Could not reach Telegram: ${maskTelegramToken(String(e?.message || e), clean).slice(0, 160)}` };
  }
  clearTimeout(timer);
  if (!res.ok || (json && json.ok === false)) {
    const status = res.status || 200;
    const desc = maskTelegramToken(String(json?.description || text || "").replace(/\s+/g, " "), clean).slice(0, 160);
    let hint = "";
    if (status === 401 || status === 404 || /unauthorized/i.test(desc)) hint = " Check the bot token from @BotFather.";
    else if (status === 409) hint = " Another check is running; try again in a few seconds.";
    else if (status === 400 && /chat not found/i.test(desc)) hint = " Send /start to your bot in Telegram first.";
    return { ok: false, status, error: `Telegram error ${status}: ${desc || "request failed"}.${hint}` };
  }
  return { ok: true, result: json?.result };
}

export async function telegramGetMe(token, deps = {}) {
  const out = await telegramCall(token, "getMe", undefined, deps);
  if (!out.ok) return out;
  return { ok: true, username: String(out.result?.username || "").slice(0, 64) };
}

// Find the chat ID for the "Find my chat ID" button. Uses the last update
// (offset -1) so queued messages are not consumed, and falls back to the chat
// the poller noticed while no chat ID was saved yet.
export async function findTelegramChatIds(token, state, deps = {}) {
  const clean = String(token || "").trim();
  if (!telegramTokenOk(clean)) {
    return { ok: false, error: "Paste the bot token from @BotFather first." };
  }
  const chats = [];
  const pending = String(state?.telegramPendingChatId || "");
  if (pending) chats.push({ id: pending, name: "" });
  const out = await telegramCall(clean, "getUpdates", { offset: -1, timeout: 0, allowed_updates: ["message"] }, deps);
  if (out.ok) {
    for (const u of Array.isArray(out.result) ? out.result : []) {
      const m = u && u.message;
      const id = m && m.chat && m.chat.id != null ? String(m.chat.id) : "";
      if (!id || chats.some((c) => c.id === id)) continue;
      const name = [m.from?.first_name, m.from?.last_name].filter(Boolean).join(" ").slice(0, 60);
      chats.push({ id, name });
    }
  } else if (!chats.length) {
    if (out.status === 409) {
      return { ok: false, error: "Telegram is busy checking for messages. Send a message to your bot, wait a few seconds, then press Find again." };
    }
    return out;
  }
  if (!chats.length) {
    return { ok: false, error: "No message from you found yet. Send any message to your bot in Telegram, then press Find again." };
  }
  return { ok: true, chats };
}

// Read new Telegram messages. Long poll: Telegram holds the request for up to
// `waitSeconds` and answers at once when a message arrives. `state` is updated
// in place (telegramOffset, telegramPendingChatId, lastError); the caller
// saves it when `changed` is true.
export async function pollTelegram(remote, state, deps = {}) {
  const r = normalizeRemoteSettings(remote);
  const token = r.telegramToken;
  if (!telegramBridgeConfigured(r)) return { ok: true, changed: false, messages: [] };
  const { fetchImpl = fetch, waitSeconds = 25, timeoutMs = TELEGRAM_LONG_POLL_TIMEOUT_MS } = deps;
  const before = `${state.telegramOffset || 0}|${state.telegramPendingChatId || ""}|${state.telegramUsername || ""}|${state.lastError || ""}`;
  const offset = Number.isFinite(Number(state.telegramOffset)) ? Number(state.telegramOffset) : 0;
  const out = await telegramCall(token, "getUpdates", { offset, timeout: waitSeconds, allowed_updates: ["message"] }, { fetchImpl, timeoutMs });
  if (!out.ok) {
    state.lastError = out.error;
    return { ok: false, changed: before !== `${state.telegramOffset || 0}|${state.telegramPendingChatId || ""}|${state.telegramUsername || ""}|${state.lastError || ""}`, messages: [], error: out.error };
  }
  // Learn the bot's @name once so Settings can show it.
  if (!state.telegramUsername) {
    const me = await telegramGetMe(token, { fetchImpl, timeoutMs: 10_000 }).catch(() => null);
    if (me && me.ok && me.username) state.telegramUsername = me.username;
  }
  const updates = Array.isArray(out.result) ? out.result : [];
  const messages = [];
  for (const u of updates) {
    const id = Number(u && u.update_id);
    if (Number.isFinite(id)) state.telegramOffset = Math.max(Number(state.telegramOffset) || 0, id + 1);
    const m = u && u.message;
    if (!m || !m.chat) continue;
    const chatId = String(m.chat.id ?? "");
    const text = String(m.text ?? "").trim();
    if (!chatId || !text) continue;
    if (r.telegramChatId) {
      // Only the approved chat may command the agent; everything else is ignored.
      if (chatId === r.telegramChatId) {
        const fromName = [m.from?.first_name, m.from?.last_name].filter(Boolean).join(" ").slice(0, 60);
        messages.push({ chatId, text: text.slice(0, 2000), fromName });
      }
    } else {
      // No chat ID saved yet: remember who wrote, so Find can offer it. The
      // agent is never started from an unapproved chat.
      state.telegramPendingChatId = chatId;
    }
  }
  state.lastError = "";
  const after = `${state.telegramOffset || 0}|${state.telegramPendingChatId || ""}|${state.telegramUsername || ""}|${state.lastError || ""}`;
  return { ok: true, changed: before !== after || messages.length > 0, messages };
}

// Send a reply to the approved Telegram chat, split to fit the message limit.
export async function sendTelegramMessage(remote, text, deps = {}) {
  const r = normalizeRemoteSettings(remote);
  if (!telegramConfigured(r)) return { ok: false, error: "Telegram chat is not set up." };
  const chunks = splitTelegramText(String(text ?? "").trim() || "Done.");
  if (!chunks.length) chunks.push("Done.");
  for (const part of chunks) {
    const out = await telegramCall(r.telegramToken, "sendMessage", { chat_id: r.telegramChatId, text: part, disable_web_page_preview: true }, deps);
    if (!out.ok) return { ok: false, error: out.error };
  }
  return { ok: true, chunks: chunks.length };
}

function twilioDetail(json, text) {
  return String(json?.message || json?.detail || text || "").replace(/\s+/g, " ").slice(0, 160);
}

async function twilioCall(settings, method, path, form, { fetchImpl = fetch, timeoutMs = SMS_TIMEOUT_MS } = {}) {
  const req = buildSmsRequest(settings, method, path, form);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  let text = "";
  let json = null;
  try {
    res = await fetchImpl(req.url, { method: req.method, headers: req.headers, body: req.body, signal: ctrl.signal });
    text = await res.text();
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
  } catch (e) {
    clearTimeout(timer);
    if (e && e.name === "AbortError") return { ok: false, error: "Twilio did not answer in time. Try again." };
    return { ok: false, error: `Could not reach Twilio: ${String(e?.message || e).slice(0, 160)}` };
  }
  clearTimeout(timer);
  if (!res.ok) {
    let hint = "";
    if (res.status === 401) hint = " Check the Account SID and auth token in Settings.";
    else if (res.status === 400) hint = " Check the phone numbers use full international form, e.g. +15551234567.";
    else if (res.status === 404) hint = " Check the Account SID and the Twilio number in Settings.";
    return { ok: false, status: res.status, error: `Twilio error ${res.status}: ${twilioDetail(json, text)}.${hint}` };
  }
  return { ok: true, json: json ?? {} };
}

// Read new inbound texts from the owner's mobile to the Twilio number. `state`
// is updated in place (smsSeen, lastSmsPollAt); the caller saves when
// `changed` is true.
export async function pollSms(remote, sms, state, deps = {}) {
  const r = normalizeRemoteSettings(remote);
  const s = normalizeSmsSettings(sms);
  if (!(r.enabled && r.smsEnabled)) return { ok: true, changed: false, messages: [] };
  if (!smsConfigured(s)) return { ok: false, changed: false, messages: [], error: "Text messages are not set up (Twilio details in Settings)." };
  if (!phoneOk(r.smsAllowFrom)) return { ok: false, changed: false, messages: [], error: "Your mobile number for remote texts is not set." };
  const allowFrom = normalizePhone(r.smsAllowFrom);
  const prevPoll = Number(state.lastSmsPollAt) || 0;
  state.lastSmsPollAt = Date.now();
  const qs = new URLSearchParams({ To: s.fromNumber, From: allowFrom, PageSize: "10" });
  const out = await twilioCall(s, "GET", `/Messages.json?${qs.toString()}`, undefined, deps);
  if (!out.ok) {
    state.lastError = out.error;
    return { ok: false, changed: prevPoll !== state.lastSmsPollAt, messages: [], error: out.error };
  }
  const seenList = Array.isArray(state.smsSeen) ? state.smsSeen.map(String) : [];
  const seen = new Set(seenList);
  const raw = Array.isArray(out.json?.messages) ? out.json.messages : [];
  const messages = [];
  let newSid = false;
  for (const m of raw) {
    const sid = String(m?.sid || "").trim();
    if (!sid || seen.has(sid)) continue;
    seen.add(sid);
    newSid = true;
    const direction = String(m?.direction || "");
    if (!/^inbound/i.test(direction)) continue;
    if (normalizePhone(m?.from || "") !== allowFrom) continue;
    const text = String(m?.body || "").replace(/\s+/g, " ").trim().slice(0, 1000);
    if (!text) continue;
    messages.push({ sid, from: allowFrom, text, at: String(m?.date_sent || m?.date_created || "") });
  }
  if (newSid) state.smsSeen = [...seen].slice(-50);
  // Twilio lists newest first; answer the oldest unseen text first.
  messages.sort((a, b) => String(a.at || "").localeCompare(String(b.at || "")));
  state.lastError = "";
  return { ok: true, changed: newSid || prevPoll !== state.lastSmsPollAt, messages };
}

// Send a text reply to the owner's mobile from the Twilio number.
export async function sendSmsReply(sms, remote, text, deps = {}) {
  const s = normalizeSmsSettings(sms);
  const r = normalizeRemoteSettings(remote);
  if (!smsConfigured(s) || !phoneOk(r.smsAllowFrom)) {
    return { ok: false, error: "Text replies are not set up." };
  }
  const body = clampRemoteReply(String(text ?? "").trim() || "Done.", REMOTE_SMS_TEXT_MAX);
  const out = await twilioCall(s, "POST", "/Messages.json", { From: s.fromNumber, To: normalizePhone(r.smsAllowFrom), Body: body }, deps);
  if (!out.ok) return out;
  return { ok: true, sid: String(out.json?.sid || "") };
}
