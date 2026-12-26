#!/usr/bin/env node
// Trust5 Cloud API. Dependency-free HTTP server over CloudStore.
// Local-first: it binds to 127.0.0.1 unless told otherwise. It includes
// accounts, workspaces, tasks, metering, entitlements, auth rate limits,
// email verification and delivery, password reset, a signed billing webhook,
// a checkout link builder, a customer web UI and an origin allowlist for
// browser-extension sign-in. HTTPS, a domain and real Stripe/email accounts
// are deployment steps (see docs/TRUST5_CLOUD.md and service/CLOUD_UI.md).
//
//   TRUST5_CLOUD_SECRET=... TRUST5_CLOUD_PORT=47810 node service/cloud-server.mjs
//
// Optional:
//   TRUST5_CLOUD_ADMIN_TOKEN=...          header x-admin-token for manual plan changes
//   TRUST5_CLOUD_WEBHOOK_SECRET=...       HMAC secret for POST /v1/billing/webhook
//   TRUST5_CLOUD_REQUIRE_VERIFY=1         block login until the email is verified
//   TRUST5_CLOUD_DEV_TOKENS=1             include verify/reset tokens in API replies (local testing only)
//   TRUST5_CLOUD_VERIFY_URL=...           base URL used in verification/reset links and emails
//   TRUST5_CLOUD_EMAIL_API_KEY=...        email provider API key (Resend-compatible)
//   TRUST5_CLOUD_EMAIL_FROM=...           sender address for emails
//   TRUST5_CLOUD_EMAIL_API_URL=...        email endpoint (default https://api.resend.com/emails)
//   TRUST5_CLOUD_CHECKOUT_URL=...         Stripe Payment Link (or checkout base URL)
//   TRUST5_CLOUD_PRICE_PRO=...            Pro price label shown in the UI (default "£15/month")
//   TRUST5_CLOUD_ALLOWED_ORIGINS=...      comma-separated browser origins, e.g. chrome-extension://<id>
//   TRUST5_CLOUD_AI_BASE_URL=...          upstream OpenAI-compatible base URL for Managed AI
//   TRUST5_CLOUD_AI_API_KEY=...           upstream API key for Managed AI
//   TRUST5_CLOUD_AI_MODEL=...             model name for Managed AI (default gpt-4o-mini)

import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { CloudStore, CloudError, periodKey } from "./cloud-store.mjs";
import { verifyWebhookSignature, planChangeFromEvent, buildCheckoutLink } from "./cloud-billing.mjs";
import { createEmailMailerFromEnv } from "./cloud-email.mjs";

export const CLOUD_SERVICE_NAME = "trust5-cloud";
export const CLOUD_SERVICE_VERSION = "0.3.0";
// Managed chat requests carry the agent prompt, tools and page context, so the
// gateway needs more room than the account routes.
const MAX_BODY = 2 * 1024 * 1024;

/** Rough token estimate for providers that omit a usage object. */
export function estimateTokens(text) {
  return Math.max(1, Math.ceil(String(text || "").length / 4));
}

function trimSlash(value) {
  return String(value || "").trim().replace(/\/+$/, "");
}

function upstreamErrorMessage(status) {
  if (status === 401 || status === 403) return "The Trust5 Managed AI provider rejected the server key. Check the server configuration.";
  if (status === 429) return "The Trust5 Managed AI provider is busy right now. Try again in a moment or switch to Free mode.";
  return `The Trust5 Managed AI provider returned HTTP ${status}. Try again or switch to Free mode.`;
}
const UI_DIR = fileURLToPath(new URL("./cloud-ui/", import.meta.url));

const HTML_CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

// Static customer UI. Only these exact paths are served; nothing is read from
// a path built from the request URL.
const STATIC_PAGES = new Map([
  ["/", "index.html"],
  ["/app", "index.html"],
  ["/app/", "index.html"],
  ["/verify-email", "index.html"],
  ["/reset-password", "index.html"],
  ["/checkout", "checkout.html"],
  ["/checkout/", "checkout.html"],
]);
const STATIC_ASSETS = new Map([
  ["/ui/app.js", "app.js"],
  ["/ui/app.css", "app.css"],
  ["/ui/checkout.js", "checkout.js"],
]);
const STATIC_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

function send(res, status, body, extraHeaders = {}) {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(json),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...extraHeaders,
  });
  res.end(json);
}

// Buffered once per request so the billing webhook can verify the exact bytes
// while JSON routes still parse the same text.
function readRaw(req) {
  if (!req.__rawPromise) {
    req.__rawPromise = (async () => {
      const chunks = [];
      let size = 0;
      for await (const c of req) {
        size += c.length;
        if (size > MAX_BODY) throw new CloudError(413, "too_large", "Request body is too large");
        chunks.push(c);
      }
      return Buffer.concat(chunks).toString("utf8");
    })();
  }
  return req.__rawPromise;
}

async function readJson(req) {
  const text = await readRaw(req);
  if (!text) return {};
  try {
    const v = JSON.parse(text);
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("not object");
    return v;
  } catch {
    throw new CloudError(400, "bad_json", "Request body must be a JSON object");
  }
}

function bearer(req) {
  const h = String(req.headers.authorization || "");
  return h.startsWith("Bearer ") ? h.slice(7).trim() : "";
}

/**
 * Fixed-window limiter. `hit(key)` returns { allowed, retryAfterSec }.
 * In-memory only: fine for one local process; a shared store (for example
 * Redis) is needed when several instances run behind a proxy.
 */
export function createRateLimiter({ windowMs = 60000, max = 20, now = () => Date.now() } = {}) {
  const buckets = new Map();
  function hit(key) {
    const t = now();
    // Drop expired buckets now and then so the map cannot grow without bound.
    if (buckets.size > 5000) {
      for (const [k, b] of buckets) if (b.resetAt <= t) buckets.delete(k);
    }
    const b = buckets.get(key);
    if (!b || b.resetAt <= t) {
      buckets.set(key, { count: 1, resetAt: t + windowMs });
      return { allowed: true, retryAfterSec: 0 };
    }
    if (b.count >= max) {
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((b.resetAt - t) / 1000)) };
    }
    b.count += 1;
    return { allowed: true, retryAfterSec: 0 };
  }
  return { hit, reset: () => buckets.clear() };
}

/**
 * Origins allowed to call /v1/* from a browser. A wildcard "*" is never
 * accepted because the API uses bearer tokens from browser storage.
 */
export function parseAllowedOrigins(value) {
  const list = Array.isArray(value) ? value : String(value || "").split(",");
  const out = new Set();
  for (const raw of list) {
    const o = String(raw || "").trim().replace(/\/+$/, "");
    if (!o || o === "*") continue;
    // scheme://host[:port] only, no path, query or credentials.
    if (!/^[a-z][a-z0-9+.-]*:\/\/[^\s/?#@]+$/i.test(o)) continue;
    out.add(o);
  }
  return out;
}

export function createCloudService({
  dataDir,
  secret,
  adminToken = process.env.TRUST5_CLOUD_ADMIN_TOKEN || "",
  webhookSecret = process.env.TRUST5_CLOUD_WEBHOOK_SECRET || "",
  mailer = null,
  email = {},
  requireEmailVerification = process.env.TRUST5_CLOUD_REQUIRE_VERIFY === "1",
  devTokens = process.env.TRUST5_CLOUD_DEV_TOKENS === "1",
  verifyUrl = process.env.TRUST5_CLOUD_VERIFY_URL || "http://127.0.0.1",
  checkoutUrl = process.env.TRUST5_CLOUD_CHECKOUT_URL || "",
  proPrice = process.env.TRUST5_CLOUD_PRICE_PRO || "£15/month",
  allowedOrigins = process.env.TRUST5_CLOUD_ALLOWED_ORIGINS || "",
  ai = {},
  rateLimit = {},
  quiet = true,
  now,
} = {}) {
  const dir = dataDir || join(process.cwd(), ".cloud-data");
  const store = new CloudStore(dir, { secret, now, requireEmailVerification });
  const nowMs = now || (() => Date.now());
  const authLimiter = createRateLimiter({
    windowMs: rateLimit.windowMs || 60000,
    max: rateLimit.max || 20,
    now: nowMs,
  });
  const emailLimiter = createRateLimiter({
    windowMs: rateLimit.windowMs || 60000,
    max: rateLimit.emailMax || 8,
    now: nowMs,
  });
  const originSet = parseAllowedOrigins(allowedOrigins);
  const baseUrl = String(verifyUrl || "").replace(/\/+$/, "");
  const checkoutConfigured = !!buildCheckoutLink(checkoutUrl, { workspaceId: "probe" });

  // Trust5 Managed AI upstream. The key never leaves this server. Callers may
  // pass `ai` in tests; env vars are the deployment path.
  const aiUpstream = {
    baseUrl: trimSlash(ai.baseUrl || process.env.TRUST5_CLOUD_AI_BASE_URL || process.env.TRUST5_CLOUD_HOSTED_BASE_URL || "https://api.openai.com/v1"),
    apiKey: String(ai.apiKey ?? process.env.TRUST5_CLOUD_AI_API_KEY ?? process.env.TRUST5_CLOUD_HOSTED_API_KEY ?? ""),
    model: String(ai.model || process.env.TRUST5_CLOUD_AI_MODEL || process.env.TRUST5_CLOUD_HOSTED_MODEL || "gpt-4o-mini").trim() || "gpt-4o-mini",
    fetchImpl: typeof ai.fetchImpl === "function" ? ai.fetchImpl : globalThis.fetch,
  };
  const aiReady = !!(aiUpstream.baseUrl && aiUpstream.apiKey);

  function aiContext(account, period = periodKey(nowMs())) {
    const workspace = store.primaryWorkspace(account.id);
    if (!workspace) throw new CloudError(404, "not_found", "Workspace not found");
    return { workspace, entitlements: store.entitlements(workspace, period) };
  }

  function aiQuotaError(ctx) {
    return new CloudError(
      402,
      "quota_exceeded",
      `You have used all ${ctx.entitlements.limits.hostedTokensPerMonth} managed tokens this month on the ${ctx.entitlements.planName} plan. Upgrade to Pro or switch to Free mode.`,
    );
  }

  function estimateOutputTokens(data) {
    const text = data && data.choices && data.choices[0] && data.choices[0].message ? data.choices[0].message.content : "";
    return estimateTokens(typeof text === "string" ? text : JSON.stringify(text || ""));
  }

  function tokensFromSse(raw) {
    let content = "";
    let usage = null;
    for (const line of String(raw || "").split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      const chunk = line.slice(5).trim();
      if (!chunk || chunk === "[DONE]") continue;
      try {
        const obj = JSON.parse(chunk);
        if (obj && obj.usage && typeof obj.usage === "object") usage = obj.usage;
        const delta = obj && obj.choices && obj.choices[0] && obj.choices[0].delta ? obj.choices[0].delta.content : "";
        if (typeof delta === "string") content += delta;
      } catch {
        /* keep counting the rest */
      }
    }
    return { content, usage };
  }

  function recordAiUsage(job, tokensIn, tokensOut) {
    try {
      store.recordGatewayUsage(job.accountId, {
        workspaceId: job.workspaceId,
        tokensIn: Math.max(1, Math.floor(Number(tokensIn) || 0)),
        tokensOut: Math.max(1, Math.floor(Number(tokensOut) || 0)),
        provider: "trust5-managed",
        model: job.model,
      });
    } catch (e) {
      log("Managed AI usage record failed:", e?.message || e);
    }
  }

  // Pipe an SSE reply from the upstream model to the browser while counting
  // output. Headers are already sent, so errors here only end the stream.
  async function pipeAiStream(res, job, corsHeaders) {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      connection: "keep-alive",
      "x-content-type-options": "nosniff",
      ...corsHeaders,
    });
    let raw = "";
    try {
      const body = job.upstreamRes.body;
      if (body && typeof body.getReader === "function") {
        const reader = body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          const buf = Buffer.from(value);
          raw += buf.toString("utf8");
          res.write(buf);
        }
      } else if (body && typeof body[Symbol.asyncIterator] === "function") {
        for await (const chunk of body) {
          const buf = Buffer.from(chunk);
          raw += buf.toString("utf8");
          res.write(buf);
        }
      }
    } catch (e) {
      log("Managed AI stream ended early:", e?.message || e);
    } finally {
      try {
        res.end();
      } catch {
        /* already closed */
      }
    }
    const parsed = tokensFromSse(raw);
    const usage = parsed.usage || {};
    const tin = Number(usage.prompt_tokens) || job.tokensInEstimate;
    const tout = Number(usage.completion_tokens) || estimateTokens(parsed.content || raw);
    recordAiUsage(job, tin, tout);
  }

  // Real email delivery from env. A caller-supplied `mailer` function wins.
  // `mailer: false` (or `email: false`) turns email off completely.
  const activeMailer = typeof mailer === "function"
    ? mailer
    : mailer === false || email === false
      ? null
      : createEmailMailerFromEnv(process.env, {
          devTokens,
          logger: quiet ? () => {} : console,
          ...(email && typeof email === "object" ? email : {}),
        });
  const emailState = !activeMailer
    ? "not-configured"
    : activeMailer.configured === false
      ? "dev-logging"
      : "configured";

  const staticCache = new Map();
  function readUiFile(name) {
    if (!staticCache.has(name)) {
      try {
        staticCache.set(name, readFileSync(join(UI_DIR, name), "utf8"));
      } catch {
        staticCache.set(name, null);
      }
    }
    return staticCache.get(name);
  }

  function serveStatic(res, pathname, headOnly = false) {
    const pageFile = STATIC_PAGES.get(pathname);
    const assetFile = pageFile ? null : STATIC_ASSETS.get(pathname);
    const file = pageFile || assetFile;
    if (!file) return false;
    const ext = file.slice(file.lastIndexOf("."));
    const body = readUiFile(file);
    if (body === null) {
      send(res, 404, { error: { code: "not_found", message: "Customer UI file is missing" } });
      return true;
    }
    const headers = {
      "content-type": STATIC_TYPES[ext] || "application/octet-stream",
      "content-length": Buffer.byteLength(body),
      "cache-control": pageFile ? "no-store" : "no-cache",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    };
    if (pageFile) {
      headers["content-security-policy"] = HTML_CSP;
      headers["x-frame-options"] = "DENY";
    }
    res.writeHead(200, headers);
    res.end(headOnly ? undefined : body);
    return true;
  }

  function log(...args) {
    if (!quiet) console.error(...args);
  }

  async function sendMail(kind, account, token) {
    if (!activeMailer) return false;
    const link = kind === "verify"
      ? `${baseUrl}/verify-email?token=${encodeURIComponent(token)}`
      : `${baseUrl}/reset-password?token=${encodeURIComponent(token)}`;
    const subject = kind === "verify" ? "Verify your Trust5 Cloud email" : "Reset your Trust5 Cloud password";
    const text = kind === "verify"
      ? `Confirm your email address for Trust5 Cloud:\n\n${link}\n\nOr enter this code in the app: ${token}\n\nThis link expires in 24 hours. If you did not sign up, ignore this message.`
      : `Someone asked to reset the password for this Trust5 Cloud account.\n\n${link}\n\nOr enter this code in the app: ${token}\n\nThis link expires in 1 hour. If this was not you, ignore this message.`;
    try {
      const result = await activeMailer({ to: account.email, subject, text, kind, token, link });
      if (result && result.delivered === false) {
        log(`Mail delivery skipped (${kind}) for ${account.email}`);
        return false;
      }
      return true;
    } catch (e) {
      log("Mail delivery failed:", e?.message || e);
      return false;
    }
  }

  function checkRate(limiter, key) {
    const r = limiter.hit(key);
    if (!r.allowed) {
      const err = new CloudError(429, "rate_limited", `Too many attempts. Try again in ${r.retryAfterSec} seconds.`);
      err.retryAfter = r.retryAfterSec;
      throw err;
    }
  }

  async function route(method, pathname, query, req, res, corsHeaders = {}) {
    // Rate-limit every public auth route by client address and path.
    if (pathname.startsWith("/v1/auth/")) {
      const ip = req.socket?.remoteAddress || "local";
      checkRate(authLimiter, `${ip}:${pathname}`);
    }

    // Public routes
    if (method === "GET" && pathname === "/health") {
      return [200, {
        ok: true,
        service: CLOUD_SERVICE_NAME,
        version: CLOUD_SERVICE_VERSION,
        storage: "sqlite",
        payments: webhookSecret ? "webhook-configured" : "not-configured",
        checkout: checkoutConfigured ? "configured" : "not-configured",
        email: emailState,
        requireEmailVerification: store.requireEmailVerification,
        customerUi: "/app",
      }];
    }
    if (method === "GET" && pathname === "/v1/billing/config") {
      return [200, {
        configured: checkoutConfigured,
        plan: "pro",
        planName: "Pro",
        priceLabel: proPrice,
        webhookConfigured: !!webhookSecret,
      }];
    }
    if (method === "POST" && pathname === "/v1/auth/signup") {
      const body = await readJson(req);
      const emailKey = String(body.email || "").trim().toLowerCase();
      if (emailKey) checkRate(emailLimiter, `signup:${emailKey}`);
      const { account, workspace } = store.createAccount(body);
      const { token: verifyToken, expiresAt } = store.createEmailToken(account.id, "verify", 24 * 3600 * 1000);
      const mailSent = await sendMail("verify", account, verifyToken);
      if (store.requireEmailVerification) {
        return [201, {
          account,
          workspace: store.getWorkspace(account.id, workspace.id),
          verificationRequired: true,
          emailSent: mailSent,
          ...(devTokens ? { devToken: verifyToken } : {}),
        }];
      }
      const token = store.createSession(account.id);
      return [201, {
        token,
        account,
        workspace: store.getWorkspace(account.id, workspace.id),
        emailSent: mailSent,
        ...(devTokens ? { devToken: verifyToken } : {}),
      }];
    }
    if (method === "POST" && pathname === "/v1/auth/login") {
      const body = await readJson(req);
      const emailKey = String(body.email || "").trim().toLowerCase();
      if (emailKey) checkRate(emailLimiter, `login:${emailKey}`);
      return [200, store.login(body)];
    }
    if (method === "POST" && pathname === "/v1/auth/verify-email") {
      const { token } = await readJson(req);
      const account = store.verifyEmail(token);
      return [200, { ok: true, account }];
    }
    if (method === "POST" && pathname === "/v1/auth/forgot-password") {
      const body = await readJson(req);
      const emailKey = String(body.email || "").trim().toLowerCase();
      if (emailKey) checkRate(emailLimiter, `forgot:${emailKey}`);
      const result = store.requestPasswordReset(body.email);
      // Same reply whether or not the account exists, so emails cannot be probed.
      let emailSent = false;
      if (result) emailSent = await sendMail("reset", result.account, result.token);
      return [202, {
        ok: true,
        emailSent,
        ...(devTokens && result ? { devToken: result.token } : {}),
      }];
    }
    if (method === "POST" && pathname === "/v1/auth/reset-password") {
      const body = await readJson(req);
      const account = store.resetPassword(body.token, body.password);
      return [200, { ok: true, account }];
    }
    if (method === "POST" && pathname === "/v1/billing/webhook") {
      const raw = await readRaw(req);
      verifyWebhookSignature(raw, req.headers["stripe-signature"], webhookSecret, { now: nowMs() });
      let event;
      try { event = JSON.parse(raw); } catch { throw new CloudError(400, "bad_event", "Webhook body must be JSON"); }
      if (!event || typeof event !== "object" || !event.id) {
        throw new CloudError(400, "bad_event", "Webhook event needs an id and type");
      }
      const change = planChangeFromEvent(event);
      if (!change) return [200, { received: true, ignored: true }];
      // Check the workspace first so a mis-addressed event is not marked as processed.
      if (!store.getWorkspaceRowById(change.workspaceId)) {
        throw new CloudError(404, "not_found", "Workspace not found for this billing event");
      }
      if (!store.recordWebhookEvent(String(event.id), String(event.type))) {
        return [200, { received: true, duplicate: true }];
      }
      const workspace = store.applyPlanFromBilling(change.workspaceId, change.plan);
      return [200, { received: true, workspace: { id: workspace.id, plan: workspace.plan } }];
    }

    // Admin route (manual plan changes; billing webhook replaces this for customers)
    const adminMatch = pathname.match(/^\/v1\/admin\/workspaces\/([^/]+)\/plan$/);
    if (method === "POST" && adminMatch) {
      if (!adminToken || String(req.headers["x-admin-token"] || "") !== adminToken) {
        throw new CloudError(403, "forbidden", "Admin token is required");
      }
      const workspaceId = decodeURIComponent(adminMatch[1]);
      const { plan } = await readJson(req);
      return [200, { workspace: store.adminSetPlan(workspaceId, plan) }];
    }

    // Everything below needs a customer session token.
    const account = store.accountForToken(bearer(req));
    if (!account) throw new CloudError(401, "unauthorized", "Sign in first");

    // ── Trust5 Managed AI gateway (OpenAI-compatible) ──────────────────
    if (method === "GET" && pathname === "/v1/ai/status") {
      const ctx = aiContext(account);
      return [200, {
        ok: true,
        ready: aiReady,
        models: aiReady ? [aiUpstream.model] : [],
        plan: ctx.entitlements.plan,
        planName: ctx.entitlements.planName,
        entitlements: {
          hostedTokensPerMonth: ctx.entitlements.limits.hostedTokensPerMonth,
          hostedTokensRemaining: ctx.entitlements.usage.hostedTokensRemaining,
        },
        usage: {
          period: ctx.entitlements.period,
          hostedTokens: ctx.entitlements.usage.hostedTokensUsed,
          hostedTokensUsed: ctx.entitlements.usage.hostedTokensUsed,
        },
      }];
    }
    if (method === "GET" && pathname === "/v1/ai/models") {
      if (!aiReady) throw new CloudError(503, "hosted_not_configured", "Trust5 Managed AI is not switched on for this server yet.");
      return [200, { object: "list", data: [{ id: aiUpstream.model, object: "model", owned_by: "trust5" }] }];
    }
    if (method === "POST" && pathname === "/v1/ai/chat/completions") {
      const body = await readJson(req);
      if (!Array.isArray(body.messages) || body.messages.length === 0) {
        throw new CloudError(400, "bad_messages", "Send a non-empty messages array");
      }
      const ctx = aiContext(account);
      if (ctx.entitlements.usage.hostedTokensUsed >= ctx.entitlements.limits.hostedTokensPerMonth) {
        throw aiQuotaError(ctx);
      }
      if (!aiReady) throw new CloudError(503, "hosted_not_configured", "Trust5 Managed AI is not switched on for this server yet.");
      const streaming = body.stream === true;
      const payload = { model: aiUpstream.model, messages: body.messages, stream: streaming };
      for (const key of ["temperature", "max_tokens", "top_p", "tools", "tool_choice", "stop", "presence_penalty", "frequency_penalty", "user"]) {
        if (body[key] !== undefined) payload[key] = body[key];
      }
      const tokensInEstimate = estimateTokens(JSON.stringify(body.messages));
      let upstreamRes;
      try {
        upstreamRes = await aiUpstream.fetchImpl(`${aiUpstream.baseUrl}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${aiUpstream.apiKey}` },
          body: JSON.stringify(payload),
        });
      } catch (e) {
        log("Managed AI upstream request failed:", e?.message || e);
        throw new CloudError(502, "upstream_error", "Trust5 Managed AI could not reach the model provider. Try again or switch to Free mode.");
      }
      if (!upstreamRes.ok) {
        // Drain the error body so the connection is freed; never echo it or the key.
        try { await upstreamRes.text(); } catch { /* ignore */ }
        throw new CloudError(502, "upstream_error", upstreamErrorMessage(upstreamRes.status));
      }
      if (streaming) {
        return { stream: true, upstreamRes, accountId: account.id, workspaceId: ctx.workspace.id, model: aiUpstream.model, tokensInEstimate };
      }
      let data;
      try {
        data = await upstreamRes.json();
      } catch {
        throw new CloudError(502, "upstream_error", "The Trust5 Managed AI provider sent an unreadable reply. Try again.");
      }
      if (!data || typeof data !== "object") {
        throw new CloudError(502, "upstream_error", "The Trust5 Managed AI provider sent an empty reply. Try again.");
      }
      const usage = data.usage && typeof data.usage === "object" ? data.usage : {};
      const tin = Number(usage.prompt_tokens) || tokensInEstimate;
      const tout = Number(usage.completion_tokens) || estimateOutputTokens(data);
      recordAiUsage({ accountId: account.id, workspaceId: ctx.workspace.id, model: aiUpstream.model }, tin, tout);
      return [200, data];
    }

    if (method === "POST" && pathname === "/v1/auth/logout") {
      store.logout(bearer(req));
      return [200, { ok: true }];
    }
    if (method === "POST" && pathname === "/v1/auth/resend-verification") {
      if (account.emailVerified) throw new CloudError(400, "already_verified", "This email is already verified");
      checkRate(emailLimiter, `resend:${account.id}`);
      const { token: verifyToken } = store.createEmailToken(account.id, "verify", 24 * 3600 * 1000);
      const emailSent = await sendMail("verify", account, verifyToken);
      return [200, { ok: true, emailSent, ...(devTokens ? { devToken: verifyToken } : {}) }];
    }
    if (method === "GET" && pathname === "/v1/me") {
      return [200, { account, workspaces: store.listWorkspaces(account.id) }];
    }
    if (method === "POST" && pathname === "/v1/workspaces") {
      return [201, { workspace: store.createWorkspace(account.id, await readJson(req)) }];
    }

    const wsMatch = pathname.match(/^\/v1\/workspaces\/([^/]+)(?:\/(byok|tasks|tasks\/claim|usage|entitlements|checkout))?$/);
    if (wsMatch) {
      const workspaceId = decodeURIComponent(wsMatch[1]);
      const sub = wsMatch[2] || "";
      if (method === "GET" && !sub) {
        const workspace = store.getWorkspace(account.id, workspaceId);
        if (!workspace) throw new CloudError(404, "not_found", "Workspace not found");
        return [200, { workspace }];
      }
      if (sub === "byok" && method === "PUT") {
        return [200, { byok: store.setByok(account.id, workspaceId, await readJson(req)) }];
      }
      if (sub === "byok" && method === "GET") {
        store.requireWorkspace(account.id, workspaceId);
        return [200, { byok: store.getByok(workspaceId) }];
      }
      if (sub === "entitlements" && method === "GET") {
        const ws = store.requireWorkspace(account.id, workspaceId);
        return [200, { entitlements: store.entitlements(ws, query.get("period") || undefined) }];
      }
      if (sub === "checkout" && method === "GET") {
        const ws = store.requireWorkspace(account.id, workspaceId);
        const url = buildCheckoutLink(checkoutUrl, { workspaceId: ws.id, email: account.email });
        return [200, {
          configured: !!url,
          url: url || null,
          plan: "pro",
          planName: "Pro",
          priceLabel: proPrice,
          currentPlan: ws.plan,
        }];
      }
      if (sub === "tasks" && method === "GET") {
        return [200, { tasks: store.listTasks(account.id, workspaceId, { status: query.get("status") || "", limit: query.get("limit") || 100 }) }];
      }
      if (sub === "tasks" && method === "POST") {
        return [201, { task: store.createTask(account.id, workspaceId, await readJson(req)) }];
      }
      if (sub === "tasks/claim" && method === "POST") {
        const body = await readJson(req);
        return [200, { task: store.claimTask(account.id, workspaceId, body) }];
      }
      if (sub === "usage" && method === "GET") {
        return [200, store.usageSummary(account.id, workspaceId, query.get("period") || undefined)];
      }
    }

    const taskMatch = pathname.match(/^\/v1\/tasks\/([^/]+)(?:\/(progress|usage|complete|fail|cancel))?$/);
    if (taskMatch) {
      const taskId = decodeURIComponent(taskMatch[1]);
      const action = taskMatch[2] || "";
      if (method === "GET" && !action) {
        return [200, { task: store.requireTask(account.id, taskId).task }];
      }
      if (method === "POST" && action === "progress") {
        const { text } = await readJson(req);
        return [200, { task: store.updateTaskProgress(account.id, taskId, text) }];
      }
      if (method === "POST" && action === "usage") {
        return [200, store.recordUsage(account.id, taskId, await readJson(req))];
      }
      if (method === "POST" && action === "complete") {
        const { result = "" } = await readJson(req);
        return [200, { task: store.finishTask(account.id, taskId, { status: "done", result }) }];
      }
      if (method === "POST" && action === "fail") {
        const { error = "" } = await readJson(req);
        return [200, { task: store.finishTask(account.id, taskId, { status: "failed", error }) }];
      }
      if (method === "POST" && action === "cancel") {
        return [200, { task: store.finishTask(account.id, taskId, { status: "cancelled" }) }];
      }
    }

    throw new CloudError(404, "not_found", `No route for ${method} ${pathname}`);
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      const pathname = url.pathname;
      const method = req.method || "GET";
      const isApi = pathname === "/health" || pathname === "/v1" || pathname.startsWith("/v1/");

      // Origin allowlist for browser calls to /v1/* (the extension uses this).
      // Requests without an Origin header (curl, server-to-server, Stripe) pass.
      let corsHeaders = {};
      const origin = req.headers.origin ? String(req.headers.origin) : "";
      if (isApi && origin) {
        const cleanOrigin = origin.replace(/\/+$/, "");
        if (!originSet.has(cleanOrigin)) {
          return send(res, 403, { error: { code: "origin_not_allowed", message: "This origin is not allowed to call the Trust5 Cloud API" } });
        }
        corsHeaders = {
          "access-control-allow-origin": cleanOrigin,
          "access-control-allow-methods": "GET, POST, PUT, OPTIONS",
          "access-control-allow-headers": "authorization, content-type, x-admin-token, stripe-signature",
          "access-control-max-age": "600",
          vary: "Origin",
        };
        if (method === "OPTIONS") {
          res.writeHead(204, { ...corsHeaders, "content-length": "0" });
          res.end();
          return;
        }
      }

      // Static customer UI pages and assets.
      if (method === "GET" || method === "HEAD") {
        if (STATIC_PAGES.has(pathname) || STATIC_ASSETS.has(pathname)) {
          serveStatic(res, pathname, method === "HEAD");
          return;
        }
        if (pathname.startsWith("/ui/") || pathname.startsWith("/app/")) {
          return send(res, 404, { error: { code: "not_found", message: "Not found" } });
        }
      }

      const result = await route(method, pathname, url.searchParams, req, res, corsHeaders);
      if (result === null || result === undefined) return;
      if (result.stream) {
        await pipeAiStream(res, result, corsHeaders);
        return;
      }
      const [status, body] = result;
      return send(res, status, body, corsHeaders);
    } catch (e) {
      if (e instanceof CloudError) {
        const extra = e.retryAfter ? { "retry-after": String(e.retryAfter) } : {};
        return send(res, e.status, { error: { code: e.code, message: e.message } }, extra);
      }
      if (!quiet) console.error(e);
      return send(res, 500, { error: { code: "internal", message: "Internal cloud service error" } });
    }
  });

  function listen(port = 0, host = "127.0.0.1") {
    return new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => {
        const addr = server.address();
        resolve({ port: addr.port, host: addr.address, url: `http://${addr.address}:${addr.port}` });
      });
    });
  }

  async function close() {
    await new Promise((r) => server.close(r));
    store.close();
  }

  return { server, listen, close, store, dataDir: dir };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const port = Number(process.env.TRUST5_CLOUD_PORT || 47810);
  const dataDir = process.env.TRUST5_CLOUD_DATA_DIR || join(process.cwd(), ".cloud-data");
  const secret = process.env.TRUST5_CLOUD_SECRET || "";
  if (!secret) {
    console.error("Set TRUST5_CLOUD_SECRET (at least 16 characters) before starting Trust5 Cloud.");
    process.exit(1);
  }
  const app = createCloudService({ dataDir, secret, quiet: false });
  const info = await app.listen(port, "127.0.0.1");
  console.log(`Trust5 Cloud v${CLOUD_SERVICE_VERSION} on ${info.url}`);
  console.log(`Customer UI: ${info.url}/app`);
  console.log(`Data folder: ${app.dataDir}`);
  if (!process.env.TRUST5_CLOUD_EMAIL_API_KEY) {
    console.log("Email delivery: not configured (set TRUST5_CLOUD_EMAIL_API_KEY). Verification and reset mails are skipped.");
  }
  if (!process.env.TRUST5_CLOUD_CHECKOUT_URL) {
    console.log("Checkout: not configured (set TRUST5_CLOUD_CHECKOUT_URL to a Stripe Payment Link).");
  }
  const stop = async () => { await app.close(); process.exit(0); };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
