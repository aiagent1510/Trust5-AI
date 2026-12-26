// Agent email tools over the AgentMail REST API (https://docs.agentmail.to).
// Every call returns { ok, text, ... } for the model, or { ok:false, error }.
// The API key is only ever placed in the Authorization header.

import {
  EMAIL_TIMEOUT_MS,
  EMAIL_POLL_MS,
  buildEmailRequest,
  clampEmailLimit,
  clampWaitSeconds,
  emailConfigured,
  formatEmailList,
  formatEmailMessage,
  normalizeEmailSettings,
  normalizeEmailMessage,
  normalizeMessageSummary,
} from "../common/email.js";

async function callApi(settings, method, path, body, { timeoutMs = EMAIL_TIMEOUT_MS } = {}) {
  const req = buildEmailRequest(settings, method, path, body);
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
    if (e && e.name === "AbortError") return { ok: false, error: "AgentMail did not answer in time. Try again." };
    return { ok: false, error: `Could not reach AgentMail: ${String(e?.message || e).slice(0, 200)}` };
  }
  clearTimeout(timer);
  if (!res.ok) {
    const detail = String(json?.message || json?.error || json?.detail || text || `HTTP ${res.status}`).slice(0, 200);
    let hint = "";
    if (res.status === 401) hint = " Check the AgentMail API key in Settings.";
    else if (res.status === 403) hint = " The AgentMail key does not allow this action.";
    else if (res.status === 429) hint = " AgentMail is rate limiting right now; wait a moment.";
    return { ok: false, status: res.status, error: `AgentMail error ${res.status}: ${detail}.${hint}` };
  }
  return { ok: true, json: json ?? {} };
}

// Create the inbox on first use (idempotent through client_id), or return the
// address saved in Settings.
export async function ensureInbox(settings) {
  const s = normalizeEmailSettings(settings);
  if (s.inbox) return { ok: true, inbox: s.inbox, created: false };
  const out = await callApi(s, "POST", "/inboxes", { display_name: s.displayName || "Trust5 Agent", client_id: "trust5-agent" });
  if (!out.ok) return out;
  const inbox = String(out.json?.inbox_id || out.json?.address || out.json?.email || "").trim();
  if (!inbox) return { ok: false, error: "AgentMail did not return an inbox address." };
  return { ok: true, inbox, created: true };
}

export async function listMessages(settings, inbox, { limit = 10, subject = "", from = "" } = {}) {
  const qs = new URLSearchParams();
  qs.set("limit", String(clampEmailLimit(limit)));
  if (subject) qs.set("subject", String(subject).slice(0, 200));
  if (from) qs.set("from", String(from).slice(0, 200));
  const out = await callApi(settings, "GET", `/inboxes/${encodeURIComponent(inbox)}/messages?${qs.toString()}`);
  if (!out.ok) return out;
  const raw = Array.isArray(out.json?.messages) ? out.json.messages : Array.isArray(out.json) ? out.json : [];
  return { ok: true, messages: raw.map(normalizeMessageSummary).filter((m) => m.id) };
}

export async function readMessage(settings, inbox, id) {
  const mid = String(id || "").trim();
  if (!mid) return { ok: false, error: "Give the message id from email_list or email_wait." };
  const out = await callApi(settings, "GET", `/inboxes/${encodeURIComponent(inbox)}/messages/${encodeURIComponent(mid)}`);
  if (!out.ok) return out;
  const msg = normalizeEmailMessage(out.json || {});
  if (!msg.id) msg.id = mid;
  return { ok: true, message: msg };
}

export async function sendEmail(settings, inbox, { to, subject, text } = {}) {
  const rawTo = Array.isArray(to) ? to : String(to || "").split(/[,\s]+/);
  const list = rawTo.map((x) => String(x || "").trim()).filter((x) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x)).slice(0, 10);
  if (!list.length) return { ok: false, error: "Give a valid recipient email address in 'to'." };
  const subj = String(subject || "").trim().slice(0, 200);
  const bodyText = String(text || "").trim().slice(0, 10000);
  if (!subj) return { ok: false, error: "Give the email a subject." };
  if (!bodyText) return { ok: false, error: "Give the email a text body." };
  const out = await callApi(settings, "POST", `/inboxes/${encodeURIComponent(inbox)}/messages/send`, {
    to: list.length === 1 ? list[0] : list,
    subject: subj,
    text: bodyText,
  });
  if (!out.ok) return out;
  return { ok: true, text: `Email sent from ${inbox} to ${list.join(", ")}.`, from: inbox, to: list };
}

// Run one email tool. `opts.sleep` and `opts.now` can be replaced in tests so
// email_wait never waits in real time there.
export async function executeEmailTool(name, args = {}, settings, opts = {}) {
  if (!emailConfigured(settings)) {
    return { ok: false, error: "Agent email is not set up. Switch it on and add an AgentMail API key in Settings." };
  }
  const sleep = typeof opts.sleep === "function" ? opts.sleep : (ms) => new Promise((r) => setTimeout(r, ms));
  const now = typeof opts.now === "function" ? opts.now : () => Date.now();
  const s = normalizeEmailSettings(settings);
  const inboxOut = await ensureInbox(s);
  if (!inboxOut.ok) return inboxOut;
  const inbox = inboxOut.inbox;
  if (inboxOut.created && typeof opts.onInbox === "function") {
    try {
      await opts.onInbox(inbox);
    } catch {
      /* saving the address is best effort; client_id keeps the inbox stable */
    }
  }
  const a = args && typeof args === "object" ? args : {};

  switch (name) {
    case "email_inbox":
      return {
        ok: true,
        inbox,
        text: `Your agent email address is ${inbox}. Use it when a website or sign-up form asks for an email. Mail sent to it lands in this inbox.`,
      };
    case "email_list": {
      const out = await listMessages(s, inbox, { limit: a.limit, subject: a.subject, from: a.from });
      if (!out.ok) return out;
      return { ok: true, inbox, messages: out.messages, text: `Inbox ${inbox}:\n\n${formatEmailList(out.messages)}` };
    }
    case "email_read": {
      const out = await readMessage(s, inbox, a.id);
      if (!out.ok) return out;
      return { ok: true, inbox, message: out.message, text: formatEmailMessage(out.message) };
    }
    case "email_wait": {
      const timeout = clampWaitSeconds(a.timeout_seconds);
      const deadline = now() + timeout * 1000;
      while (true) {
        const out = await listMessages(s, inbox, { limit: 5, subject: a.subject, from: a.from });
        if (!out.ok) return out;
        if (out.messages.length) {
          const first = out.messages[0];
          return {
            ok: true,
            inbox,
            messages: out.messages,
            text: `New email arrived in ${inbox}.\n\n${formatEmailList(out.messages)}\n\nCall email_read with id "${first.id}" to read it and get its links and codes.`,
          };
        }
        const left = deadline - now();
        if (left <= 0) break;
        await sleep(Math.min(EMAIL_POLL_MS, left));
      }
      return {
        ok: true,
        inbox,
        messages: [],
        text: `No matching email arrived in ${timeout} second${timeout === 1 ? "" : "s"}. Try email_wait again or call email_list to check the inbox.`,
      };
    }
    case "email_send": {
      const out = await sendEmail(s, inbox, { to: a.to, subject: a.subject, text: a.text });
      if (!out.ok) return out;
      return { ...out, text: `${out.text} The recipient will see ${inbox} as the sender.` };
    }
    default:
      return { ok: false, error: `Unknown email tool: ${name}` };
  }
}
