// Tests for per-tool MCP consent and rate limits (common/mcp-consent.js).
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  SERVER_CALLS_PER_MINUTE,
  TOOL_CALLS_PER_MINUTE,
  RATE_WINDOW_MS,
  toolScope,
  scopeList,
  normalizeConsents,
  decideMcpCall,
  grantConsent,
  revokeConsent,
  rateLimitFor,
  emptyRateState,
  checkRateLimit,
  dataFlowSummary,
} from "../src/common/mcp-consent.js";

const server = { id: "s1", name: "Mail server", url: "https://mcp.mail.example/rpc" };
const NOW = 2_000_000_000_000;

test("mcp consent: scope heuristics and overrides", () => {
  assert.equal(toolScope("list_issues"), "read");
  assert.equal(toolScope("get_or_create_issue"), "read", "first word decides a read verb");
  assert.equal(toolScope("readFile"), "read");
  assert.equal(toolScope("searchDocs"), "read");
  assert.equal(toolScope("create_issue"), "write");
  assert.equal(toolScope("sendEmail"), "write");
  assert.equal(toolScope("delete_repo"), "write");
  assert.equal(toolScope("issues.list"), "read");
  assert.equal(toolScope("mystery_tool"), "write", "unknown defaults to write");
  assert.equal(toolScope(""), "write");
  assert.equal(toolScope("delete_repo", { delete_repo: "read" }), "read", "explicit override wins");
  assert.equal(toolScope("list_items", { list_items: "write" }), "write");
  assert.equal(toolScope("list_items", { list_items: "bogus" }), "read", "invalid override ignored");

  assert.deepEqual(scopeList(["get_x", "send_y", { name: "list_z" }, "", null]), [
    { name: "get_x", scope: "read" },
    { name: "send_y", scope: "write" },
    { name: "list_z", scope: "read" },
  ]);
  assert.deepEqual(scopeList(null), []);
});

test("mcp consent: normalizeConsents is tolerant", () => {
  assert.deepEqual(normalizeConsents(null), {});
  assert.deepEqual(normalizeConsents("x"), {});
  const clean = normalizeConsents({
    s1: { serverGrant: "always", tools: { a: "always", b: "block", c: "once", d: "weird" }, updatedAt: 5 },
    s2: { serverGrant: "once", tools: null },
    s3: "bad",
  });
  assert.deepEqual(clean, {
    s1: { serverGrant: "always", tools: { a: "always", b: "block" }, updatedAt: 5 },
    s2: { serverGrant: null, tools: {}, updatedAt: null },
  });
});

test("mcp consent: first use asks, always allows, block wins", () => {
  assert.deepEqual(decideMcpCall({ server, toolName: "list_issues" }), {
    action: "ask",
    scope: "read",
    reason: "first_use",
  });
  assert.deepEqual(decideMcpCall({ server, toolName: "send_email" }), {
    action: "ask",
    scope: "write",
    reason: "write_tool",
  });

  const allowed = grantConsent({}, { serverId: "s1", toolName: "send_email", decision: "always", now: NOW });
  assert.deepEqual(decideMcpCall({ server, toolName: "send_email", consents: allowed }), {
    action: "allow",
    scope: "write",
    reason: "always_tool",
  });
  assert.equal(decideMcpCall({ server, toolName: "list_issues", consents: allowed }).action, "ask", "other tools still ask");

  const blocked = grantConsent(allowed, { serverId: "s1", toolName: "send_email", decision: "block", now: NOW });
  assert.equal(decideMcpCall({ server, toolName: "send_email", consents: blocked }).action, "block");
  assert.equal(decideMcpCall({ server, toolName: "send_email", consents: blocked, autonomy: "auto" }).action, "block", "block beats auto");
  assert.equal(
    decideMcpCall({ server, toolName: "send_email", consents: blocked, sessionGrants: ["s1:send_email"] }).action,
    "block",
    "block beats a session grant",
  );
  assert.equal(decideMcpCall({ server, toolName: "send_email", consents: blocked }).reason, "blocked_tool");
});

test("mcp consent: server grant covers reads; write needs trustAllTools", () => {
  const consents = grantConsent({}, { serverId: "s1", decision: "always", serverLevel: true, now: NOW });
  assert.equal(decideMcpCall({ server, toolName: "list_issues", consents }).action, "allow");
  assert.equal(decideMcpCall({ server, toolName: "list_issues", consents }).reason, "server_grant");
  assert.equal(decideMcpCall({ server, toolName: "send_email", consents }).action, "ask");
  assert.equal(decideMcpCall({ server: { ...server, trustAllTools: true }, toolName: "send_email", consents }).action, "allow");

  const serverBlocked = grantConsent({}, { serverId: "s1", decision: "block", serverLevel: true, now: NOW });
  const d = decideMcpCall({ server, toolName: "list_issues", consents: serverBlocked });
  assert.deepEqual(d, { action: "block", scope: "read", reason: "blocked_server" });
  assert.equal(decideMcpCall({ server, toolName: "send_email", consents: serverBlocked }).action, "block");
});

test("mcp consent: session grants and auto mode", () => {
  assert.equal(decideMcpCall({ server, toolName: "send_email", sessionGrants: ["s1:send_email"] }).action, "allow");
  assert.equal(decideMcpCall({ server, toolName: "send_email", sessionGrants: new Set(["s1"]) }).action, "allow");
  assert.equal(decideMcpCall({ server, toolName: "send_email", sessionGrants: { s1: true } }).action, "allow");
  assert.equal(decideMcpCall({ server, toolName: "send_email", sessionGrants: ["other:send_email"] }).action, "ask");
  assert.equal(decideMcpCall({ server, toolName: "send_email", autonomy: "auto" }).action, "allow");
  assert.equal(decideMcpCall({ toolName: "x" }).action, "block", "no server id");
  assert.equal(decideMcpCall({ server, toolName: "" }).action, "block");
});

test("mcp consent: grant and revoke never mutate the input", () => {
  const base = {};
  const once = grantConsent(base, { serverId: "s1", toolName: "list_x", decision: "once", now: NOW });
  assert.deepEqual(once, {}, "once is a run-only grant, never stored");
  assert.deepEqual(base, {});

  const g1 = grantConsent(base, { serverId: "s1", toolName: "list_x", decision: "always", now: NOW });
  assert.deepEqual(g1, { s1: { serverGrant: null, tools: { list_x: "always" }, updatedAt: NOW } });
  const g2 = grantConsent(g1, { serverId: "s1", toolName: "send_y", decision: "block", now: NOW + 1 });
  assert.deepEqual(g1.s1.tools, { list_x: "always" }, "input not mutated");
  assert.deepEqual(g2.s1.tools, { list_x: "always", send_y: "block" });

  assert.equal(grantConsent(g1, { serverId: "", decision: "always" }).s1.tools.list_x, "always");
  assert.equal(grantConsent(g1, { serverId: "s1", decision: "always", serverLevel: true }).s1.serverGrant, "always");

  const r1 = revokeConsent(g2, "s1", "list_x");
  assert.deepEqual(r1.s1.tools, { send_y: "block" });
  const r2 = revokeConsent(r1, "s1", "send_y");
  assert.deepEqual(r2, {}, "last decision removed -> entry dropped");
  assert.deepEqual(revokeConsent(g1, "s1"), {});
  assert.deepEqual(revokeConsent(g1, "missing"), g1);
  assert.deepEqual(revokeConsent(null, "s1"), {});
});

test("mcp consent: rate limit config defaults and overrides", () => {
  assert.deepEqual(rateLimitFor(null), {
    perMinute: SERVER_CALLS_PER_MINUTE,
    toolPerMinute: TOOL_CALLS_PER_MINUTE,
    windowMs: RATE_WINDOW_MS,
  });
  assert.deepEqual(rateLimitFor({ rateLimit: { perMinute: 5, toolPerMinute: 2, windowMs: 1000 } }), {
    perMinute: 5,
    toolPerMinute: 2,
    windowMs: 1000,
  });
  assert.equal(rateLimitFor({ rateLimit: { perMinute: 0 } }).perMinute, SERVER_CALLS_PER_MINUTE);
  assert.equal(rateLimitFor({ rateLimit: { perMinute: "x" } }).perMinute, SERVER_CALLS_PER_MINUTE);
  assert.equal(rateLimitFor({ rateLimit: { perMinute: 2.9 } }).perMinute, 2);
  assert.equal(rateLimitFor({ rateLimit: { server: 7, tool: 3 } }).toolPerMinute, 3);
});

test("mcp consent: fixed-window limits per server and per tool", () => {
  let state = emptyRateState();
  const opts = { serverId: "s1", toolName: "send_email", perMinute: 3, toolPerMinute: 2, now: NOW };
  const r1 = checkRateLimit(state, opts);
  assert.equal(r1.allowed, true);
  assert.equal(r1.remaining.server, 2);
  assert.equal(r1.remaining.tool, 1);
  state = r1.state;

  const r2 = checkRateLimit(state, { ...opts, now: NOW + 10 });
  assert.equal(r2.allowed, true);
  assert.equal(r2.remaining.server, 1);
  assert.equal(r2.remaining.tool, 0);
  state = r2.state;

  const r3 = checkRateLimit(state, { ...opts, now: NOW + 20 });
  assert.equal(r3.allowed, false, "tool limit reached");
  assert.equal(r3.limit, "tool");
  assert.equal(r3.retryAfterMs, RATE_WINDOW_MS - 20);
  assert.deepEqual(r3.state, state, "blocked call does not count");

  // Another tool has its own tool window but shares the server window.
  const r4 = checkRateLimit(state, { ...opts, toolName: "list_issues", now: NOW + 30 });
  assert.equal(r4.allowed, true);
  assert.equal(r4.remaining.server, 0, "server limit now reached");
  state = r4.state;

  const r5 = checkRateLimit(state, { ...opts, toolName: "list_issues", now: NOW + 40 });
  assert.equal(r5.allowed, false);
  assert.equal(r5.limit, "server");
  assert.equal(r5.retryAfterMs, RATE_WINDOW_MS - 40);

  // After the window, calls are allowed again.
  const r6 = checkRateLimit(state, { ...opts, now: NOW + RATE_WINDOW_MS });
  assert.equal(r6.allowed, true);

  // Other servers are independent.
  const r7 = checkRateLimit(state, { ...opts, serverId: "s2", now: NOW + 50 });
  assert.equal(r7.allowed, true);
});

test("mcp consent: consume:false checks without counting; bad state tolerated", () => {
  const opts = { serverId: "s1", toolName: "list_x", perMinute: 1, toolPerMinute: 1, now: NOW };
  const peek = checkRateLimit(null, { ...opts, consume: false });
  assert.equal(peek.allowed, true);
  assert.deepEqual(peek.state, {});
  const real = checkRateLimit(peek.state, opts);
  assert.equal(real.allowed, true);
  const peek2 = checkRateLimit(real.state, { ...opts, consume: false });
  assert.equal(peek2.allowed, false);
  assert.deepEqual(peek2.state, real.state);
  assert.equal(checkRateLimit("bad", { ...opts, now: NOW + 5 }).state["s:s1"].count, 1);
  assert.equal(checkRateLimit(null, { serverId: "", toolName: "x" }).allowed, true);
});

test("mcp consent: data-flow summary names host, counts and limits but no secrets", () => {
  const srv = { ...server, id: "s1", authToken: "secret-token-value", rateLimit: { perMinute: 12, toolPerMinute: 4 } };
  const tools = ["list_mail", "read_mail", "send_email", "delete_mail"];
  const consents = grantConsent({}, { serverId: "s1", toolName: "send_email", decision: "always", now: NOW });
  const text = dataFlowSummary(srv, tools, consents);
  assert.match(text, /Mail server \(mcp\.mail\.example\)/);
  assert.match(text, /4 tools — 2 read, 2 write/);
  assert.match(text, /12 calls\/min per server, 4 per tool/);
  assert.match(text, /1 always allowed/);
  assert.ok(!text.includes("secret-token-value"));
  assert.ok(!text.includes("mcp.mail.example/rpc"), "path is not shown");

  const blocked = grantConsent(consents, { serverId: "s1", decision: "block", serverLevel: true });
  const text2 = dataFlowSummary({ ...server, url: "not a url" }, tools, blocked);
  assert.match(text2, /\(invalid URL\)/);
  assert.match(text2, /whole server blocked/);
});
