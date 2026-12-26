// Tests for the loop extras: GitHub issues, CI status and comments, the user
// notification webhook, and Twilio texts. Pure helpers, tool calls against a
// fake fetch, gating and the Settings controls.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildNotifyRequest,
  clampNotifyText,
  normalizeNotifySettings,
  notifyConfigured,
  webhookUrlOk,
  NOTIFY_TEXT_MAX,
} from "../src/common/notify.js";
import {
  TWILIO_API_BASE,
  buildSmsRequest,
  formatSmsList,
  normalizePhone,
  normalizeSmsMessage,
  normalizeSmsSettings,
  phoneOk,
  smsConfigured,
} from "../src/common/sms.js";
import { executeNotifyTool } from "../src/background/notify.js";
import { executeSmsTool } from "../src/background/sms-tools.js";
import { executeGithubTool } from "../src/background/github-tools.js";
import { selectTools, noteOutcome } from "../src/background/agent.js";
import { maskWebhook } from "../src/background/notify.js";
import { smsAuthHeader } from "../src/common/sms.js";
import { externalTools } from "../src/background/external.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function mockFetch(handler) {
  const calls = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    const rawBody = opts.body;
    let body = rawBody;
    try {
      if (opts.headers && String(opts.headers["Content-Type"] || "").includes("json") && typeof rawBody === "string") {
        body = JSON.parse(rawBody);
      }
    } catch {
      body = rawBody;
    }
    const call = { url: String(url), method: opts.method || "GET", headers: opts.headers || {}, body, rawBody };
    calls.push(call);
    const out = handler(call) || {};
    const status = out.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => (out.raw !== undefined ? String(out.raw) : JSON.stringify(out.json ?? {})),
    };
  };
  return {
    calls,
    restore: () => {
      globalThis.fetch = orig;
    },
  };
}

const GITHUB = { enabled: true, token: "github_pat_test", repo: "acme/site", branch: "main" };
const NOTIFY = { enabled: true, webhookUrl: "https://hooks.slack.com/services/T000/B000/XXX" };
const SMS = { enabled: true, accountSid: "AC" + "1234567890abcdef1234567890abcdef", authToken: "tw_secret_token", fromNumber: "+15550001111" };

// ------------------------------------------------------------ notifications

test("notification settings use https (or local http) and pick the right payload", () => {
  assert.equal(webhookUrlOk("https://hooks.slack.com/services/a/b/c"), true);
  assert.equal(webhookUrlOk("http://localhost:9000/hook"), true);
  assert.equal(webhookUrlOk("http://127.0.0.1/hook"), true);
  assert.equal(webhookUrlOk("http://example.com/hook"), false);
  assert.equal(webhookUrlOk("javascript:alert(1)"), false);
  assert.equal(webhookUrlOk(""), false);
  assert.equal(normalizeNotifySettings({ enabled: true, webhookUrl: " https://x.test/h " }).webhookUrl, "https://x.test/h");
  assert.equal(notifyConfigured({ enabled: true, webhookUrl: "https://x.test/h" }), true);
  assert.equal(notifyConfigured({ enabled: true, webhookUrl: "http://x.test/h" }), false);
  assert.equal(notifyConfigured({ enabled: false, webhookUrl: "https://x.test/h" }), false);

  const slack = buildNotifyRequest(NOTIFY, "Loop finished: PR #7 open");
  assert.equal(slack.method, "POST");
  assert.equal(slack.url, NOTIFY.webhookUrl);
  assert.equal(slack.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(slack.body), { text: "Loop finished: PR #7 open" });

  const discord = buildNotifyRequest({ enabled: true, webhookUrl: "https://discord.com/api/webhooks/1/abc" }, "Tests pass");
  const dp = JSON.parse(discord.body);
  assert.equal(dp.content, "Tests pass");
  assert.deepEqual(dp.allowed_mentions, { parse: [] });
  assert.equal(dp.text, undefined);

  const long = clampNotifyText("x".repeat(NOTIFY_TEXT_MAX + 50));
  assert.equal(long.length, NOTIFY_TEXT_MAX);
  assert.ok(long.endsWith("…"));
});

test("notify_user posts to the webhook, maps errors and stays quiet when off", async () => {
  const f = mockFetch((c) => {
    if (c.url.includes("slack")) return { status: 200, raw: "ok" };
    return { status: 404, raw: "no service" };
  });
  try {
    const off = await executeNotifyTool("notify_user", { message: "hi" }, { enabled: false, webhookUrl: NOTIFY.webhookUrl });
    assert.equal(off.ok, false);
    assert.match(off.error, /not set up/);
    assert.equal(f.calls.length, 0);
    const sent = await executeNotifyTool("notify_user", { message: "Loop done: 2 issues, PR #7" }, NOTIFY);
    assert.equal(sent.ok, true);
    assert.match(sent.text, /Message sent/);
    assert.equal(f.calls[0].method, "POST");
    assert.deepEqual(JSON.parse(f.calls[0].rawBody), { text: "Loop done: 2 issues, PR #7" });
    const bad = await executeNotifyTool("notify_user", { message: "hi" }, { enabled: true, webhookUrl: "https://hooks.discord.com/api/webhooks/1/x" });
    assert.equal(bad.ok, false);
    assert.match(bad.error, /HTTP 404/);
    const empty = await executeNotifyTool("notify_user", { message: "   " }, NOTIFY);
    assert.equal(empty.ok, false);
    assert.match(empty.error, /short message/);
    // A webhook URL that is not https is never called.
    const before = f.calls.length;
    const unsafe = await executeNotifyTool("notify_user", { message: "hi" }, { enabled: true, webhookUrl: "http://evil.test/x" });
    assert.equal(unsafe.ok, false);
    assert.equal(f.calls.length, before, "no request for a bad URL");
  } finally {
    f.restore();
  }
});

// --------------------------------------------------------------------- sms

test("sms settings clean phone numbers and build Twilio requests with Basic auth", () => {
  assert.equal(normalizePhone(" +1 (555) 000-1111 "), "+15550001111");
  assert.equal(normalizePhone("0044 20 7946 0958"), "+442079460958");
  assert.equal(phoneOk("+15550001111"), true);
  assert.equal(phoneOk("5550001111"), false);
  assert.equal(phoneOk("+1"), false);
  const s = normalizeSmsSettings(SMS);
  assert.equal(s.fromNumber, "+15550001111");
  assert.equal(smsConfigured(SMS), true);
  assert.equal(smsConfigured({ ...SMS, fromNumber: "not a number" }), false);
  assert.equal(smsConfigured({ ...SMS, enabled: false }), false);
  const req = buildSmsRequest(s, "GET", "/Messages.json?To=%2B15550001111");
  assert.equal(req.url, `${TWILIO_API_BASE}/Accounts/${SMS.accountSid}/Messages.json?To=%2B15550001111`);
  assert.equal(req.headers.Authorization, "Basic " + btoa(`${SMS.accountSid}:tw_secret_token`));
  const post = buildSmsRequest(s, "POST", "/Messages.json", { From: "+15550001111", To: "+15559998888", Body: "Hi there" });
  assert.equal(post.headers["Content-Type"], "application/x-www-form-urlencoded");
  const form = new URLSearchParams(post.body);
  assert.equal(form.get("From"), "+15550001111");
  assert.equal(form.get("To"), "+15559998888");
  assert.equal(form.get("Body"), "Hi there");
  const msg = normalizeSmsMessage({ sid: "SM1", from: "+15559998888", to: "+15550001111", body: "Your code is 482913", date_sent: "2026-12-26T10:00:00Z", direction: "inbound" });
  assert.equal(msg.text, "Your code is 482913");
  assert.match(formatSmsList([msg]), /1\. From: \+15559998888/);
  assert.match(formatSmsList([msg]), /482913/);
  assert.match(formatSmsList([]), /No text messages found/);
});

test("sms_list reads codes for the agent's number and sms_send posts a form", async () => {
  const f = mockFetch((c) => {
    if (c.method === "GET" && c.url.includes("/Messages.json?")) {
      return {
        json: {
          messages: [
            { sid: "SM1", from: "+15559998888", to: "+15550001111", body: "TrustFive code: 482913", date_sent: "2026-12-26T10:00:00Z", direction: "inbound" },
          ],
        },
      };
    }
    if (c.method === "POST" && c.url.endsWith("/Messages.json")) return { status: 201, json: { sid: "SM2", status: "queued" } };
    return { status: 401, json: { message: "Authenticate" } };
  });
  try {
    const list = await executeSmsTool("sms_list", { limit: 5, from: "+1 555 999 8888" }, SMS);
    assert.equal(list.ok, true, list.error);
    assert.equal(list.messages.length, 1);
    assert.match(list.text, /482913/);
    const q = new URL(f.calls[0].url).searchParams;
    assert.equal(q.get("To"), "+15550001111");
    assert.equal(q.get("From"), "+15559998888");
    assert.equal(q.get("PageSize"), "5");
    assert.equal(f.calls[0].headers.Authorization, "Basic " + btoa(`${SMS.accountSid}:tw_secret_token`));

    const sent = await executeSmsTool("sms_send", { to: "+1 555 999 7777", text: "Build loop done." }, SMS);
    assert.equal(sent.ok, true, sent.error);
    assert.equal(sent.sid, "SM2");
    const post = f.calls.find((c) => c.method === "POST");
    const form = new URLSearchParams(post.rawBody);
    assert.equal(form.get("From"), "+15550001111");
    assert.equal(form.get("To"), "+15559997777");
    assert.equal(form.get("Body"), "Build loop done.");

    const badTo = await executeSmsTool("sms_send", { to: "12345", text: "x" }, SMS);
    assert.equal(badTo.ok, false);
    assert.match(badTo.error, /full phone number/);
    const badFrom = await executeSmsTool("sms_list", { from: "nope" }, SMS);
    assert.equal(badFrom.ok, false);
    assert.match(badFrom.error, /full phone number/);
    const off = await executeSmsTool("sms_list", {}, { ...SMS, enabled: false });
    assert.equal(off.ok, false);
    assert.match(off.error, /not set up/);
    assert.equal(JSON.stringify(sent).includes("tw_secret_token"), false);
  } finally {
    f.restore();
  }
});

test("sms auth errors are clear and never echo the token", async () => {
  const f = mockFetch(() => ({ status: 401, json: { message: "Authenticate", code: 20003 } }));
  try {
    const out = await executeSmsTool("sms_list", {}, SMS);
    assert.equal(out.ok, false);
    assert.match(out.error, /Twilio error 401/);
    assert.match(out.error, /Account SID and auth token/);
    assert.equal(out.error.includes("tw_secret_token"), false);
  } finally {
    f.restore();
  }
});

// ------------------------------------------------------------- github extras

test("github issues: create, list without pull requests, and avoid duplicates", async () => {
  const f = mockFetch((c) => {
    if (c.method === "POST" && c.url.endsWith("/repos/acme/site/issues")) {
      return { status: 201, json: { number: 3, html_url: "https://github.com/acme/site/issues/3" } };
    }
    if (c.method === "GET" && c.url.includes("/repos/acme/site/issues?")) {
      return {
        json: [
          { number: 4, title: "A pull request", state: "open", html_url: "https://github.com/acme/site/pull/4", pull_request: {} },
          { number: 3, title: "Sign-up button does nothing", state: "open", labels: [{ name: "bug" }, { name: "qa" }], html_url: "https://github.com/acme/site/issues/3" },
        ],
      };
    }
    return { status: 404, json: { message: "Not Found" } };
  });
  try {
    const made = await executeGithubTool(
      "github_create_issue",
      { title: "Sign-up button does nothing", body: "Steps: open /signup\nExpected: account created\nActual: nothing happens", labels: "bug, qa" },
      GITHUB,
    );
    assert.equal(made.ok, true, made.error);
    assert.equal(made.number, 3);
    assert.match(made.text, /Opened issue #3/);
    const post = f.calls.find((c) => c.method === "POST");
    assert.equal(post.body.title, "Sign-up button does nothing");
    assert.deepEqual(post.body.labels, ["bug", "qa"]);
    assert.match(post.body.body, /Expected: account created/);

    const list = await executeGithubTool("github_list_issues", { state: "open", limit: 5 }, GITHUB);
    assert.equal(list.ok, true, list.error);
    assert.equal(list.issues.length, 1, "pull requests are not issues here");
    assert.equal(list.issues[0].number, 3);
    assert.deepEqual(list.issues[0].labels, ["bug", "qa"]);
    assert.match(list.text, /#3 Sign-up button does nothing \[open, bug, qa\]/);
    const q = new URL(f.calls.find((c) => c.method === "GET").url).searchParams;
    assert.equal(q.get("state"), "open");
    assert.equal(q.get("per_page"), "15", "asks for extra rows because pull requests share the endpoint");

    const noTitle = await executeGithubTool("github_create_issue", { body: "x" }, GITHUB);
    assert.equal(noTitle.ok, false);
    assert.match(noTitle.error, /title/);
  } finally {
    f.restore();
  }
});

test("github CI status reads workflow runs for a branch, and github_comment posts a comment", async () => {
  const f = mockFetch((c) => {
    if (c.method === "GET" && c.url.includes("/actions/runs?")) {
      return {
        json: {
          workflow_runs: [
            { name: "Tests", status: "completed", conclusion: "failure", head_branch: "fix/signup", html_url: "https://github.com/acme/site/actions/runs/1", created_at: "2026-12-26T10:00:00Z" },
            { name: "Deploy preview", status: "in_progress", conclusion: null, head_branch: "fix/signup", html_url: "https://github.com/acme/site/actions/runs/2" },
          ],
        },
      };
    }
    if (c.method === "GET" && c.url.includes("/actions/runs?")) return { json: { workflow_runs: [] } };
    if (c.method === "POST" && c.url.endsWith("/issues/7/comments")) {
      return { status: 201, json: { id: 99, html_url: "https://github.com/acme/site/pull/7#issuecomment-99" } };
    }
    return { status: 404, json: { message: "Not Found" } };
  });
  try {
    const ci = await executeGithubTool("github_ci_status", { branch: "fix/signup" }, GITHUB);
    assert.equal(ci.ok, true, ci.error);
    assert.equal(ci.runs.length, 2);
    assert.equal(ci.runs[0].conclusion, "failure");
    assert.match(ci.text, /Tests: completed \(failure\)/);
    assert.match(ci.text, /Deploy preview: in_progress/);
    const q = new URL(f.calls[0].url).searchParams;
    assert.equal(q.get("branch"), "fix/signup");
    assert.equal(q.get("per_page"), "5");

    const def = await executeGithubTool("github_ci_status", {}, GITHUB);
    assert.equal(def.ok, true, def.error);
    assert.equal(new URL(f.calls[1].url).searchParams.get("branch"), "main");

    const comment = await executeGithubTool("github_comment", { number: 7, body: "Re-tested after the fix: sign-up works now." }, GITHUB);
    assert.equal(comment.ok, true, comment.error);
    assert.match(comment.text, /Commented on #7/);
    const post = f.calls.find((c) => c.method === "POST");
    assert.equal(post.body.body, "Re-tested after the fix: sign-up works now.");
    const badNum = await executeGithubTool("github_comment", { number: 0, body: "x" }, GITHUB);
    assert.equal(badNum.ok, false);
    assert.match(badNum.error, /number/);
    const badNum2 = await executeGithubTool("github_comment", { number: "7abc", body: "x" }, GITHUB);
    assert.equal(badNum2.ok, false);
    assert.match(badNum2.error, /number/);
    const noBody = await executeGithubTool("github_comment", { number: 7, body: "  " }, GITHUB);
    assert.equal(noBody.ok, false);
    assert.match(noBody.error, /comment text/);
  } finally {
    f.restore();
  }
});

test("empty CI runs and missing issues read clearly", async () => {
  const f = mockFetch(() => ({ json: { workflow_runs: [] } }));
  try {
    const ci = await executeGithubTool("github_ci_status", { branch: "new-branch" }, GITHUB);
    assert.equal(ci.ok, true);
    assert.deepEqual(ci.runs, []);
    assert.match(ci.text, /No GitHub Actions runs found for branch new-branch/);
  } finally {
    f.restore();
  }
  const f2 = mockFetch(() => ({ json: [] }));
  try {
    const list = await executeGithubTool("github_list_issues", {}, GITHUB);
    assert.equal(list.ok, true);
    assert.match(list.text, /No open issues found/);
  } finally {
    f2.restore();
  }
});

// ------------------------------------------------------------------ gating

// ------------------------------------------------------- audit regressions

test("github_read_file defaults to the base branch from Settings", async () => {
  const f = mockFetch((c) => {
    if (c.url.endsWith("/contents/README.md?ref=main")) {
      return { json: { type: "file", path: "README.md", sha: "s1", content: btoa("hello"), size: 5 } };
    }
    if (c.url.endsWith("/contents/README.md?ref=dev")) {
      return { json: { type: "file", path: "README.md", sha: "s2", content: btoa("dev"), size: 3 } };
    }
    return { status: 404, json: { message: "Not Found" } };
  });
  try {
    const out = await executeGithubTool("github_read_file", { path: "README.md" }, GITHUB);
    assert.equal(out.ok, true, out.error);
    assert.equal(f.calls[0].url.endsWith("/contents/README.md?ref=main"), true);
    assert.match(out.text, /hello/);
    const dev = await executeGithubTool("github_read_file", { path: "README.md", ref: "dev" }, GITHUB);
    assert.equal(dev.ok, true, dev.error);
    assert.match(dev.text, /dev/);
  } finally {
    f.restore();
  }
});

test("CI polling with wait between checks is not flagged as a stuck loop", () => {
  const outcomes = [];
  const stuckPair = new Set();
  const waitSig = JSON.stringify(["wait", { seconds: 10 }]);
  const ciSig = JSON.stringify(["github_ci_status", { branch: "fix/x" }]);
  const waitRes = { ok: true, waited_seconds: 10 };
  const ciRes = { ok: true, runs: [{ name: "Tests", status: "in_progress", conclusion: "" }] };
  for (let i = 0; i < 4; i++) {
    noteOutcome(outcomes, stuckPair, waitSig, waitRes);
    noteOutcome(outcomes, stuckPair, ciSig, ciRes);
  }
  assert.equal(stuckPair.size, 0, "wait + CI status is a patience pair, not a loop");

  const smsSig = JSON.stringify(["sms_list", {}]);
  for (let i = 0; i < 3; i++) {
    noteOutcome(outcomes, stuckPair, waitSig, waitRes);
    noteOutcome(outcomes, stuckPair, smsSig, { ok: true, messages: [] });
  }
  assert.equal(stuckPair.size, 0, "waiting for a text code is a patience pair too");

  // A page click that changes nothing, followed by an unchanged read, is still
  // a stuck loop and must keep being caught.
  const clickSig = JSON.stringify(["click_element", { ref: 1 }]);
  const readSig = JSON.stringify(["read_page", {}]);
  const readRes = { ok: true, elements: [{ ref: 1, name: "Go" }] };
  for (let i = 0; i < 3; i++) {
    noteOutcome(outcomes, stuckPair, clickSig, { ok: true, clicked: "Go" });
    noteOutcome(outcomes, stuckPair, readSig, readRes);
  }
  assert.ok(stuckPair.has(clickSig));
  assert.ok(stuckPair.has(readSig));
});

test("webhook messages cannot ping a whole channel, and errors never echo the URL", async () => {
  const slack = buildNotifyRequest({ enabled: true, webhookUrl: NOTIFY.webhookUrl }, "Done <!channel> <!here> @everyone <@U123> mail me at a@here.com");
  const text = JSON.parse(slack.body).text;
  assert.equal(text.includes("<!channel>"), false);
  assert.equal(text.includes("<!here>"), false);
  assert.equal(/@everyone/.test(text), false);
  assert.equal(text.includes("<@U123>"), false);
  assert.match(text, /a@here\.com/, "ordinary email addresses are left alone");
  const discord = buildNotifyRequest({ enabled: true, webhookUrl: "https://discord.com/api/webhooks/1/abc" }, "hi @here");
  assert.equal(/@here/.test(JSON.parse(discord.body).content), false);

  const secret = "https://hooks.slack.com/services/T000/B000/SUPERSECRETTOKEN";
  assert.equal(maskWebhook(`bad ${secret} here`, secret).includes("SUPERSECRETTOKEN"), false);
  assert.equal(maskWebhook("token SUPERSECRETTOKEN failed", secret).includes("SUPERSECRETTOKEN"), false);
  const f = mockFetch(() => ({ status: 404, raw: `no_service for ${secret}` }));
  try {
    const out = await executeNotifyTool("notify_user", { message: "hi" }, { enabled: true, webhookUrl: secret });
    assert.equal(out.ok, false);
    assert.match(out.error, /HTTP 404/);
    assert.equal(out.error.includes("SUPERSECRETTOKEN"), false);
    assert.equal(out.error.includes(secret), false);
  } finally {
    f.restore();
  }
});

test("Twilio auth header cannot throw on odd characters pasted into Settings", () => {
  const h = smsAuthHeader({ ...SMS, authToken: "tökén-✓" });
  assert.match(h, /^Basic [A-Za-z0-9+/]+=*$/);
  assert.equal(smsAuthHeader(SMS), "Basic " + btoa(`${SMS.accountSid}:tw_secret_token`));
});

test("Settings rail links reach every extras card", () => {
  const html = fs.readFileSync(path.join(root, "src/options/options.html"), "utf8");
  const hrefs = [...html.matchAll(/href="#(sec-[a-z0-9-]+|smart-checks)"/g)].map((m) => m[1]);
  for (const id of ["sec-email", "sec-github", "sec-notify", "sec-sms"]) {
    assert.ok(hrefs.includes(id), `rail links to #${id}`);
  }
  for (const id of hrefs) {
    assert.ok(html.includes(`id="${id}"`), `rail target #${id} exists`);
  }
});

test("notify and text tools are offered only when set up and never to external agents", () => {
  const base = {
    settings: { enableVision: true },
    email: { enabled: false, apiKey: "" },
    github: { enabled: false, token: "", repo: "" },
    notify: { enabled: false, webhookUrl: "" },
    sms: { enabled: false, accountSid: "", authToken: "", fromNumber: "" },
  };
  const opts = { cdpAvailable: false, jsAvailable: false, imageGenAvailable: false };
  const names = (cfg) => selectTools(cfg, opts).map((t) => t.name);
  let n = names(base);
  assert.equal(n.includes("notify_user"), false);
  assert.equal(n.includes("sms_list"), false);
  assert.equal(n.includes("sms_send"), false);
  n = names({ ...base, notify: NOTIFY });
  assert.ok(n.includes("notify_user"));
  assert.equal(n.includes("sms_list"), false);
  n = names({ ...base, sms: SMS });
  assert.ok(n.includes("sms_list") && n.includes("sms_send"));
  assert.equal(n.includes("notify_user"), false);
  n = names({ ...base, sms: { ...SMS, fromNumber: "bad" } });
  assert.equal(n.includes("sms_list"), false);
  n = names({ ...base, notify: { enabled: true, webhookUrl: "http://evil.test/h" } });
  assert.equal(n.includes("notify_user"), false);
  // GitHub tools: all eight appear together when GitHub is set up.
  n = names({ ...base, github: { enabled: true, token: "t", repo: "acme/site", branch: "main" } });
  for (const tool of ["github_create_issue", "github_list_issues", "github_ci_status", "github_comment"]) assert.ok(n.includes(tool), tool);
  const ext = externalTools({ enableVision: true }).map((t) => t.name);
  assert.equal(ext.some((x) => x.startsWith("notify_") || x.startsWith("sms_")), false);
});

test("Settings page carries the notification and text-message controls, and the config has their blocks", () => {
  const html = fs.readFileSync(path.join(root, "src/options/options.html"), "utf8");
  const js = fs.readFileSync(path.join(root, "src/options/options.js"), "utf8");
  for (const id of ["sec-notify", "nt-enabled", "nt-url", "nt-status", "sec-sms", "sms-enabled", "sms-sid", "sms-token", "sms-from", "sms-status"]) {
    assert.ok(html.includes(`id="${id}"`), `options.html has #${id}`);
  }
  for (const fn of ["wireNotify", "renderNotify", "wireSms", "renderSms"]) {
    assert.ok(js.includes(`function ${fn}(`), `options.js has ${fn}`);
    assert.ok(js.includes(`${fn}();`), `options.js calls ${fn}`);
  }
  assert.match(html, /console\.twilio\.com/);
  const constants = fs.readFileSync(path.join(root, "src/common/constants.js"), "utf8");
  assert.match(constants, /notify: \{\s*enabled: false,\s*webhookUrl: ""/);
  assert.match(constants, /sms: \{\s*enabled: false,\s*accountSid: ""/);
});
