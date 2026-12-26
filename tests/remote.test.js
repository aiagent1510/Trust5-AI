// Remote chat: Telegram bot polling/sending and Twilio text replies, plus the
// pure helpers and the Settings controls. All HTTP goes to a fake fetch.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  REMOTE_SMS_TEXT_MAX,
  REMOTE_STATE_KEY,
  TELEGRAM_TEXT_MAX,
  buildTelegramRequest,
  clampRemoteReply,
  maskTelegramToken,
  normalizeChatId,
  normalizeRemoteSettings,
  parseTelegramCommand,
  remoteConfigured,
  remoteSmsConfigured,
  splitTelegramText,
  telegramConfigured,
  telegramTokenOk,
} from "../src/common/remote.js";
import {
  findTelegramChatIds,
  pollSms,
  pollTelegram,
  sendSmsReply,
  sendTelegramMessage,
  telegramGetMe,
} from "../src/background/remote.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TOKEN = "123456789:AAH_fake_bot_token_for_unit_tests_12345";
const REMOTE = { enabled: true, telegramEnabled: true, telegramToken: TOKEN, telegramChatId: "5550001", smsEnabled: false, smsAllowFrom: "" };
const SMS = { enabled: true, accountSid: "AC" + "1234567890abcdef1234567890abcdef", authToken: "tw_secret_token", fromNumber: "+15550001111" };
const REMOTE_SMS = { enabled: true, telegramEnabled: false, telegramToken: "", telegramChatId: "", smsEnabled: true, smsAllowFrom: "+1 555 999 8888" };

function mockFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    let body = opts.body;
    let json = body;
    try {
      if (opts.body && opts.headers && String(opts.headers["Content-Type"] || "").includes("json")) json = JSON.parse(opts.body);
    } catch {
      json = body;
    }
    const call = { url: String(url), method: opts.method || "GET", headers: opts.headers || {}, body: json, rawBody: opts.body };
    calls.push(call);
    const out = handler(call) || {};
    const status = out.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => (out.raw !== undefined ? String(out.raw) : JSON.stringify(out.json ?? {})),
    };
  };
  return { calls, fetchImpl };
}

// ------------------------------------------------------------- pure helpers

test("remote settings gate Telegram and text replies behind switches and valid details", () => {
  assert.equal(telegramTokenOk(TOKEN), true);
  assert.equal(telegramTokenOk("abc"), false);
  assert.equal(telegramTokenOk("123:short"), false);
  assert.equal(normalizeChatId(" 5550001 "), "5550001");
  assert.equal(normalizeChatId("-1001234567890"), "-1001234567890", "group chats have negative IDs");
  assert.equal(normalizeChatId("not-a-chat"), "");
  const s = normalizeRemoteSettings({ enabled: true, telegramEnabled: true, telegramToken: ` ${TOKEN} `, telegramChatId: "5550001", smsAllowFrom: "+1 (555) 999-8888" });
  assert.equal(s.telegramToken, TOKEN);
  assert.equal(s.telegramChatId, "5550001");
  assert.equal(s.smsAllowFrom, "+15559998888");
  assert.equal(telegramConfigured(s), true);
  assert.equal(telegramConfigured({ ...s, enabled: false }), false);
  assert.equal(telegramConfigured({ ...s, telegramChatId: "" }), false);
  assert.equal(telegramConfigured({ ...s, telegramToken: "bad" }), false);
  assert.equal(remoteSmsConfigured(REMOTE_SMS, SMS), true);
  assert.equal(remoteSmsConfigured({ ...REMOTE_SMS, smsAllowFrom: "12345" }, SMS), false);
  assert.equal(remoteSmsConfigured(REMOTE_SMS, { ...SMS, enabled: false }), false);
  assert.equal(remoteSmsConfigured({ ...REMOTE_SMS, enabled: false }, SMS), false);
  assert.equal(remoteConfigured(REMOTE, SMS), true);
  assert.equal(remoteConfigured({ ...REMOTE, enabled: false }, SMS), false);
  assert.equal(remoteConfigured(REMOTE_SMS, SMS), true);
});

test("Telegram requests, token masking, commands and message splitting", () => {
  const req = buildTelegramRequest(TOKEN, "getUpdates", { offset: 5, timeout: 25, allowed_updates: ["message"] });
  assert.equal(req.url, `https://api.telegram.org/bot${TOKEN}/getUpdates`);
  assert.equal(req.method, "POST");
  assert.deepEqual(JSON.parse(req.body), { offset: 5, timeout: 25, allowed_updates: ["message"] });
  const get = buildTelegramRequest(TOKEN, "getMe", undefined);
  assert.equal(get.method, "GET");
  assert.equal(get.body, undefined);

  const masked = maskTelegramToken(`failed at https://api.telegram.org/bot${TOKEN}/getUpdates (${TOKEN})`, TOKEN);
  assert.equal(masked.includes(TOKEN), false);
  assert.equal(masked.includes("AAH_fake_bot_token_for_unit_tests_12345"), false);
  assert.match(masked, /\[bot-token\]/);

  assert.deepEqual(parseTelegramCommand("/start"), { isCommand: true, cmd: "start", rest: "" });
  assert.deepEqual(parseTelegramCommand("/help@MyTrust5Bot me please"), { isCommand: true, cmd: "help", rest: "me please" });
  assert.deepEqual(parseTelegramCommand("open example.com"), { isCommand: false, cmd: "", rest: "open example.com" });

  const long = ("word ".repeat(2000)).trim();
  const parts = splitTelegramText(long);
  assert.ok(parts.length >= 2);
  assert.ok(parts.every((p) => p.length <= TELEGRAM_TEXT_MAX));
  assert.equal(parts.join(" ").replace(/\s+/g, " "), long.replace(/\s+/g, " "));
  assert.deepEqual(splitTelegramText("   "), []);

  const cut = clampRemoteReply("x".repeat(REMOTE_SMS_TEXT_MAX + 200));
  assert.ok(cut.length <= REMOTE_SMS_TEXT_MAX);
  assert.ok(cut.endsWith("…"));
  assert.equal(clampRemoteReply("short"), "short");
});

// ------------------------------------------------------------------ Telegram

test("pollTelegram returns only messages from the approved chat and moves the offset", async () => {
  const state = {};
  const f = mockFetch((c) => {
    if (c.url.endsWith("/getUpdates")) {
      return {
        json: {
          ok: true,
          result: [
            { update_id: 10, message: { chat: { id: 5550001 }, from: { first_name: "Ada" }, text: "check my site" } },
            { update_id: 11, message: { chat: { id: 999 }, from: { first_name: "Stranger" }, text: "delete everything" } },
            { update_id: 12, message: { chat: { id: 5550001 }, from: { first_name: "Ada" }, text: "" } },
            { update_id: 13, edge: true },
          ],
        },
      };
    }
    if (c.url.endsWith("/getMe")) return { json: { ok: true, result: { username: "my_trust5_bot" } } };
    return { status: 500, json: { ok: false, description: "unexpected" } };
  });
  const out = await pollTelegram(REMOTE, state, { fetchImpl: f.fetchImpl, waitSeconds: 0 });
  assert.equal(out.ok, true, out.error);
  assert.equal(out.messages.length, 1, "stranger and empty messages are dropped");
  assert.deepEqual(out.messages[0], { chatId: "5550001", text: "check my site", fromName: "Ada" });
  assert.equal(state.telegramOffset, 14);
  assert.equal(state.telegramUsername, "my_trust5_bot");
  assert.equal(state.lastError, "");
  const payload = f.calls[0].body;
  assert.equal(payload.offset, 0);
  assert.equal(payload.allowed_updates[0], "message");
});

test("Telegram errors hide the bot token, and no chat ID yet only records who wrote", async () => {
  const state = {};
  const f = mockFetch(() => ({ status: 401, json: { ok: false, description: `Unauthorized ${TOKEN}` } }));
  const bad = await pollTelegram(REMOTE, state, { fetchImpl: f.fetchImpl, waitSeconds: 0 });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /Telegram error 401/);
  assert.match(bad.error, /@BotFather/);
  assert.equal(bad.error.includes(TOKEN), false);
  assert.equal(bad.error.includes("AAH_fake_bot_token"), false);
  assert.equal(state.lastError, bad.error);

  const state2 = {};
  const f2 = mockFetch(() => ({
    json: { ok: true, result: [{ update_id: 1, message: { chat: { id: 777001 }, from: { first_name: "Sam" }, text: "hello" } }] },
  }));
  const out = await pollTelegram({ enabled: true, telegramEnabled: true, telegramToken: TOKEN, telegramChatId: "" }, state2, { fetchImpl: f2.fetchImpl, waitSeconds: 0 });
  assert.equal(out.ok, true);
  assert.deepEqual(out.messages, [], "an unapproved chat never starts the agent");
  assert.equal(state2.telegramPendingChatId, "777001");
  assert.equal(state2.telegramOffset, 2);
});

test("findTelegramChatIds uses the last update without eating the queue, and falls back to the pending chat", async () => {
  const f = mockFetch((c) => {
    if (c.url.endsWith("/getUpdates")) return { json: { ok: true, result: [{ update_id: 3, message: { chat: { id: 777001 }, from: { first_name: "Sam", last_name: "Lee" }, text: "hi" } }] } };
    return { status: 500, json: {} };
  });
  const out = await findTelegramChatIds(TOKEN, {}, { fetchImpl: f.fetchImpl });
  assert.equal(out.ok, true, out.error);
  assert.deepEqual(out.chats, [{ id: "777001", name: "Sam Lee" }]);
  assert.equal(f.calls[0].body.offset, -1);
  assert.equal(f.calls[0].body.timeout, 0);

  const busy = mockFetch(() => ({ status: 409, json: { ok: false, description: "Conflict: terminated by other getUpdates request" } }));
  const pending = await findTelegramChatIds(TOKEN, { telegramPendingChatId: "4242" }, { fetchImpl: busy.fetchImpl });
  assert.equal(pending.ok, true, pending.error);
  assert.equal(pending.chats[0].id, "4242");
  const none = await findTelegramChatIds(TOKEN, {}, { fetchImpl: busy.fetchImpl });
  assert.equal(none.ok, false);
  assert.match(none.error, /busy checking|Send a message/);
  const noToken = await findTelegramChatIds("abc", {});
  assert.equal(noToken.ok, false);
  assert.match(noToken.error, /BotFather/);
});

test("sendTelegramMessage sends to the approved chat, splits long replies and masks errors", async () => {
  const f = mockFetch((c) => ({ json: { ok: true, result: { message_id: c.calls ? 1 : 1 } } }));
  const ok = await sendTelegramMessage(REMOTE, "Loop finished: PR #7 open", { fetchImpl: f.fetchImpl });
  assert.equal(ok.ok, true, ok.error);
  assert.equal(f.calls[0].url.endsWith("/sendMessage"), true);
  assert.deepEqual(f.calls[0].body, { chat_id: "5550001", text: "Loop finished: PR #7 open", disable_web_page_preview: true });
  assert.equal(f.calls[0].url.includes("/bot" + TOKEN + "/"), true, "token goes only in the API URL");

  const big = mockFetch(() => ({ json: { ok: true, result: {} } }));
  const long = "hello world ".repeat(900).trim();
  const sent = await sendTelegramMessage(REMOTE, long, { fetchImpl: big.fetchImpl });
  assert.equal(sent.ok, true, sent.error);
  assert.ok(sent.chunks >= 2);
  assert.ok(big.calls.every((c) => c.body.text.length <= TELEGRAM_TEXT_MAX));
  assert.ok(big.calls.every((c) => c.body.chat_id === "5550001"));

  const off = await sendTelegramMessage({ ...REMOTE, telegramChatId: "" }, "hi", { fetchImpl: f.fetchImpl });
  assert.equal(off.ok, false);
  assert.match(off.error, /not set up/);

  const fail = mockFetch(() => ({ status: 400, json: { ok: false, description: `Bad Request: chat not found (${TOKEN})` } }));
  const bad = await sendTelegramMessage(REMOTE, "hi", { fetchImpl: fail.fetchImpl });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /chat not found/i);
  assert.match(bad.error, /\/start/);
  assert.equal(bad.error.includes(TOKEN), false);

  const dead = mockFetch(() => {
    throw new Error(`network down for ${TOKEN}`);
  });
  const net = await sendTelegramMessage(REMOTE, "hi", { fetchImpl: dead.fetchImpl });
  assert.equal(net.ok, false);
  assert.equal(net.error.includes(TOKEN), false);
  assert.equal(net.error.includes("AAH_fake_bot_token"), false);
});

test("telegramGetMe returns the bot username or a clear error", async () => {
  const f = mockFetch(() => ({ json: { ok: true, result: { username: "my_trust5_bot" } } }));
  assert.deepEqual(await telegramGetMe(TOKEN, { fetchImpl: f.fetchImpl }), { ok: true, username: "my_trust5_bot" });
  const no = await telegramGetMe("bad", { fetchImpl: f.fetchImpl });
  assert.equal(no.ok, false);
});

// ---------------------------------------------------------------------- SMS

test("pollSms reads only new inbound texts from the owner's mobile, oldest first", async () => {
  const state = {};
  const f = mockFetch((c) => {
    if (c.method === "GET" && c.url.includes("/Messages.json?")) {
      return {
        json: {
          messages: [
            { sid: "SM3", from: "+15559998888", to: "+15550001111", body: "Second text", direction: "inbound", date_sent: "2026-12-26T10:00:05Z" },
            { sid: "SM2", from: "+15559998888", to: "+15550001111", body: "First text", direction: "inbound", date_sent: "2026-12-26T10:00:01Z" },
            { sid: "SM1", from: "+15550001111", to: "+15559998888", body: "Our own reply", direction: "outbound-api", date_sent: "2026-12-26T09:59:00Z" },
            { sid: "SM0", from: "+15551112222", to: "+15550001111", body: "Someone else", direction: "inbound", date_sent: "2026-12-26T09:58:00Z" },
          ],
        },
      };
    }
    return { status: 500, json: {} };
  });
  const out = await pollSms(REMOTE_SMS, SMS, state, { fetchImpl: f.fetchImpl });
  assert.equal(out.ok, true, out.error);
  assert.deepEqual(out.messages.map((m) => m.text), ["First text", "Second text"]);
  assert.ok(out.messages.every((m) => m.from === "+15559998888"));
  assert.equal(out.changed, true);
  const q = new URL(f.calls[0].url).searchParams;
  assert.equal(q.get("To"), "+15550001111");
  assert.equal(q.get("From"), "+15559998888");
  assert.equal(q.get("PageSize"), "10");
  assert.equal(f.calls[0].headers.Authorization, "Basic " + btoa(`${SMS.accountSid}:tw_secret_token`));

  // Same SIDs again: nothing new, so no duplicate runs.
  const again = await pollSms(REMOTE_SMS, SMS, state, { fetchImpl: f.fetchImpl });
  assert.equal(again.ok, true);
  assert.deepEqual(again.messages, []);
  assert.ok(Array.isArray(state.smsSeen));
  assert.ok(state.smsSeen.includes("SM3"));
  assert.equal(typeof state.lastSmsPollAt, "number");
});

test("pollSms and sendSmsReply handle bad setup and Twilio errors without the token", async () => {
  const state = {};
  const off = await pollSms({ ...REMOTE_SMS, smsEnabled: false }, SMS, state);
  assert.equal(off.ok, true);
  assert.deepEqual(off.messages, []);
  const noPhone = await pollSms({ ...REMOTE_SMS, smsAllowFrom: "123" }, SMS, state);
  assert.equal(noPhone.ok, false);
  assert.match(noPhone.error, /mobile number/);
  const noTwilio = await pollSms(REMOTE_SMS, { ...SMS, authToken: "" }, state);
  assert.equal(noTwilio.ok, false);
  assert.match(noTwilio.error, /Twilio/);

  const denied = mockFetch(() => ({ status: 401, json: { code: 20003, message: "Authenticate" } }));
  const bad = await pollSms(REMOTE_SMS, SMS, {}, { fetchImpl: denied.fetchImpl });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /Twilio error 401/);
  assert.match(bad.error, /Account SID and auth token/);
  assert.equal(bad.error.includes("tw_secret_token"), false);

  const sent = mockFetch(() => ({ status: 201, json: { sid: "SM9", status: "queued" } }));
  const reply = await sendSmsReply(SMS, REMOTE_SMS, "All done: " + "y".repeat(1500), { fetchImpl: sent.fetchImpl });
  assert.equal(reply.ok, true, reply.error);
  assert.equal(reply.sid, "SM9");
  const post = sent.calls.find((c) => c.method === "POST");
  const form = new URLSearchParams(post.rawBody);
  assert.equal(form.get("From"), "+15550001111");
  assert.equal(form.get("To"), "+15559998888");
  assert.ok(form.get("Body").length <= REMOTE_SMS_TEXT_MAX);
  assert.ok(form.get("Body").endsWith("…"));

  const nope = await sendSmsReply(SMS, { ...REMOTE_SMS, smsAllowFrom: "" }, "hi");
  assert.equal(nope.ok, false);
  assert.match(nope.error, /not set up/);
});

// ------------------------------------------------------- settings and wiring

test("Settings has the Remote chat card and the worker wires the bridge", () => {
  const html = fs.readFileSync(path.join(root, "src/options/options.html"), "utf8");
  const js = fs.readFileSync(path.join(root, "src/options/options.js"), "utf8");
  for (const id of ["sec-remote", "rm-enabled", "rm-status", "rm-tg-enabled", "rm-tg-token", "rm-tg-chat", "rm-tg-find", "rm-tg-status", "rm-tg-test", "rm-tg-send", "rm-tg-test-status", "rm-sms-enabled", "rm-sms-from", "rm-sms-status"]) {
    assert.ok(html.includes(`id="${id}"`), `options.html has #${id}`);
  }
  assert.ok(html.includes('href="#sec-remote"'), "rail links to the card");
  for (const fn of ["wireRemote", "renderRemote"]) {
    assert.ok(js.includes(`function ${fn}(`), `options.js has ${fn}`);
    assert.ok(js.includes(`${fn}();`), `options.js calls ${fn}`);
  }
  assert.ok(js.includes("async function findTelegramChat("), "options.js has findTelegramChat");
  assert.ok(js.includes("findTelegramChat);"), "the Find button calls findTelegramChat");
  assert.ok(js.includes("MSG.REMOTE_TELEGRAM_FIND"), "Find button asks the worker");
  assert.ok(js.includes("async function testTelegramBot("), "options.js has testTelegramBot");
  assert.ok(js.includes("async function sendTelegramTest("), "options.js has sendTelegramTest");
  assert.ok(js.includes("MSG.REMOTE_TELEGRAM_TEST"), "Test bot asks the worker");
  assert.ok(js.includes("MSG.REMOTE_TELEGRAM_SEND"), "Send test message asks the worker");
  const constants = fs.readFileSync(path.join(root, "src/common/constants.js"), "utf8");
  assert.match(constants, /remote: \{\s*enabled: false,\s*telegramEnabled: false,\s*telegramToken: "",\s*telegramChatId: "",\s*smsEnabled: false,\s*smsAllowFrom: ""/);
  assert.ok(constants.includes('REMOTE_TELEGRAM_FIND: "remote_telegram_find"'));
  assert.ok(constants.includes('REMOTE_TELEGRAM_TEST: "remote_telegram_test"'));
  assert.ok(constants.includes('REMOTE_TELEGRAM_SEND: "remote_telegram_send"'));
  const sw = fs.readFileSync(path.join(root, "src/background/service-worker.js"), "utf8");
  for (const bit of ["REMOTE_ALARM", "pollRemoteOnce", "runRemoteTask", "syncRemote()", "MSG.REMOTE_TELEGRAM_FIND", "MSG.REMOTE_TELEGRAM_TEST", "MSG.REMOTE_TELEGRAM_SEND", "telegramGetMe", "sendSmsReply", "sendTelegramMessage"]) {
    assert.ok(sw.includes(bit), `service-worker.js has ${bit}`);
  }
  const backup = fs.readFileSync(path.join(root, "src/common/full-backup.js"), "utf8");
  assert.ok(backup.includes('["remote", "telegramToken"]'), "the Telegram bot token is stripped from plain backups");
  assert.equal(REMOTE_STATE_KEY, "trust5.remoteState.v1");
});
