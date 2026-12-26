// Agent email: settings shape, AgentMail request builder, message helpers and
// verification link/code extraction. Pure (no chrome APIs) so the options
// page, the background worker and the tests share one definition.
//
// The agent gets its own inbox on AgentMail (https://agentmail.to), an email
// API built for AI agents. The user's API key stays in chrome.storage.local
// and is sent only to api.agentmail.to.

export const AGENTMAIL_BASE = "https://api.agentmail.to/v0";
export const EMAIL_KEY_URL = "https://console.agentmail.to";
export const EMAIL_TIMEOUT_MS = 20_000;
export const EMAIL_BODY_MAX = 8000;
export const EMAIL_HINT_MAX = 12;
export const EMAIL_LIST_MAX = 20;
export const EMAIL_WAIT_DEFAULT = 25;
export const EMAIL_WAIT_MAX = 60;
export const EMAIL_POLL_MS = 2500;

export function normalizeEmailSettings(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  return {
    enabled: r.enabled === true,
    provider: "agentmail",
    apiKey: String(r.apiKey || "").trim().slice(0, 300),
    inbox: String(r.inbox || "").trim().slice(0, 200),
    displayName: String(r.displayName || "Trust5 Agent").trim().slice(0, 60) || "Trust5 Agent",
  };
}

export function emailConfigured(raw) {
  const s = normalizeEmailSettings(raw);
  return s.enabled && !!s.apiKey;
}

// The request for AgentMail, as data: { url, method, headers, body }. fetch()
// accepts exactly these fields, so the background wrapper stays thin and this
// stays unit-testable. `path` starts with "/" (e.g. "/inboxes").
export function buildEmailRequest(settings, method, path, body) {
  const s = normalizeEmailSettings(settings);
  const headers = {
    Authorization: "Bearer " + s.apiKey,
    Accept: "application/json",
  };
  const out = { url: AGENTMAIL_BASE + path, method, headers };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    out.body = JSON.stringify(body);
  }
  return out;
}

export function clampEmailLimit(n) {
  const v = Number.parseInt(n, 10);
  if (!Number.isFinite(v)) return 10;
  return Math.min(EMAIL_LIST_MAX, Math.max(1, v));
}

export function clampWaitSeconds(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return EMAIL_WAIT_DEFAULT;
  return Math.min(EMAIL_WAIT_MAX, Math.max(1, Math.round(v)));
}

// An address field from AgentMail can be a string ("Ada <a@b>"), an object
// ({ email, name }) or a list of either. Return plain text for the model.
export function addressText(v) {
  if (!v) return "";
  if (typeof v === "string") return v.trim();
  if (Array.isArray(v)) return v.map(addressText).filter(Boolean).join(", ");
  if (typeof v === "object") return String(v.email || v.address || v.name || "").trim();
  return String(v).trim();
}

export function normalizeMessageSummary(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  return {
    id: String(r.message_id || r.messageId || r.id || "").trim().slice(0, 300),
    from: addressText(r.from).slice(0, 200),
    subject: String(r.subject || "(no subject)").trim().slice(0, 200),
    at: String(r.timestamp || r.created_at || r.date || "").trim().slice(0, 60),
    preview: String(r.preview || r.snippet || "").replace(/\s+/g, " ").trim().slice(0, 240),
  };
}

// The plain text of a message: AgentMail's extracted_text first, then text,
// then a tag-stripped version of the HTML as a last resort.
export function messageBody(msg) {
  const m = msg && typeof msg === "object" ? msg : {};
  const raw = m.extracted_text ?? m.extractedText ?? m.text ?? m.extracted_html ?? m.extractedHtml ?? m.html ?? "";
  let text = String(raw || "");
  const fromHtml = raw === m.html || raw === m.extractedHtml || raw === m.extracted_html;
  if (fromHtml && /<[a-z][\s\S]*>/i.test(text)) {
    text = text
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/p>/gi, "\n")
      .replace(/<[^>]+>/g, " ");
    text = text
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .replace(/[ \t]{2,}/g, " ");
  }
  return text
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, EMAIL_BODY_MAX);
}

// Pull out what a sign-up test needs: web links (from href="..." and plain
// URLs) and 4-8 digit codes. Order is kept and duplicates are dropped.
export function extractEmailHints(text) {
  const raw = String(text || "");
  const links = [];
  const codes = [];
  const push = (arr, v) => {
    if (v && !arr.includes(v) && arr.length < EMAIL_HINT_MAX) arr.push(v);
  };
  const hrefRe = /href\s*=\s*["']([^"']+)["']/gi;
  let m;
  while ((m = hrefRe.exec(raw))) {
    const u = m[1].replace(/&amp;/g, "&").trim();
    if (/^https?:\/\//i.test(u)) push(links, u.slice(0, 500));
  }
  const urlRe = /https?:\/\/[^\s<>"')\]]+/gi;
  while ((m = urlRe.exec(raw))) {
    const u = m[0].replace(/[.,;:!?]+$/, "");
    if (u.length > 8) push(links, u.slice(0, 500));
  }
  const codeRe = /(^|[^\d])(\d{4,8})(?!\d)/g;
  while ((m = codeRe.exec(raw))) push(codes, m[2]);
  return { links, codes };
}

export function normalizeEmailMessage(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const summary = normalizeMessageSummary(r);
  const text = messageBody(r);
  const hints = extractEmailHints(text + "\n" + (r.subject || ""));
  return {
    ...summary,
    to: addressText(r.to).slice(0, 300),
    text,
    links: hints.links,
    codes: hints.codes,
  };
}

export function formatEmailList(messages) {
  if (!Array.isArray(messages) || !messages.length) {
    return "No messages found in the agent inbox. New mail can take a few seconds to arrive; call email_wait to wait for it.";
  }
  return messages
    .map((m, i) => {
      const head = `${i + 1}. id: ${m.id}`;
      const meta = `   From: ${m.from || "?"} | Subject: ${m.subject || "(no subject)"}${m.at ? ` | ${m.at}` : ""}`;
      return m.preview ? `${head}\n${meta}\n   ${m.preview}` : `${head}\n${meta}`;
    })
    .join("\n\n");
}

export function formatEmailMessage(m) {
  const lines = [
    `Subject: ${m.subject || "(no subject)"}`,
    `From: ${m.from || "?"}`,
    m.to ? `To: ${m.to}` : "",
    m.at ? `Date: ${m.at}` : "",
  ].filter(Boolean);
  if (m.links?.length) lines.push("Links found:\n" + m.links.map((u) => "- " + u).join("\n"));
  if (m.codes?.length) lines.push("Codes found: " + m.codes.join(", "));
  lines.push("Body:\n" + (m.text || "(empty body)"));
  return lines.join("\n\n");
}
