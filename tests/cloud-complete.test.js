// Trust5 Cloud v0.3.0 pieces: real email mailer, checkout link + client
// reference fallback, customer web UI, static serving and the extension
// origin allowlist. All run locally against the real HTTP server and
// temporary files; outbound email calls use an injected fake fetch.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCloudService, parseAllowedOrigins } from "../service/cloud-server.mjs";
import { createEmailMailer, renderEmail, DEFAULT_EMAIL_API_URL } from "../service/cloud-email.mjs";
import { planChangeFromEvent, buildCheckoutLink, workspaceIdFromBillingObject, signWebhook } from "../service/cloud-billing.mjs";

const SECRET = "test-cloud-secret-at-least-16";
const ADMIN = "admin-test-token";
const HOOK_SECRET = "whsec_test_secret_value_1234567890";
const EMAIL_KEY = "re_test_secret_key_123456";

function tmpDir() {
  return mkdtempSync(join(tmpdir(), "trust5-cloud-complete-"));
}

async function start(t, opts = {}) {
  const dir = opts.dataDir || tmpDir();
  const app = createCloudService({
    dataDir: dir,
    secret: SECRET,
    adminToken: opts.adminToken ?? ADMIN,
    webhookSecret: opts.webhookSecret ?? HOOK_SECRET,
    mailer: opts.mailer,
    email: opts.email === undefined ? false : opts.email,
    requireEmailVerification: opts.requireEmailVerification || false,
    devTokens: opts.devTokens || false,
    verifyUrl: opts.verifyUrl,
    checkoutUrl: opts.checkoutUrl === undefined ? "" : opts.checkoutUrl,
    proPrice: opts.proPrice,
    allowedOrigins: opts.allowedOrigins || "",
    rateLimit: opts.rateLimit || {},
    quiet: true,
  });
  const info = await app.listen(0);
  t.after(async () => {
    await app.close();
    if (!opts.keep) rmSync(dir, { recursive: true, force: true });
  });
  const call = async (method, path, body, token, extra = {}) => {
    const res = await fetch(`${info.url}${path}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...extra,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
    return { status: res.status, body: parsed, headers: res.headers, text };
  };
  return { app, dir, url: info.url, call };
}

async function postWebhook(url, rawBody, header) {
  const res = await fetch(`${url}/v1/billing/webhook`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(header ? { "stripe-signature": header } : {}) },
    body: rawBody,
  });
  return { status: res.status, body: await res.json() };
}

function fakeEmailFetch({ ok = true, status = 200, json = { id: "email_1" }, text = "" } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return {
      ok,
      status,
      json: async () => json,
      text: async () => text || JSON.stringify(json),
    };
  };
  return { calls, fetchImpl };
}

// ── Email templates and mailer ──────────────────────────────────────────────

test("cloud email templates: link and token are escaped, unsafe links are dropped", () => {
  const verify = renderEmail("verify", { link: "https://cloud.example/verify-email?token=abc", token: "abc123" });
  assert.equal(verify.subject, "Verify your Trust5 Cloud email");
  assert.ok(verify.text.includes("https://cloud.example/verify-email?token=abc"));
  assert.ok(verify.text.includes("abc123"));
  assert.ok(verify.html.includes('href="https://cloud.example/verify-email?token=abc"'));
  assert.ok(verify.html.includes("abc123"));

  const reset = renderEmail("reset", { link: "https://cloud.example/reset-password?token=xyz", token: "xyz" });
  assert.equal(reset.subject, "Reset your Trust5 Cloud password");
  assert.ok(reset.text.includes("1 hour"));
  assert.ok(reset.html.includes("Reset password"));

  const nasty = renderEmail("verify", { link: "javascript:alert(1)", token: "<script>alert(1)</script>" });
  assert.ok(!nasty.html.includes("javascript:"), "non-http links are not placed in the mail");
  assert.ok(!nasty.html.includes("<script>"), "token is HTML-escaped");
  assert.ok(nasty.html.includes("&lt;script&gt;"));
});

test("cloud email mailer: calls the provider with the key in a header and returns delivered", async () => {
  const sent = [];
  const fake = fakeEmailFetch({ json: { id: "email_abc" } });
  const logger = { warn: (...a) => sent.push(a.join(" ")) };
  const mailer = createEmailMailer({
    apiKey: EMAIL_KEY,
    from: "Trust5 Cloud <no-reply@example.com>",
    apiUrl: "https://mail.example.test/emails",
    fetchImpl: fake.fetchImpl,
    logger,
  });
  assert.equal(mailer.configured, true);

  const result = await mailer({
    to: "user@example.com",
    kind: "verify",
    token: "tok_verify_1",
    link: "https://cloud.example/verify-email?token=tok_verify_1",
  });
  assert.deepEqual(result, { delivered: true, id: "email_abc" });
  assert.equal(fake.calls.length, 1);
  const c = fake.calls[0];
  assert.equal(c.url, "https://mail.example.test/emails");
  assert.equal(c.init.method, "POST");
  assert.equal(c.init.headers.authorization, `Bearer ${EMAIL_KEY}`);
  assert.equal(c.init.headers["content-type"], "application/json");
  assert.equal(c.body.from, "Trust5 Cloud <no-reply@example.com>");
  assert.deepEqual(c.body.to, ["user@example.com"]);
  assert.equal(c.body.subject, "Verify your Trust5 Cloud email");
  assert.ok(c.body.text.includes("tok_verify_1"));
  assert.ok(c.body.html.includes("https://cloud.example/verify-email?token=tok_verify_1"));
  assert.equal(sent.length, 0, "a successful send logs nothing");
  assert.equal(DEFAULT_EMAIL_API_URL, "https://api.resend.com/emails");

  // Without an explicit subject the reset template is used.
  await mailer({ to: "user@example.com", kind: "reset", token: "tok_reset", link: "https://cloud.example/reset-password?token=tok_reset" });
  assert.equal(fake.calls[1].body.subject, "Reset your Trust5 Cloud password");
});

test("cloud email mailer: no key logs that delivery was skipped and hides the token", async () => {
  const lines = [];
  const logger = { warn: (...a) => lines.push(a.join(" ")) };
  const mailer = createEmailMailer({ apiKey: "", fetchImpl: async () => { throw new Error("must not be called"); }, logger, devTokens: false });
  assert.equal(mailer.configured, false);
  const result = await mailer({ to: "user@example.com", kind: "verify", token: "tok_secret", link: "https://cloud.example/verify-email?token=tok_secret" });
  assert.deepEqual(result, { delivered: false, skipped: true });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /Delivery skipped/);
  assert.ok(!lines[0].includes("tok_secret"), "token is not logged when dev tokens are off");

  const devLines = [];
  const devMailer = createEmailMailer({ apiKey: "", fetchImpl: async () => { throw new Error("must not be called"); }, logger: { warn: (...a) => devLines.push(a.join(" ")) }, devTokens: true });
  await devMailer({ to: "user@example.com", kind: "reset", token: "tok_secret_2", link: "https://cloud.example/reset-password?token=tok_secret_2" });
  assert.ok(devLines.some((l) => l.includes("tok_secret_2")), "dev mode logs the link for local testing");
});

test("cloud email mailer: provider errors surface without leaking the API key", async () => {
  const failing = fakeEmailFetch({ ok: false, status: 422, json: { message: "Invalid from address" } });
  const mailer = createEmailMailer({ apiKey: EMAIL_KEY, from: "bad", apiUrl: "https://mail.example.test/emails", fetchImpl: failing.fetchImpl, logger: { warn() {} } });
  await assert.rejects(
    () => mailer({ to: "a@example.com", kind: "verify", token: "t", link: "https://cloud.example/verify-email?token=t" }),
    (err) => {
      assert.match(err.message, /HTTP 422/);
      assert.match(err.message, /Invalid from address/);
      assert.ok(!err.message.includes(EMAIL_KEY));
      return true;
    },
  );

  // A provider that echoes the key back still does not leak it.
  const echo = fakeEmailFetch({ ok: false, status: 401, text: `bad key ${EMAIL_KEY}` });
  const echoMailer = createEmailMailer({ apiKey: EMAIL_KEY, fetchImpl: echo.fetchImpl, logger: { warn() {} } });
  await assert.rejects(
    () => echoMailer({ to: "a@example.com", kind: "verify", token: "t" }),
    (err) => {
      assert.match(err.message, /HTTP 401/);
      assert.ok(!err.message.includes(EMAIL_KEY));
      assert.match(err.message, /\[redacted\]/);
      return true;
    },
  );

  // Network failure is wrapped and never includes the key.
  const netMailer = createEmailMailer({
    apiKey: EMAIL_KEY,
    fetchImpl: async () => { throw new Error("connect ECONNREFUSED"); },
    logger: { warn() {} },
  });
  await assert.rejects(
    () => netMailer({ to: "a@example.com", kind: "verify", token: "t" }),
    (err) => {
      assert.match(err.message, /Email provider request failed/);
      assert.ok(!err.message.includes(EMAIL_KEY));
      return true;
    },
  );
});

// ── Server email wiring ─────────────────────────────────────────────────────

test("cloud server email: configured mailer sends the verify mail and health reports it", async (t) => {
  const fake = fakeEmailFetch();
  const { call, url } = await start(t, {
    email: { apiKey: EMAIL_KEY, from: "Trust5 Cloud <no-reply@example.com>", apiUrl: "https://mail.example.test/emails", fetchImpl: fake.fetchImpl, logger: { warn() {} } },
    verifyUrl: "https://cloud.example",
  });
  const health = await call("GET", "/health");
  assert.equal(health.body.email, "configured");
  assert.equal(health.body.checkout, "not-configured");
  assert.equal(health.body.customerUi, "/app");

  const signup = await call("POST", "/v1/auth/signup", { email: "mail@example.com", password: "correct horse battery" });
  assert.equal(signup.status, 201);
  assert.equal(signup.body.emailSent, true);
  assert.equal(fake.calls.length, 1);
  assert.equal(fake.calls[0].init.headers.authorization, `Bearer ${EMAIL_KEY}`);
  assert.equal(fake.calls[0].body.from, "Trust5 Cloud <no-reply@example.com>");
  assert.deepEqual(fake.calls[0].body.to, ["mail@example.com"]);
  assert.equal(fake.calls[0].body.subject, "Verify your Trust5 Cloud email");
  // The link in the mail points at the configured verify base URL.
  assert.ok(fake.calls[0].body.text.includes("https://cloud.example/verify-email?token="));
  assert.ok(!JSON.stringify(signup.body).includes(EMAIL_KEY));

  // Forgot-password sends the reset mail with the reset link base.
  const forgot = await call("POST", "/v1/auth/forgot-password", { email: "mail@example.com" });
  assert.equal(forgot.status, 202);
  assert.equal(forgot.body.emailSent, true);
  assert.equal(fake.calls.length, 2);
  assert.equal(fake.calls[1].body.subject, "Reset your Trust5 Cloud password");
  assert.ok(fake.calls[1].body.text.includes("https://cloud.example/reset-password?token="));

  // The mailer health field does not claim configured when email is off.
  const second = await start(t, { mailer: false });
  assert.equal((await second.call("GET", "/health")).body.email, "not-configured");
});

test("cloud server email: provider failure keeps the account and reports emailSent false", async (t) => {
  const failing = fakeEmailFetch({ ok: false, status: 500, json: { message: "provider down" } });
  const { call } = await start(t, {
    email: { apiKey: EMAIL_KEY, from: "Trust5 Cloud <no-reply@example.com>", apiUrl: "https://mail.example.test/emails", fetchImpl: failing.fetchImpl, logger: { warn() {} } },
  });
  const signup = await call("POST", "/v1/auth/signup", { email: "down@example.com", password: "correct horse battery" });
  assert.equal(signup.status, 201);
  assert.equal(signup.body.emailSent, false);
  assert.ok(signup.body.token, "signup still works when mail fails");
  assert.ok(!JSON.stringify(signup.body).includes(EMAIL_KEY));
  // The account still exists.
  const login = await call("POST", "/v1/auth/login", { email: "down@example.com", password: "correct horse battery" });
  assert.equal(login.status, 200);
});

test("cloud server email: TRUST5_CLOUD_EMAIL_* env builds the mailer automatically", async (t) => {
  const keys = ["TRUST5_CLOUD_EMAIL_API_KEY", "TRUST5_CLOUD_EMAIL_FROM", "TRUST5_CLOUD_EMAIL_API_URL"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const fake = fakeEmailFetch();
  try {
    process.env.TRUST5_CLOUD_EMAIL_API_KEY = "re_env_key_123456";
    process.env.TRUST5_CLOUD_EMAIL_FROM = "Trust5 <env@example.com>";
    process.env.TRUST5_CLOUD_EMAIL_API_URL = "https://env-mail.example.test/emails";
    // No explicit `email` option: the server reads the environment.
    const app = createCloudService({ dataDir: tmpDir(), secret: SECRET, adminToken: ADMIN, webhookSecret: HOOK_SECRET, quiet: true, email: { fetchImpl: fake.fetchImpl, logger: { warn() {} } } });
    const info = await app.listen(0);
    t.after(async () => { await app.close(); });
    const health = await (await fetch(`${info.url}/health`)).json();
    assert.equal(health.email, "configured");
    const res = await fetch(`${info.url}/v1/auth/signup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "env@example.com", password: "correct horse battery" }),
    });
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.emailSent, true);
    assert.equal(fake.calls.length, 1);
    assert.equal(fake.calls[0].url, "https://env-mail.example.test/emails");
    assert.equal(fake.calls[0].init.headers.authorization, "Bearer re_env_key_123456");
    assert.equal(fake.calls[0].body.from, "Trust5 <env@example.com>");
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});

// ── Checkout link and billing fallbacks ─────────────────────────────────────

test("cloud billing: payment link client_reference_id and item metadata resolve the workspace", () => {
  // Payment link checkout: no metadata, only client_reference_id.
  const linkCheckout = planChangeFromEvent({
    type: "checkout.session.completed",
    data: { object: { mode: "payment", client_reference_id: "ws-from-link", customer_details: { email: "a@example.com" } } },
  });
  assert.deepEqual(linkCheckout, { workspaceId: "ws-from-link", plan: "pro", reason: "checkout_completed" });

  // metadata.workspaceId wins over client_reference_id.
  const both = planChangeFromEvent({
    type: "checkout.session.completed",
    data: { object: { metadata: { workspaceId: "ws-meta" }, client_reference_id: "ws-ref" } },
  });
  assert.equal(both.workspaceId, "ws-meta");

  // Subscription updated with workspace in subscription item metadata.
  const itemActive = planChangeFromEvent({
    type: "customer.subscription.updated",
    data: { object: { status: "active", items: { data: [{ metadata: { workspaceId: "ws-item", plan: "pro" } }] } } },
  });
  assert.deepEqual(itemActive, { workspaceId: "ws-item", plan: "pro", reason: "subscription_active" });
  const itemCanceled = planChangeFromEvent({
    type: "customer.subscription.updated",
    data: { object: { status: "canceled", items: { data: [{ metadata: { workspaceId: "ws-item" } }] } } },
  });
  assert.equal(itemCanceled.plan, "free");

  // Newer Stripe API nests the subscription under parent.subscription_details.
  const nested = planChangeFromEvent({
    type: "customer.subscription.updated",
    data: { object: { status: "trialing", parent: { subscription_details: { metadata: { workspaceId: "ws-parent" } } } } },
  });
  assert.deepEqual(nested, { workspaceId: "ws-parent", plan: "pro", reason: "subscription_trialing" });

  // The deleted event also reads item / reference fallbacks.
  const deleted = planChangeFromEvent({
    type: "customer.subscription.deleted",
    data: { object: { items: { data: [{ metadata: { workspaceId: "ws-del" } }] } } },
  });
  assert.equal(deleted.workspaceId, "ws-del");
  assert.equal(deleted.plan, "free");

  // No workspace anywhere still returns null.
  assert.equal(planChangeFromEvent({ type: "checkout.session.completed", data: { object: { metadata: {} } } }), null);
  assert.equal(workspaceIdFromBillingObject({ metadata: {}, client_reference_id: "ref-only" }), "ref-only");
});

test("cloud checkout link: adds client_reference_id and prefilled_email safely", () => {
  const url = buildCheckoutLink("https://buy.stripe.com/test_abc123?utm_source=trust5", {
    workspaceId: "ws_1 two",
    email: "buyer+tag@example.com",
  });
  assert.ok(url);
  const u = new URL(url);
  assert.equal(u.origin + u.pathname, "https://buy.stripe.com/test_abc123");
  assert.equal(u.searchParams.get("client_reference_id"), "ws_1 two");
  assert.equal(u.searchParams.get("prefilled_email"), "buyer+tag@example.com");
  assert.equal(u.searchParams.get("utm_source"), "trust5");

  // A configured template can put the id in the path.
  const templated = buildCheckoutLink("https://pay.example.com/start/{WORKSPACE_ID}?plan=pro", { workspaceId: "ws-9" });
  assert.equal(new URL(templated).pathname, "/start/ws-9");
  assert.equal(new URL(templated).searchParams.get("client_reference_id"), "ws-9");

  assert.equal(buildCheckoutLink("", { workspaceId: "ws" }), null);
  assert.equal(buildCheckoutLink("https://buy.stripe.com/x", { workspaceId: "" }), null);
  assert.equal(buildCheckoutLink("javascript:alert(1)", { workspaceId: "ws" }), null);
  assert.equal(buildCheckoutLink("ftp://pay.example.com/x", { workspaceId: "ws" }), null);
  assert.equal(buildCheckoutLink("not a url", { workspaceId: "ws" }), null);
  // No email means no prefilled_email parameter.
  const noMail = buildCheckoutLink("https://buy.stripe.com/x", { workspaceId: "ws" });
  assert.equal(new URL(noMail).searchParams.has("prefilled_email"), false);
});

test("cloud billing webhook: client_reference_id and item metadata change the plan over HTTP", async (t) => {
  const { call, url } = await start(t, { email: false });
  const signup = await call("POST", "/v1/auth/signup", { email: "linkbuyer@example.com", password: "correct horse battery" });
  const token = signup.body.token;
  const workspaceId = signup.body.workspace.id;

  // A Payment Link checkout has no metadata, only client_reference_id.
  const checkout = { id: "evt_link_1", type: "checkout.session.completed", data: { object: { mode: "payment", client_reference_id: workspaceId } } };
  const raw = JSON.stringify(checkout);
  const ok = await postWebhook(url, raw, signWebhook(raw, HOOK_SECRET));
  assert.equal(ok.status, 200);
  assert.equal(ok.body.workspace.plan, "pro");
  assert.equal((await call("GET", "/v1/me", undefined, token)).body.workspaces[0].plan, "pro");

  // The subscription update carries the workspace in item metadata and cancels.
  const canceled = {
    id: "evt_link_2",
    type: "customer.subscription.updated",
    data: { object: { status: "canceled", items: { data: [{ metadata: { workspaceId } }] } } },
  };
  const raw2 = JSON.stringify(canceled);
  const down = await postWebhook(url, raw2, signWebhook(raw2, HOOK_SECRET));
  assert.equal(down.status, 200);
  assert.equal(down.body.workspace.plan, "free");

  // Nested subscription metadata re-activates Pro.
  const reactivated = {
    id: "evt_link_3",
    type: "customer.subscription.updated",
    data: { object: { status: "active", client_reference_id: workspaceId, items: { data: [{ metadata: {} }] } } },
  };
  const raw3 = JSON.stringify(reactivated);
  const up = await postWebhook(url, raw3, signWebhook(raw3, HOOK_SECRET));
  assert.equal(up.body.workspace.plan, "pro");
});

// ── Checkout route and page ─────────────────────────────────────────────────

test("cloud checkout: config route and workspace checkout link", async (t) => {
  const { call, url } = await start(t, {
    email: false,
    checkoutUrl: "https://buy.stripe.com/test_link_1?utm_source=trust5",
    proPrice: "€19/month",
  });
  const health = await call("GET", "/health");
  assert.equal(health.body.checkout, "configured");

  const config = await call("GET", "/v1/billing/config");
  assert.equal(config.status, 200);
  assert.deepEqual(config.body, { configured: true, plan: "pro", planName: "Pro", priceLabel: "€19/month", webhookConfigured: true });

  const a = await call("POST", "/v1/auth/signup", { email: "a@example.com", password: "correct horse battery" });
  const b = await call("POST", "/v1/auth/signup", { email: "b@example.com", password: "correct horse battery" });
  const wsId = a.body.workspace.id;

  assert.equal((await call("GET", `/v1/workspaces/${wsId}/checkout`)).status, 401, "needs a session");
  assert.equal((await call("GET", `/v1/workspaces/${wsId}/checkout`, undefined, b.body.token)).status, 404, "another account cannot ask");

  const link = await call("GET", `/v1/workspaces/${wsId}/checkout`, undefined, a.body.token);
  assert.equal(link.status, 200);
  assert.equal(link.body.configured, true);
  assert.equal(link.body.plan, "pro");
  assert.equal(link.body.priceLabel, "€19/month");
  assert.equal(link.body.currentPlan, "free");
  const u = new URL(link.body.url);
  assert.equal(u.origin + u.pathname, "https://buy.stripe.com/test_link_1");
  assert.equal(u.searchParams.get("client_reference_id"), wsId);
  assert.equal(u.searchParams.get("prefilled_email"), "a@example.com");
  assert.equal(u.searchParams.get("utm_source"), "trust5");

  // Without a configured checkout URL the route reports it clearly.
  const plain = await start(t, { email: false, checkoutUrl: "" });
  assert.equal((await plain.call("GET", "/health")).body.checkout, "not-configured");
  assert.equal((await plain.call("GET", "/v1/billing/config")).body.configured, false);
  const s = await plain.call("POST", "/v1/auth/signup", { email: "c@example.com", password: "correct horse battery" });
  const none = await plain.call("GET", `/v1/workspaces/${s.body.workspace.id}/checkout`, undefined, s.body.token);
  assert.equal(none.status, 200);
  assert.equal(none.body.configured, false);
  assert.equal(none.body.url, null);

  // The static checkout page and its script are served.
  const page = await fetch(`${url}/checkout?workspace=abc`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type"), /text\/html/);
  const html = await page.text();
  assert.ok(html.includes("/ui/checkout.js"));
  assert.ok(html.includes("Trust5"));
  const js = await fetch(`${url}/ui/checkout.js`);
  assert.equal(js.status, 200);
  assert.match(js.headers.get("content-type"), /javascript/);
  const code = await js.text();
  assert.ok(code.includes("Free"));
  assert.ok(code.includes("Pro"));
  assert.ok(code.includes("Continue to checkout"));
  assert.ok(code.includes("TRUST5_CLOUD_CHECKOUT_URL"), "unconfigured state names the missing setting");
  assert.ok(!code.includes("innerHTML"));
});

// ── Customer UI and static serving ──────────────────────────────────────────

test("cloud customer UI: pages and assets are served with CSP and no inline script", async (t) => {
  const { url } = await start(t, { email: false });

  for (const path of ["/", "/app", "/app/", "/verify-email", "/verify-email?token=abc", "/reset-password", "/reset-password?token=abc"]) {
    const res = await fetch(`${url}${path}`);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get("content-type"), /text\/html/, path);
    const csp = res.headers.get("content-security-policy") || "";
    assert.ok(csp.includes("default-src 'self'"), `${path} has CSP`);
    assert.ok(csp.includes("script-src 'self'"), `${path} limits scripts`);
    assert.ok(csp.includes("frame-ancestors 'none'"), `${path} cannot be framed`);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    const body = await res.text();
    assert.ok(body.includes("/ui/app.js"), `${path} loads the UI script`);
    assert.ok(!/<script(?![^>]*\bsrc=)/i.test(body), "no inline script tags");
    assert.ok(!/\son[a-z]+\s*=/i.test(body), "no inline event handlers");
    assert.ok(!/https?:\/\//.test(body.replace(/https:\/\/[^\s"']*modelcontextprotocol[^\s"']*/g, "")), "no external resources");
  }

  const js = await fetch(`${url}/ui/app.js`);
  assert.equal(js.status, 200);
  assert.match(js.headers.get("content-type"), /javascript/);
  const code = await js.text();
  for (const endpoint of [
    "/v1/auth/signup",
    "/v1/auth/login",
    "/v1/auth/logout",
    "/v1/auth/forgot-password",
    "/v1/auth/reset-password",
    "/v1/auth/verify-email",
    "/v1/auth/resend-verification",
    "/v1/me",
    "/v1/workspaces/",
    "/v1/tasks/",
  ]) {
    assert.ok(code.includes(endpoint), `UI calls ${endpoint}`);
  }
  assert.ok(code.includes("/checkout?workspace="), "dashboard links to checkout");
  assert.ok(code.includes("textContent"), "UI writes text with textContent");
  assert.ok(!code.includes("innerHTML"), "UI never uses innerHTML");
  assert.ok(!code.includes("document.write"), "UI never uses document.write");
  assert.ok(!/\beval\s*\(/.test(code), "UI never uses eval");
  assert.ok(!/https?:\/\//.test(code), "UI calls only its own origin");

  const css = await fetch(`${url}/ui/app.css`);
  assert.equal(css.status, 200);
  assert.match(css.headers.get("content-type"), /text\/css/);

  const head = await fetch(`${url}/app`, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");

  // Unknown UI files and deep paths are 404 JSON, not server files.
  assert.equal((await fetch(`${url}/ui/nope.js`)).status, 404);
  // Path traversal attempts never return a server file (they fall through to
  // the API's 401/404, never a 200 with source).
  for (const bad of [`${url}/ui/%2e%2e/cloud-server.mjs`, `${url}/ui/../cloud-server.mjs`, `${url}/cloud-server.mjs`]) {
    const res = await fetch(bad);
    assert.notEqual(res.status, 200, bad);
    assert.ok(!(await res.text()).includes("createCloudService"), bad);
  }
  assert.equal((await fetch(`${url}/ui/nope.js`)).status, 404);
  assert.equal((await fetch(`${url}/app/secret`)).status, 404);
});

test("cloud customer UI: full API flow the page uses works end to end", async (t) => {
  const { call } = await start(t, { email: false, devTokens: true, requireEmailVerification: true });
  // Sign up with verification required: no session yet, dev token returned.
  const signup = await call("POST", "/v1/auth/signup", { email: "flow@example.com", password: "correct horse battery", name: "Flow" });
  assert.equal(signup.status, 201);
  assert.equal(signup.body.verificationRequired, true);
  assert.equal(signup.body.token, undefined);
  assert.ok(signup.body.devToken, "dev token lets the local UI verify without email");

  // The verify page posts the token and marks the email verified.
  const verified = await call("POST", "/v1/auth/verify-email", { token: signup.body.devToken });
  assert.equal(verified.status, 200);
  assert.equal(verified.body.account.emailVerified, true);

  const login = await call("POST", "/v1/auth/login", { email: "flow@example.com", password: "correct horse battery" });
  assert.equal(login.status, 200);
  const token = login.body.token;

  // Dashboard loads: account, workspace, usage and tasks.
  const me = await call("GET", "/v1/me", undefined, token);
  assert.equal(me.status, 200);
  const wsId = me.body.workspaces[0].id;
  const ws = await call("GET", `/v1/workspaces/${wsId}`, undefined, token);
  assert.equal(ws.body.workspace.entitlements.planName, "Free");
  const usage = await call("GET", `/v1/workspaces/${wsId}/usage`, undefined, token);
  assert.equal(usage.body.entitlements.limits.tasksPerMonth, 20);

  // New task form creates, lists and can cancel a task.
  const created = await call("POST", `/v1/workspaces/${wsId}/tasks`, { title: "UI task", prompt: "Say hello", runner: "free" }, token);
  assert.equal(created.status, 201);
  const list = await call("GET", `/v1/workspaces/${wsId}/tasks`, undefined, token);
  assert.equal(list.body.tasks.length, 1);
  assert.equal(list.body.tasks[0].title, "UI task");
  const cancel = await call("POST", `/v1/tasks/${created.body.task.id}/cancel`, {}, token);
  assert.equal(cancel.status, 200);
  assert.equal(cancel.body.task.status, "cancelled");

  // Forgot password never reveals whether the account exists.
  const known = await call("POST", "/v1/auth/forgot-password", { email: "flow@example.com" });
  const unknown = await call("POST", "/v1/auth/forgot-password", { email: "nobody@example.com" });
  assert.equal(known.status, 202);
  assert.equal(unknown.status, 202);
  assert.equal(unknown.body.ok, true);

  // Sign out ends the session.
  const out = await call("POST", "/v1/auth/logout", undefined, token);
  assert.equal(out.status, 200);
  assert.equal((await call("GET", "/v1/me", undefined, token)).status, 401);
});

// ── Extension origin allowlist (CORS) ───────────────────────────────────────

test("cloud CORS: allowed extension origins get headers and preflight, others are refused", async (t) => {
  const ext = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
  const web = "https://app.example.com";
  const { call, url } = await start(t, { email: false, allowedOrigins: `${ext}, ${web}/, *` });

  const preflight = await fetch(`${url}/v1/auth/login`, { method: "OPTIONS", headers: { origin: ext, "access-control-request-method": "POST", "access-control-request-headers": "authorization, content-type" } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), ext);
  assert.match(preflight.headers.get("access-control-allow-methods"), /POST/);
  assert.match(preflight.headers.get("access-control-allow-headers"), /authorization/);
  assert.match(preflight.headers.get("access-control-allow-headers"), /content-type/);
  assert.ok(preflight.headers.get("vary").includes("Origin"));

  // An allowed web origin also works (trailing slash in config is trimmed).
  const webPre = await fetch(`${url}/v1/me`, { method: "OPTIONS", headers: { origin: web } });
  assert.equal(webPre.status, 204);
  assert.equal(webPre.headers.get("access-control-allow-origin"), web);

  // A wildcard in the setting does not become "*" and an unknown origin is refused.
  const star = await fetch(`${url}/v1/me`, { method: "OPTIONS", headers: { origin: "*" } });
  assert.equal(star.status, 403);
  assert.equal(star.headers.get("access-control-allow-origin"), null);
  const evil = await fetch(`${url}/v1/me`, { method: "OPTIONS", headers: { origin: "chrome-extension://evil" } });
  assert.equal(evil.status, 403);
  assert.equal(evil.headers.get("access-control-allow-origin"), null);

  // Disallowed origin on a state-changing request is refused before auth.
  const signupBody = JSON.stringify({ email: "cors@example.com", password: "correct horse battery" });
  const blocked = await fetch(`${url}/v1/auth/signup`, {
    method: "POST",
    headers: { origin: "https://evil.example", "content-type": "application/json" },
    body: signupBody,
  });
  assert.equal(blocked.status, 403);
  assert.equal((await blocked.json()).error.code, "origin_not_allowed");

  // Allowed origin signs up (extension sign-in) and reads /v1/me with the header.
  const signup = await fetch(`${url}/v1/auth/signup`, {
    method: "POST",
    headers: { origin: ext, "content-type": "application/json" },
    body: signupBody,
  });
  assert.equal(signup.status, 201);
  assert.equal(signup.headers.get("access-control-allow-origin"), ext);
  const { token } = await signup.json();
  const me = await fetch(`${url}/v1/me`, { headers: { origin: ext, authorization: `Bearer ${token}` } });
  assert.equal(me.status, 200);
  assert.equal(me.headers.get("access-control-allow-origin"), ext);
  assert.equal(me.headers.get("vary"), "Origin");

  // Requests without an Origin (server-to-server, webhook, curl) still pass.
  const plain = await call("GET", "/v1/me", undefined, token);
  assert.equal(plain.status, 200);
  assert.equal(plain.headers.get("access-control-allow-origin"), null);

  // Preflight to a non-API path is not treated as CORS.
  const page = await fetch(`${url}/app`, { headers: { origin: ext } });
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("access-control-allow-origin"), null);

  // Parsing rules: "*" and path-bearing or malformed values are dropped.
  const parsed = parseAllowedOrigins("*, chrome-extension://abc, https://ok.example/path, https://ok2.example/, not-an-origin, http://localhost:3000");
  assert.deepEqual([...parsed].sort(), ["chrome-extension://abc", "http://localhost:3000", "https://ok2.example"]);
});
