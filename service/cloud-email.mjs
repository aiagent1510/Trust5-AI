// Trust5 Cloud email delivery.
//
// One small HTTP adapter for a Resend-compatible email API:
//   POST <apiUrl>  Authorization: Bearer <key>
//   { from, to, subject, html, text }
//
// No npm dependencies. Tests inject `fetchImpl`.
//
// Environment variables (read by createEmailMailerFromEnv):
//   TRUST5_CLOUD_EMAIL_API_KEY  provider API key; when missing, delivery is skipped
//   TRUST5_CLOUD_EMAIL_FROM     sender, e.g. "Trust5 Cloud <no-reply@example.com>"
//   TRUST5_CLOUD_EMAIL_API_URL  endpoint (default Resend: https://api.resend.com/emails)
//
// The mailer never logs the API key or the token unless devTokens is on.

export const DEFAULT_EMAIL_API_URL = "https://api.resend.com/emails";
export const DEFAULT_EMAIL_FROM = "Trust5 Cloud <onboarding@resend.dev>";

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeLink(link) {
  const raw = String(link || "").trim();
  if (!raw) return "";
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") return "";
    return u.href;
  } catch {
    return "";
  }
}

/**
 * Build the subject, text and HTML for a verification or password-reset mail.
 * `link` and `token` are escaped before they touch HTML.
 */
export function renderEmail(kind, { link = "", token = "", appUrl = "" } = {}) {
  const href = safeLink(link);
  const verify = kind === "verify";
  const subject = verify ? "Verify your Trust5 Cloud email" : "Reset your Trust5 Cloud password";
  const heading = verify ? "Confirm your email address" : "Reset your password";
  const lead = verify
    ? "Confirm this email address for Trust5 Cloud. The link works once and expires in 24 hours."
    : "Someone asked to reset the password for this Trust5 Cloud account. The link works once and expires in 1 hour.";
  const button = verify ? "Verify email" : "Reset password";
  const footer = verify
    ? "If you did not sign up for Trust5 Cloud, ignore this message."
    : "If this was not you, ignore this message. Your password has not changed.";
  const lines = [heading, "", lead];
  if (href) lines.push("", href);
  if (token) lines.push("", `Or enter this code in the app: ${token}`);
  lines.push("", footer);
  const text = lines.join("\n");

  const buttonHtml = href
    ? `<p style="margin:24px 0"><a href="${escapeHtml(href)}" style="background:#1f4fd1;color:#ffffff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:600;display:inline-block">${escapeHtml(button)}</a></p>`
    : "";
  const codeHtml = token
    ? `<p style="margin:16px 0;color:#4a5568">Or enter this code in the app:</p><p style="font-family:ui-monospace,Menlo,Consolas,monospace;font-size:15px;background:#f1f4f8;border-radius:8px;padding:12px 14px;word-break:break-all">${escapeHtml(token)}</p>`
    : "";
  const appLine = appUrl && safeLink(appUrl)
    ? `<p style="margin:16px 0"><a href="${escapeHtml(safeLink(appUrl))}" style="color:#1f4fd1">Open Trust5 Cloud</a></p>`
    : "";
  const html = `<!doctype html><html lang="en"><body style="margin:0;padding:24px;background:#f6f7f9;color:#1c2430;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">
<div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;padding:28px">
<p style="margin:0 0 8px;font-size:13px;letter-spacing:0.08em;text-transform:uppercase;color:#64748b">Trust5 Cloud</p>
<h1 style="margin:0 0 16px;font-size:22px;line-height:1.3">${escapeHtml(heading)}</h1>
<p style="margin:0 0 12px;line-height:1.6;color:#334155">${escapeHtml(lead)}</p>
${buttonHtml}
${codeHtml}
${appLine}
<hr style="border:0;border-top:1px solid #e2e8f0;margin:24px 0" />
<p style="margin:0;font-size:13px;line-height:1.6;color:#64748b">${escapeHtml(footer)}</p>
</div>
</body></html>`;

  return { subject, text, html };
}

/**
 * Create a mailer callback for createCloudService({ mailer }).
 *
 * The returned function accepts { to, subject, text, kind, token, link } and
 * returns { delivered: true } after the provider accepts the message.
 * When no API key is set it logs that delivery was skipped and returns
 * { delivered: false, skipped: true } so callers can tell the user.
 *
 * The function also has `.configured` (boolean) so the server can report
 * whether real delivery is on.
 */
export function createEmailMailer({
  apiKey = process.env.TRUST5_CLOUD_EMAIL_API_KEY || "",
  from = process.env.TRUST5_CLOUD_EMAIL_FROM || DEFAULT_EMAIL_FROM,
  apiUrl = process.env.TRUST5_CLOUD_EMAIL_API_URL || DEFAULT_EMAIL_API_URL,
  fetchImpl = fetch,
  logger = console,
  devTokens = process.env.TRUST5_CLOUD_DEV_TOKENS === "1",
} = {}) {
  const key = String(apiKey || "").trim();
  const configured = !!key;
  const sender = String(from || "").trim() || DEFAULT_EMAIL_FROM;
  const endpoint = String(apiUrl || "").trim() || DEFAULT_EMAIL_API_URL;

  function log(...args) {
    try {
      if (!logger) return;
      const fn = logger.warn || logger.error || logger.log;
      if (typeof fn === "function") fn.call(logger, ...args);
    } catch {
      /* logging must never break a request */
    }
  }

  async function mailer(message = {}) {
    const to = String(message.to || "").trim();
    const kind = message.kind === "reset" ? "reset" : "verify";
    const token = String(message.token || "");
    const link = String(message.link || "");
    const rendered = renderEmail(kind, { link, token });

    if (!configured) {
      log(`[trust5-cloud-email] Delivery skipped: TRUST5_CLOUD_EMAIL_API_KEY is not set (${kind} to ${to}).`);
      if (devTokens) log(`[trust5-cloud-email] Dev ${kind} link for ${to}: ${link || token}`);
      return { delivered: false, skipped: true };
    }

    const payload = {
      from: sender,
      to: to ? [to] : [],
      subject: String(message.subject || rendered.subject),
      html: rendered.html,
      text: String(message.text || rendered.text),
    };

    let res;
    try {
      res = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify(payload),
      });
    } catch (e) {
      // Only the network error text is passed on; the key lives in a header.
      const reason = String(e?.message || e || "network error").replace(key, "[redacted]");
      throw new Error(`Email provider request failed: ${reason}`);
    }

    if (!res || !res.ok) {
      const status = res?.status ?? 0;
      let detail = "";
      try {
        if (res && typeof res.text === "function") detail = String(await res.text()).slice(0, 300);
      } catch {
        /* ignore body read errors */
      }
      detail = detail.split(key).join("[redacted]");
      let parsed = "";
      try {
        const j = JSON.parse(detail);
        parsed = String(j?.message || j?.error?.message || j?.error || "");
      } catch {
        parsed = detail;
      }
      const suffix = parsed ? `: ${parsed.slice(0, 200)}` : "";
      throw new Error(`Email provider returned HTTP ${status}${suffix}`);
    }

    let id = "";
    try {
      const data = await res.json();
      id = data && data.id ? String(data.id) : "";
    } catch {
      /* a provider may reply without JSON; the send still worked */
    }
    return { delivered: true, ...(id ? { id } : {}) };
  }

  mailer.configured = configured;
  mailer.from = sender;
  mailer.apiUrl = endpoint;
  return mailer;
}

/** Build a mailer from process.env (or a given env object). */
export function createEmailMailerFromEnv(env = process.env, options = {}) {
  return createEmailMailer({
    apiKey: env.TRUST5_CLOUD_EMAIL_API_KEY || "",
    from: env.TRUST5_CLOUD_EMAIL_FROM || DEFAULT_EMAIL_FROM,
    apiUrl: env.TRUST5_CLOUD_EMAIL_API_URL || DEFAULT_EMAIL_API_URL,
    devTokens: env.TRUST5_CLOUD_DEV_TOKENS === "1",
    ...options,
  });
}
