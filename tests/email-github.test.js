// Tests for the agent email (AgentMail) and GitHub tools: pure helpers,
// request shapes, tool loops against a fake fetch, and tool gating.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  AGENTMAIL_BASE,
  buildEmailRequest,
  clampWaitSeconds,
  emailConfigured,
  extractEmailHints,
  formatEmailList,
  formatEmailMessage,
  messageBody,
  normalizeEmailMessage,
  normalizeEmailSettings,
  normalizeMessageSummary,
} from "../src/common/email.js";
import {
  GITHUB_API_BASE,
  buildGithubRequest,
  decodeBase64,
  encodeBase64,
  githubConfigured,
  normalizeGithubSettings,
  parseRepo,
} from "../src/common/github.js";
import { executeEmailTool } from "../src/background/email-tools.js";
import { contentPath, executeGithubTool } from "../src/background/github-tools.js";
import { selectTools } from "../src/background/agent.js";
import { externalTools } from "../src/background/external.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function mockFetch(handler) {
  const calls = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    const call = {
      url: String(url),
      method: opts.method || "GET",
      headers: opts.headers || {},
      body: opts.body ? JSON.parse(opts.body) : undefined,
    };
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

const EMAIL = { enabled: true, apiKey: "am_test_key", inbox: "agent-1@agentmail.to", displayName: "Trust5 Agent" };
const GITHUB = { enabled: true, token: "github_pat_test", repo: "acme/site", branch: "main" };

// ------------------------------------------------------------------- email

test("email settings normalize and the request goes to AgentMail with a bearer key", () => {
  const s = normalizeEmailSettings({ enabled: true, apiKey: "  am_abc  ", inbox: " a@agentmail.to " });
  assert.equal(s.enabled, true);
  assert.equal(s.apiKey, "am_abc");
  assert.equal(s.inbox, "a@agentmail.to");
  assert.equal(s.displayName, "Trust5 Agent");
  assert.equal(emailConfigured({ enabled: true, apiKey: "am_x" }), true);
  assert.equal(emailConfigured({ enabled: false, apiKey: "am_x" }), false);
  assert.equal(emailConfigured({ enabled: true, apiKey: "" }), false);
  assert.equal(emailConfigured(null), false);
  const req = buildEmailRequest(s, "POST", "/inboxes", { display_name: "X" });
  assert.equal(req.url, AGENTMAIL_BASE + "/inboxes");
  assert.equal(req.method, "POST");
  assert.equal(req.headers.Authorization, "Bearer am_abc");
  assert.equal(req.headers["Content-Type"], "application/json");
  assert.equal(JSON.parse(req.body).display_name, "X");
  const get = buildEmailRequest(s, "GET", "/inboxes");
  assert.equal(get.body, undefined);
  assert.equal(get.headers["Content-Type"], undefined);
  assert.equal(clampWaitSeconds(0), 1);
  assert.equal(clampWaitSeconds(999), 60);
  assert.equal(clampWaitSeconds(undefined), 25);
});

test("email hints find links and number codes, and bodies fall back to HTML text", () => {
  const hints = extractEmailHints(
    'Verify: <a href="https://trustfive.co.uk/verify?t=abc&amp;x=1">link</a> or https://trustfive.co.uk/help. Your code is 482913. Order 1234567.',
  );
  assert.ok(hints.links.includes("https://trustfive.co.uk/verify?t=abc&x=1"));
  assert.ok(hints.links.includes("https://trustfive.co.uk/help"));
  assert.ok(hints.codes.includes("482913"));
  assert.ok(hints.codes.includes("1234567"));
  const html = messageBody({ html: "<html><body><p>Hello <b>there</b></p><style>p{}</style><p>Code 482913</p></body></html>" });
  assert.match(html, /Hello there/);
  assert.match(html, /Code 482913/);
  assert.doesNotMatch(html, /<p>|<\/|p\{\}/);
  assert.equal(messageBody({ extracted_text: "Plain body" }), "Plain body");
  const msg = normalizeEmailMessage({
    message_id: "<msg1@agentmail.to>",
    from: [{ email: "no-reply@trustfive.co.uk" }],
    to: ["agent-1@agentmail.to"],
    subject: "Verify your email",
    text: "Open https://trustfive.co.uk/verify?t=xyz and type 482913",
  });
  assert.equal(msg.from, "no-reply@trustfive.co.uk");
  assert.equal(msg.to, "agent-1@agentmail.to");
  assert.deepEqual(msg.codes, ["482913"]);
  assert.ok(msg.links[0].startsWith("https://trustfive.co.uk/verify"));
  const text = formatEmailMessage(msg);
  assert.match(text, /Subject: Verify your email/);
  assert.match(text, /Links found:\n- https:\/\/trustfive\.co\.uk\/verify/);
  assert.match(text, /Codes found: 482913/);
  const summary = normalizeMessageSummary({ message_id: "m2", from: "a@b.test", subject: "", preview: "  hi  there " });
  assert.equal(summary.subject, "(no subject)");
  assert.equal(summary.preview, "hi there");
  assert.match(formatEmailList([summary]), /1\. id: m2/);
  assert.match(formatEmailList([]), /No messages found/);
});

test("email_inbox creates the inbox once, saves the address and never leaks the key", async () => {
  const f = mockFetch((c) => {
    if (c.method === "POST" && c.url === AGENTMAIL_BASE + "/inboxes") return { json: { inbox_id: "trust5-agent@agentmail.to" } };
    return { status: 404, json: { message: "unexpected" } };
  });
  try {
    let saved = "";
    const settings = { enabled: true, apiKey: "am_secret_key", inbox: "" };
    const out = await executeEmailTool("email_inbox", {}, settings, { onInbox: async (a) => (saved = a) });
    assert.equal(out.ok, true);
    assert.equal(out.inbox, "trust5-agent@agentmail.to");
    assert.equal(saved, "trust5-agent@agentmail.to");
    assert.equal(f.calls[0].headers.Authorization, "Bearer am_secret_key");
    assert.equal(JSON.stringify(out).includes("am_secret_key"), false);
    // A second call uses the saved address and makes no request.
    const before = f.calls.length;
    const again = await executeEmailTool("email_inbox", {}, { ...settings, inbox: "trust5-agent@agentmail.to" });
    assert.equal(again.ok, true);
    assert.equal(f.calls.length, before);
  } finally {
    f.restore();
  }
});

test("email_list, email_read and email_send work against the AgentMail paths", async () => {
  const f = mockFetch((c) => {
    if (c.method === "GET" && c.url.includes("/inboxes/agent-1%40agentmail.to/messages?")) {
      return {
        json: {
          messages: [
            { message_id: "msg-1", from: "no-reply@trustfive.co.uk", subject: "Verify your email", timestamp: "2026-12-26T10:00:00Z", preview: "Click to verify" },
          ],
        },
      };
    }
    if (c.method === "GET" && c.url.endsWith("/inboxes/agent-1%40agentmail.to/messages/msg-1")) {
      return {
        json: {
          message_id: "msg-1",
          from: "no-reply@trustfive.co.uk",
          subject: "Verify your email",
          text: "Open https://trustfive.co.uk/verify?t=abc and type 482913",
        },
      };
    }
    if (c.method === "POST" && c.url.endsWith("/inboxes/agent-1%40agentmail.to/messages/send")) {
      return { json: { message_id: "sent-1" } };
    }
    return { status: 404, json: { message: "unexpected" } };
  });
  try {
    const list = await executeEmailTool("email_list", { subject: "Verify" }, EMAIL);
    assert.equal(list.ok, true);
    assert.equal(list.messages.length, 1);
    assert.match(list.text, /1\. id: msg-1/);
    assert.match(list.text, /Subject: Verify your email/);
    const listCall = f.calls[0];
    const q = new URL(listCall.url).searchParams;
    assert.equal(q.get("subject"), "Verify");
    assert.equal(q.get("limit"), "10");

    const read = await executeEmailTool("email_read", { id: "msg-1" }, EMAIL);
    assert.equal(read.ok, true);
    assert.match(read.text, /https:\/\/trustfive\.co\.uk\/verify\?t=abc/);
    assert.match(read.text, /Codes found: 482913/);

    const sent = await executeEmailTool("email_send", { to: "owner@trustfive.co.uk", subject: "Test report", text: "Sign-up works." }, EMAIL);
    assert.equal(sent.ok, true);
    const sendCall = f.calls.find((c) => c.method === "POST" && c.url.endsWith("/messages/send"));
    assert.deepEqual(sendCall.body, { to: "owner@trustfive.co.uk", subject: "Test report", text: "Sign-up works." });

    const bad = await executeEmailTool("email_send", { to: "nope", subject: "x", text: "y" }, EMAIL);
    assert.equal(bad.ok, false);
    assert.match(bad.error, /valid recipient/);
    const missing = await executeEmailTool("email_read", {}, EMAIL);
    assert.equal(missing.ok, false);
    assert.match(missing.error, /message id/);
  } finally {
    f.restore();
  }
});

test("email_wait polls until a matching message arrives, or times out", async () => {
  let polls = 0;
  const f = mockFetch((c) => {
    if (c.method === "GET" && c.url.includes("/messages?")) {
      polls += 1;
      if (polls === 1) return { json: { messages: [] } };
      return {
        json: {
          messages: [
            { message_id: "msg-9", from: "no-reply@trustfive.co.uk", subject: "Confirm your sign-up", timestamp: "2026-12-26T10:00:05Z" },
          ],
        },
      };
    }
    return { status: 404, json: { message: "unexpected" } };
  });
  try {
    let t = 0;
    const sleep = async (ms) => {
      t += ms;
    };
    const out = await executeEmailTool("email_wait", { subject: "Confirm", timeout_seconds: 10 }, EMAIL, { now: () => t, sleep });
    assert.equal(out.ok, true);
    assert.equal(polls, 2);
    assert.equal(t, 2500, "waited one poll interval");
    assert.match(out.text, /New email arrived/);
    assert.match(out.text, /email_read with id "msg-9"/);
    const q = new URL(f.calls[0].url).searchParams;
    assert.equal(q.get("subject"), "Confirm");

    // Timeout path: empty list, fake clock moves with each sleep.
    let polls2 = 0;
    const f2 = mockFetch(() => {
      polls2 += 1;
      return { json: { messages: [] } };
    });
    try {
      let t2 = 0;
      const sleep2 = async (ms) => {
        t2 += ms;
      };
      const none = await executeEmailTool("email_wait", { subject: "Missing", timeout_seconds: 2 }, EMAIL, { now: () => t2, sleep: sleep2 });
      assert.equal(none.ok, true);
      assert.deepEqual(none.messages, []);
      assert.match(none.text, /No matching email arrived in 2 seconds/);
      assert.ok(polls2 >= 2);
    } finally {
      f2.restore();
    }
  } finally {
    f.restore();
  }
});

test("email tools refuse when not set up, and map API errors clearly", async () => {
  let called = 0;
  const f = mockFetch(() => {
    called += 1;
    return { status: 401, json: { message: "Invalid API key" } };
  });
  try {
    const off = await executeEmailTool("email_inbox", {}, { enabled: false, apiKey: "am_x" });
    assert.equal(off.ok, false);
    assert.match(off.error, /not set up/);
    assert.equal(called, 0, "no request when the switch is off");
    const bad = await executeEmailTool("email_inbox", {}, { enabled: true, apiKey: "am_wrong", inbox: "" });
    assert.equal(bad.ok, false);
    assert.match(bad.error, /AgentMail error 401/);
    assert.match(bad.error, /Check the AgentMail API key/);
    assert.equal(bad.error.includes("am_wrong"), false);
  } finally {
    f.restore();
  }
});

// ------------------------------------------------------------------ github

test("github settings, repo parsing, base64 (UTF-8) and requests", () => {
  const s = normalizeGithubSettings({ enabled: true, token: "  gh  ", repo: " acme/site ", branch: "" });
  assert.equal(s.token, "gh");
  assert.equal(s.repo, "acme/site");
  assert.equal(s.branch, "main");
  assert.deepEqual(parseRepo("acme/site"), { owner: "acme", repo: "site" });
  assert.deepEqual(parseRepo("acme/site.git"), { owner: "acme", repo: "site" });
  assert.equal(parseRepo("not a repo"), null);
  assert.equal(parseRepo("acme/"), null);
  assert.equal(parseRepo("../x/y"), null);
  assert.equal(githubConfigured({ enabled: true, token: "t", repo: "acme/site" }), true);
  assert.equal(githubConfigured({ enabled: true, token: "t", repo: "bad" }), false);
  assert.equal(githubConfigured({ enabled: false, token: "t", repo: "acme/site" }), false);
  const text = "héllo ✓\nworld";
  assert.equal(decodeBase64(encodeBase64(text)), text);
  assert.equal(encodeBase64("abc"), "YWJj");
  const req = buildGithubRequest(s, "PUT", "/repos/acme/site/contents/a.js", { message: "m" });
  assert.equal(req.url, GITHUB_API_BASE + "/repos/acme/site/contents/a.js");
  assert.equal(req.method, "PUT");
  assert.equal(req.headers.Authorization, "Bearer gh");
  assert.equal(req.headers.Accept, "application/vnd.github+json");
  assert.equal(req.headers["X-GitHub-Api-Version"], "2022-11-28");
  assert.equal(JSON.parse(req.body).message, "m");
  assert.equal(contentPath("acme", "site", "/src/../app.js"), "/repos/acme/site/contents/src/app.js");
  assert.equal(contentPath("acme", "site", ""), "/repos/acme/site/contents");
  assert.equal(contentPath("acme", "site", "my dir/a b.js"), "/repos/acme/site/contents/my%20dir/a%20b.js");
});

test("github_read_file reads a file with its sha and lists a folder", async () => {
  const body = "export const x = 1;\n// héllo ✓\n";
  const f = mockFetch((c) => {
    if (c.url === GITHUB_API_BASE + "/repos/acme/site/contents/src/app.js?ref=main") {
      return { json: { type: "file", path: "src/app.js", sha: "blobsha", content: encodeBase64(body), size: body.length } };
    }
    if (c.url === GITHUB_API_BASE + "/repos/acme/site/contents/src?ref=dev") {
      return { json: [{ type: "file", path: "src/app.js", size: 10 }, { type: "dir", path: "src/lib" }] };
    }
    return { status: 404, json: { message: "Not Found" } };
  });
  try {
    const out = await executeGithubTool("github_read_file", { path: "src/app.js" }, GITHUB);
    assert.equal(out.ok, true);
    assert.equal(out.sha, "blobsha");
    assert.equal(out.size, body.length);
    assert.match(out.text, /héllo ✓/);
    assert.equal(f.calls[0].headers.Authorization, "Bearer github_pat_test");
    const dir = await executeGithubTool("github_read_file", { path: "src", ref: "dev" }, GITHUB);
    assert.equal(dir.ok, true);
    assert.match(dir.text, /dir\s+src\/lib/);
    assert.match(dir.text, /file src\/app\.js \(10 bytes\)/);
    const missing = await executeGithubTool("github_read_file", { path: "nope.js" }, GITHUB);
    assert.equal(missing.ok, false);
    assert.match(missing.error, /404/);
  } finally {
    f.restore();
  }
});

test("github_write_file creates a new branch from the base, then commits with the right sha", async () => {
  const f = mockFetch((c) => {
    if (c.method === "GET" && c.url.endsWith("/git/ref/heads/fix%2Fsignup")) return { status: 404, json: { message: "Not Found" } };
    if (c.method === "GET" && c.url.endsWith("/git/ref/heads/main")) return { json: { object: { sha: "base-sha" } } };
    if (c.method === "POST" && c.url.endsWith("/git/refs")) return { status: 201, json: { ref: "refs/heads/fix/signup" } };
    if (c.method === "GET" && c.url.endsWith("/contents/app.js?ref=fix%2Fsignup")) return { status: 404, json: { message: "Not Found" } };
    if (c.method === "PUT" && c.url.endsWith("/contents/app.js")) {
      return {
        status: 201,
        json: {
          content: { sha: "new-blob", html_url: "https://github.com/acme/site/blob/fix/signup/app.js" },
          commit: { sha: "commit-1" },
        },
      };
    }
    return { status: 500, json: { message: "unexpected " + c.method + " " + c.url } };
  });
  try {
    const content = "console.log('fixed');\n// ✓\n";
    const out = await executeGithubTool(
      "github_write_file",
      { path: "app.js", content, message: "Fix sign-up button", branch: "fix/signup" },
      GITHUB,
    );
    assert.equal(out.ok, true, out.error);
    assert.equal(out.commit, "commit-1");
    assert.equal(out.branch, "fix/signup");
    assert.match(out.text, /Committed app\.js to branch fix\/signup/);
    const refCreate = f.calls.find((c) => c.method === "POST" && c.url.endsWith("/git/refs"));
    assert.deepEqual(refCreate.body, { ref: "refs/heads/fix/signup", sha: "base-sha" });
    const put = f.calls.find((c) => c.method === "PUT");
    assert.equal(put.body.branch, "fix/signup");
    assert.equal(put.body.message, "Fix sign-up button");
    assert.equal(put.body.content, encodeBase64(content));
    assert.equal(put.body.sha, undefined, "new file: no sha sent");
    assert.equal(JSON.stringify(out).includes("github_pat_test"), false);

    // Updating an existing file on the base branch sends its current sha.
    const f2 = mockFetch((c) => {
      if (c.method === "GET" && c.url.endsWith("/contents/README.md?ref=main")) {
        return { json: { type: "file", path: "README.md", sha: "old-blob", content: encodeBase64("old") } };
      }
      if (c.method === "PUT" && c.url.endsWith("/contents/README.md")) {
        return { status: 200, json: { content: { sha: "new-blob" }, commit: { sha: "commit-2" } } };
      }
      return { status: 500, json: { message: "unexpected" } };
    });
    try {
      const upd = await executeGithubTool("github_write_file", { path: "README.md", content: "new", message: "Docs" }, GITHUB);
      assert.equal(upd.ok, true, upd.error);
      const put2 = f2.calls.find((c) => c.method === "PUT");
      assert.equal(put2.body.sha, "old-blob");
      assert.equal(put2.body.branch, "main");
    } finally {
      f2.restore();
    }
  } finally {
    f.restore();
  }
});

test("github_create_pr, search and error mapping", async () => {
  const f = mockFetch((c) => {
    if (c.method === "POST" && c.url.endsWith("/pulls")) {
      return { status: 201, json: { number: 7, html_url: "https://github.com/acme/site/pull/7" } };
    }
    if (c.method === "GET" && c.url.includes("/search/code?")) {
      return { json: { items: [{ path: "src/signup.js", name: "signup.js", html_url: "https://github.com/acme/site/blob/main/src/signup.js" }] } };
    }
    if (c.method === "GET" && c.url.endsWith("/contents/secret.js?ref=main")) return { status: 401, json: { message: "Bad credentials" } };
    return { status: 404, json: { message: "Not Found" } };
  });
  try {
    const pr = await executeGithubTool(
      "github_create_pr",
      { title: "Fix sign-up", head: "fix/signup", body: "Fixes the empty email check." },
      GITHUB,
    );
    assert.equal(pr.ok, true, pr.error);
    assert.equal(pr.number, 7);
    assert.match(pr.text, /pull request #7/);
    const prCall = f.calls.find((c) => c.method === "POST" && c.url.endsWith("/pulls"));
    assert.deepEqual(prCall.body, { title: "Fix sign-up", head: "fix/signup", base: "main", body: "Fixes the empty email check." });
    const same = await executeGithubTool("github_create_pr", { title: "x", head: "main" }, GITHUB);
    assert.equal(same.ok, false);
    assert.match(same.error, /new branch/);

    const search = await executeGithubTool("github_search_code", { query: "signup" }, GITHUB);
    assert.equal(search.ok, true);
    const sc = f.calls.find((c) => c.url.includes("/search/code?"));
    assert.equal(new URL(sc.url).searchParams.get("q"), "signup repo:acme/site");
    assert.match(search.text, /1\. src\/signup\.js/);
    assert.equal(search.items[0].path, "src/signup.js");

    const denied = await executeGithubTool("github_read_file", { path: "secret.js" }, GITHUB);
    assert.equal(denied.ok, false);
    assert.match(denied.error, /GitHub rejected the token/);
    assert.equal(denied.error.includes("github_pat_test"), false);

    const off = await executeGithubTool("github_read_file", { path: "a.js" }, { enabled: true, token: "", repo: "acme/site" });
    assert.equal(off.ok, false);
    assert.match(off.error, /not set up/);
  } finally {
    f.restore();
  }
});

// ------------------------------------------------------------------- gating

test("email and GitHub tools are offered only when set up, and never to external agents", () => {
  const base = {
    settings: { enableVision: true },
    email: { enabled: false, apiKey: "" },
    github: { enabled: false, token: "", repo: "" },
  };
  const opts = { cdpAvailable: false, jsAvailable: false, imageGenAvailable: false };
  const names = (cfg) => selectTools(cfg, opts).map((t) => t.name);
  let n = names(base);
  assert.ok(n.includes("read_page"));
  for (const tool of ["email_inbox", "email_list", "email_read", "email_wait", "email_send", "github_read_file", "github_search_code", "github_write_file", "github_create_pr"]) {
    assert.equal(n.includes(tool), false, `${tool} must be off by default`);
  }
  n = names({ ...base, email: { enabled: true, apiKey: "am_x" } });
  for (const tool of ["email_inbox", "email_list", "email_read", "email_wait", "email_send"]) assert.ok(n.includes(tool), tool);
  assert.equal(n.includes("github_read_file"), false);
  n = names({ ...base, github: { enabled: true, token: "t", repo: "acme/site", branch: "main" } });
  for (const tool of ["github_read_file", "github_search_code", "github_write_file", "github_create_pr"]) assert.ok(n.includes(tool), tool);
  assert.equal(n.includes("email_inbox"), false);
  n = names({ ...base, github: { enabled: true, token: "t", repo: "bad repo" } });
  assert.equal(n.includes("github_read_file"), false, "a bad repo name hides the GitHub tools");
  const ext = externalTools({ enableVision: true }).map((t) => t.name);
  assert.equal(ext.some((x) => x.startsWith("email_") || x.startsWith("github_")), false);
});

test("Settings page carries the agent email and GitHub controls, and the config has their blocks", () => {
  const html = fs.readFileSync(path.join(root, "src/options/options.html"), "utf8");
  const js = fs.readFileSync(path.join(root, "src/options/options.js"), "utf8");
  for (const id of ["sec-email", "em-enabled", "em-key", "em-inbox", "em-status", "sec-github", "gh-enabled", "gh-token", "gh-repo", "gh-branch", "gh-status"]) {
    assert.ok(html.includes(`id="${id}"`), `options.html has #${id}`);
  }
  for (const fn of ["wireEmail", "renderEmail", "wireGithub", "renderGithub"]) {
    assert.ok(js.includes(`function ${fn}(`), `options.js has ${fn}`);
    assert.ok(js.includes(`${fn}();`), `options.js calls ${fn}`);
  }
  assert.match(html, /console\.agentmail\.to/);
  assert.match(html, /github\.com\/settings\/tokens/);
});
