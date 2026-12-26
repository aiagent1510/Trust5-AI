// Integration tests for the background-side handlers and agent wiring added in
// v0.22.0: standing rules, MCP consent + rate limits, specialist scopes,
// child-task checkpoints, skills, workflow dry-run, provider discovery,
// session search and cloud sign-in. No real chrome or network is used.

import { test } from "node:test";
import assert from "node:assert/strict";

const store = {};
function resetStore() {
  for (const k of Object.keys(store)) delete store[k];
}

globalThis.chrome = {
  runtime: { getManifest: () => ({ version: "0.22.0" }) },
  storage: {
    local: {
      get: async (key) => {
        if (typeof key === "string") return key in store ? { [key]: structuredClone(store[key]) } : {};
        if (Array.isArray(key)) {
          const out = {};
          for (const k of key) if (k in store) out[k] = structuredClone(store[k]);
          return out;
        }
        return structuredClone(store);
      },
      set: async (obj) => {
        for (const [k, v] of Object.entries(obj)) store[k] = structuredClone(v);
      },
      remove: async (keys) => {
        for (const k of Array.isArray(keys) ? keys : [keys]) delete store[k];
      },
    },
  },
};

const features = await import("../src/background/features.js");
const { STORAGE_KEY, MCP_TOOLS_CACHE_KEY } = await import("../src/common/constants.js");
const { setSitePermission, loadConfig, appendActivity, loadActivityLog } = await import("../src/background/storage.js");
const { activityFromToolEnd } = await import("../src/common/activity.js");

test("activity: a tool builder entry is stamped and kept in the log", async () => {
  resetStore();
  const built = activityFromToolEnd({ name: "get_page_text", ok: true, summary: "read 2 paragraphs", provenance: "user" }, { source: "chat" });
  assert.equal(built.ts, undefined);
  const next = await appendActivity(built);
  assert.equal(next.length, 1);
  assert.equal(next[0].title, "Ran: get_page_text");
  assert.equal(next[0].tool, "get_page_text");
  assert.equal(next[0].detail, "read 2 paragraphs");
  assert.ok(next[0].ts > 0);
  assert.ok(next[0].id);
  const loaded = await loadActivityLog();
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].id, next[0].id);
});

test("standing rules: set, list with dates, revoke, and site-permission stamping", async () => {
  resetStore();
  const set = await features.setStandingRule("https://Example.com/", "allow", 1000);
  assert.equal(set.ok, true);
  assert.equal(set.rules.length, 1);
  assert.deepEqual(set.rules[0], { origin: "https://example.com", rule: "allow", updatedAt: 1000 });
  const blocked = await features.setStandingRule("https://bank.example", "block", 2000);
  assert.equal(blocked.ok, true);
  assert.equal(blocked.summary.blocked, 1);
  const list = await features.listStandingRules();
  assert.equal(list.rules[0].origin, "https://bank.example");
  assert.equal(list.rules[0].updatedAt, 2000);
  const bad = await features.setStandingRule("not a site", "allow");
  assert.equal(bad.ok, false);
  const revoked = await features.revokeStandingRule("https://example.com");
  assert.equal(revoked.revoked, true);
  assert.deepEqual(
    revoked.rules.map((r) => r.origin),
    ["https://bank.example"],
  );
  assert.equal((await features.revokeStandingRule("https://bank.example")).rules.length, 0);

  // The existing per-site approval path stamps the date too.
  await setSitePermission("https://shop.example", "allow");
  const after = await features.listStandingRules();
  assert.equal(after.rules.length, 1);
  assert.equal(after.rules[0].rule, "allow");
  assert.ok(Number.isFinite(after.rules[0].updatedAt));
});

test("MCP consent: first use asks, saved always/block win, summaries show scopes and limits", async () => {
  resetStore();
  store[STORAGE_KEY] = {
    mcpServers: [
      { id: "srv1", name: "Mail", url: "https://mcp.example.com/rpc", enabled: true, trustAllTools: false, toolScopes: { "delete_all": "write" } },
    ],
  };
  store[MCP_TOOLS_CACHE_KEY] = { srv1: ["list_messages", "send_message", "delete_all"] };
  const server = { id: "srv1", name: "Mail", url: "https://mcp.example.com/rpc", trustAllTools: false, toolScopes: { delete_all: "write" } };

  let consents = await features.loadMcpConsents();
  assert.equal(features.mcpCallDecision({ server, toolName: "list_messages", consents, autonomy: "ask" }).action, "ask");
  assert.equal(features.mcpCallDecision({ server, toolName: "list_messages", consents, autonomy: "auto" }).action, "allow");

  const always = await features.setMcpConsent({ serverId: "srv1", toolName: "list_messages", decision: "always" });
  assert.equal(always.ok, true);
  assert.equal((await features.loadMcpConsents()).srv1.tools.list_messages, "always");
  consents = await features.loadMcpConsents();
  assert.equal(features.mcpCallDecision({ server, toolName: "list_messages", consents, autonomy: "ask" }).action, "allow");
  // A write tool still asks until it is allowed itself.
  assert.equal(features.mcpCallDecision({ server, toolName: "send_message", consents, autonomy: "ask" }).action, "ask");

  const blocked = await features.setMcpConsent({ serverId: "srv1", toolName: "delete_all", decision: "block" });
  assert.equal(blocked.ok, true);
  consents = await features.loadMcpConsents();
  assert.equal(features.mcpCallDecision({ server, toolName: "delete_all", consents, autonomy: "auto" }).action, "block");

  const summaries = await features.getMcpSummaries();
  assert.equal(summaries.ok, true);
  const s = summaries.summaries[0];
  assert.equal(s.serverId, "srv1");
  assert.equal(s.urlHost, "mcp.example.com");
  assert.deepEqual(
    s.tools.map((t) => [t.name, t.scope, t.decision]),
    [
      ["list_messages", "read", "always"],
      ["send_message", "write", null],
      ["delete_all", "write", "block"],
    ],
  );
  assert.equal(s.rateLimit.perMinute > 0, true);
  assert.match(s.text, /mcp\.example\.com/);
  assert.match(s.text, /calls\/min/);

  // Revoking a tool decision removes only that tool.
  const revoked = await features.setMcpConsent({ serverId: "srv1", toolName: "list_messages", decision: "revoke" });
  assert.equal(revoked.ok, true);
  assert.equal((await features.loadMcpConsents()).srv1.tools.list_messages, undefined);
  assert.equal((await features.loadMcpConsents()).srv1.tools.delete_all, "block");
  const once = await features.setMcpConsent({ serverId: "srv1", toolName: "send_message", decision: "once" });
  assert.equal(once.ok, true);
  assert.equal((await features.loadMcpConsents()).srv1.tools.send_message, undefined);
  assert.equal((await features.setMcpConsent({ serverId: "srv1", decision: "nonsense" })).ok, false);
});

test("MCP tools on demand: Settings can connect, save tools and set consent before a task runs", async () => {
  resetStore();
  store[STORAGE_KEY] = {
    mcpServers: [
      { id: "srv2", name: "Notes", url: "https://notes.example.com/mcp", enabled: true, authToken: "secret-token" },
      { id: "srv3", name: "No URL", url: "", enabled: true },
    ],
  };
  const calls = [];
  const fakeTools = [
    { name: "list_notes" },
    { name: "create_note" },
    { name: "list_notes" },
    { name: "" },
  ];
  const deps = {
    connectServer: async (server) => {
      calls.push(["connect", server.id]);
      return { sessionId: "sess-1" };
    },
    listTools: async (server, session) => {
      calls.push(["list", server.id, session.sessionId]);
      return fakeTools;
    },
    closeSession: async (server, session) => {
      calls.push(["close", server.id, session.sessionId]);
    },
  };

  // Before any connect, the saved server is listed with no tools yet and its limits show.
  let summaries = await features.getMcpSummaries();
  let row = summaries.summaries.find((s) => s.serverId === "srv2");
  assert.equal(row.urlHost, "notes.example.com");
  assert.equal(row.tools.length, 0);
  assert.equal(row.rateLimit.perMinute, 30);
  assert.match(row.text, /calls\/min/);

  // Connect and list tools: saves names, dedupes, calls no tool and closes the session.
  const listed = await features.listMcpToolsMessage({ serverId: "srv2" }, deps);
  assert.equal(listed.ok, true);
  assert.equal(listed.count, 2);
  assert.deepEqual(listed.tools, [
    { name: "list_notes", scope: "read" },
    { name: "create_note", scope: "write" },
  ]);
  assert.deepEqual(calls, [
    ["connect", "srv2"],
    ["list", "srv2", "sess-1"],
    ["close", "srv2", "sess-1"],
  ]);
  assert.deepEqual(store[MCP_TOOLS_CACHE_KEY].srv2, ["list_notes", "create_note"]);

  // The saved list shows scopes and rate limits before any task runs, and consent can be set.
  summaries = await features.getMcpSummaries();
  row = summaries.summaries.find((s) => s.serverId === "srv2");
  assert.deepEqual(
    row.tools.map((t) => [t.name, t.scope, t.decision]),
    [
      ["list_notes", "read", null],
      ["create_note", "write", null],
    ],
  );
  assert.equal(row.rateLimit.toolPerMinute, 10);
  const blocked = await features.setMcpConsent({ serverId: "srv2", toolName: "create_note", decision: "block" });
  assert.equal(blocked.ok, true);
  row = (await features.getMcpSummaries()).summaries.find((s) => s.serverId === "srv2");
  assert.equal(row.tools.find((t) => t.name === "create_note").decision, "block");
  const server = { id: "srv2", name: "Notes", url: "https://notes.example.com/mcp" };
  const consents = await features.loadMcpConsents();
  assert.equal(features.mcpCallDecision({ server, toolName: "create_note", consents, autonomy: "auto" }).action, "block");
  assert.equal(features.mcpCallDecision({ server, toolName: "list_notes", consents, autonomy: "ask" }).action, "ask");

  // A bad server or a failed connect gives a clear error and keeps the saved list.
  assert.equal((await features.listMcpToolsMessage({ serverId: "missing" }, deps)).ok, false);
  assert.equal((await features.listMcpToolsMessage({ serverId: "srv3" }, deps)).ok, false);
  assert.equal((await features.listMcpToolsMessage({}, deps)).ok, false);
  let closed = false;
  const failed = await features.listMcpToolsMessage(
    { serverId: "srv2" },
    {
      connectServer: async () => ({ sessionId: "sess-2" }),
      listTools: async () => {
        throw new Error("HTTP 500");
      },
      closeSession: async () => {
        closed = true;
      },
    },
  );
  assert.equal(failed.ok, false);
  assert.match(failed.error, /HTTP 500/);
  assert.equal(closed, true);
  assert.deepEqual(store[MCP_TOOLS_CACHE_KEY].srv2, ["list_notes", "create_note"]);
});

test("specialists: defaults, save sanitizes, and sub-agent calls stay inside the role scope", async () => {
  resetStore();
  const defaults = await features.loadSpecialists();
  assert.ok(defaults.some((r) => r.id === "researcher"));
  const saved = await features.saveSpecialists([
    { id: "scribe", name: "Scribe", description: "Writes text", allowedTools: ["web_search", "read_page", "launch_missiles"], systemPrompt: "Write." },
    { id: "scribe", name: "Duplicate" },
    null,
  ]);
  assert.equal(saved.ok, true);
  assert.equal(saved.specialists.length, 1);
  assert.equal(saved.specialists[0].id, "scribe");
  assert.deepEqual(saved.specialists[0].allowedTools.sort(), ["finish", "read_page", "web_search"]);
  // An unknown tool was removed from the role and cannot be granted to a sub-agent.
  const { validateSubAgent, findSpecialist, DEFAULT_SPECIALISTS } = await import("../src/common/specialists.js");
  assert.equal(validateSubAgent(saved.specialists[0], "launch_missiles").ok, false);
  assert.equal(validateSubAgent(findSpecialist(defaults, "writer"), "click_element").ok, false);
  assert.equal(validateSubAgent(findSpecialist(defaults, "writer"), "web_search").ok, true);
  assert.equal(validateSubAgent({ ...DEFAULT_SPECIALISTS[0], allowedTools: ["*"] }, "web_search").ok, false);

  // A sub-agent run: the role's allowlist decides what runTool may execute.
  const { runSubAgents } = await import("../src/background/subagent.js");
  const sse = (event) => `data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`;
  const toolCall = (name) =>
    sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", type: "function", function: { name, arguments: "{}" } }] }, finish_reason: "tool_calls" }] });
  const textReply = (text) => sse({ choices: [{ delta: { content: text }, finish_reason: "stop" }] });
  const originalFetch = globalThis.fetch;
  let turn = 0;
  let lastBody = null;
  globalThis.fetch = async (_url, opts) => {
    lastBody = JSON.parse(opts.body);
    turn += 1;
    return new Response(turn === 1 ? toolCall("click_element") : textReply("All done."), { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  try {
    const provider = { id: "p", name: "Fake", type: "openai", baseUrl: "https://fake.test/v1", apiKey: "k" };
    let ran = 0;
    const out = await runSubAgents(provider, {
      model: "m",
      tasks: [{ task: "Do a thing", role: { id: "scribe", name: "Scribe", allowedTools: ["finish"], maxSteps: 3, systemPrompt: "Write." } }],
      runTool: async () => {
        ran += 1;
        return { ok: true, text: "should not run" };
      },
    });
    assert.equal(out.ok, true);
    assert.equal(ran, 0, "a tool outside the role must never reach runTool");
    // The role allows only finish, so no sub-agent tool is offered at all.
    const offered = (lastBody.tools || []).map((t) => t.name);
    assert.equal(offered.includes("click_element"), false);
    assert.equal(offered.includes("web_search"), false);
    assert.match(out.results[0], /Scribe/);
    assert.match(out.results[0], /All done\./);
    const toolMsg = (lastBody.messages || []).find((m) => m.role === "tool" || m.role === "user");
    assert.ok(toolMsg);

    // A role that allows read_page may use runTool for it when provided.
    turn = 0;
    ran = 0;
    globalThis.fetch = async (_url, opts) => {
      lastBody = JSON.parse(opts.body);
      turn += 1;
      return new Response(turn === 1 ? toolCall("read_page") : textReply("Read it."), { status: 200, headers: { "content-type": "text/event-stream" } });
    };
    const out2 = await runSubAgents(provider, {
      model: "m",
      tasks: [{ task: "Read the page", role: { id: "reader", name: "Reader", allowedTools: ["read_page", "finish"], maxSteps: 3, systemPrompt: "Read." } }],
      runTool: async (_role, name) => {
        ran += 1;
        return { ok: true, text: `read:${name}` };
      },
    });
    assert.equal(out2.ok, true);
    assert.equal(ran, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("child tasks: tracker checkpoints, honest restart state and parent filter", async () => {
  resetStore();
  const tracker = features.createChildTaskTracker("parent-1");
  const id = await tracker.start({ specialistName: "Researcher", task: "Find prices", specialistId: "researcher" });
  await tracker.checkpoint(id, "Searched once");
  let listed = await features.listChildTasks("parent-1");
  assert.equal(listed.tasks.length, 1);
  assert.equal(listed.tasks[0].status, "running");
  assert.equal(listed.tasks[0].progress.length, 2);
  // Reading stored tasks while the worker is alive does not fake a restart.
  assert.equal((await features.loadChildTasks())[0].status, "running");

  // Nothing can still be running after the worker restarts.
  const recovered = await features.recoverChildTasksOnStart();
  assert.equal(recovered[0].status, "interrupted");
  assert.match(recovered[0].error, /Interrupted/);
  assert.equal((await features.listChildTasks()).tasks[0].status, "interrupted");

  const tracker2 = features.createChildTaskTracker("parent-2");
  const id2 = await tracker2.start({ specialistName: "Writer", task: "Draft", specialistId: "writer" });
  await tracker2.finish(id2, { ok: true, result: "Drafted." });
  const forParent2 = await features.listChildTasks("parent-2");
  assert.equal(forParent2.tasks.length, 1);
  assert.equal(forParent2.tasks[0].status, "done");
  assert.equal(forParent2.tasks[0].result, "Drafted.");
  assert.equal((await features.listChildTasks("parent-1")).tasks.length, 1);
  const cleared = await features.clearChildTasks();
  assert.deepEqual(cleared.tasks, []);
});

test("skills: proposed is never active, approval needs a clean local test, versions and rollback work", async () => {
  resetStore();
  const bad = await features.proposeSkillMessage({ name: "", content: "" });
  assert.equal(bad.ok, false);
  const first = await features.proposeSkillMessage({ name: "Summarise", content: "Summarise the page in five short bullets." });
  assert.equal(first.ok, true);
  const id = first.skills[0].id;
  assert.equal(first.skills[0].status, "proposed");
  assert.equal((await features.loadActiveSkills()).length, 0, "a proposed skill must not reach the agent");

  // A skill that looks like it carries a secret is refused at approval.
  const secret = await features.proposeSkillMessage({ name: "Leaky", content: "Use key sk-proj-abcdefghijklmnopqrstuvwxyz123456 here." });
  assert.equal(secret.ok, true);
  const leakyId = secret.skills.find((s) => s.name === "Leaky").id;
  const refused = await features.approveSkillMessage(leakyId);
  assert.equal(refused.ok, false);
  assert.match(refused.error, /secret/i);

  const approved = await features.approveSkillMessage(id);
  assert.equal(approved.ok, true);
  assert.equal(approved.skills.find((s) => s.id === id).status, "approved");
  let active = await features.loadActiveSkills();
  assert.equal(active.length, 1);
  assert.match(active[0].content.instructions, /five short bullets/);

  // A change becomes a new proposed version; the approved one stays active.
  const updated = await features.updateSkillMessage(id, { content: "Summarise the page in three bullets." });
  assert.equal(updated.ok, true);
  active = await features.loadActiveSkills();
  assert.match(active[0].content.instructions, /five short bullets/);
  assert.equal(updated.skills.find((s) => s.id === id).versions.length, 2);

  const approved2 = await features.approveSkillMessage(id);
  assert.equal(approved2.ok, true);
  active = await features.loadActiveSkills();
  assert.match(active[0].content.instructions, /three bullets/);

  const rolled = await features.rollbackSkillMessage(id, 1);
  assert.equal(rolled.ok, true);
  active = await features.loadActiveSkills();
  assert.match(active[0].content.instructions, /five short bullets/);
  assert.equal((await features.rollbackSkillMessage(id, 99)).ok, false);

  const rejected = await features.rejectSkillMessage(leakyId);
  assert.equal(rejected.ok, true);
  assert.equal(rejected.skills.find((s) => s.id === leakyId).status, "rejected");
  const removed = await features.removeSkillMessage(leakyId);
  assert.equal(removed.skills.some((s) => s.id === leakyId), false);
});

test("workflows: save validates, dry-run blocks secret steps, replay prompt leaves them out", async () => {
  resetStore();
  const bad = await features.saveWorkflowMessage({ name: "", steps: [] });
  assert.equal(bad.ok, false);
  assert.ok(Array.isArray(bad.errors) && bad.errors.length > 0);

  const good = await features.saveWorkflowMessage({
    name: "Login and search",
    startUrl: "https://example.com",
    steps: [
      { action: "click", description: "Open the search box", selector: "#q" },
      { action: "type", description: "Type the password", selector: "input[type=password]", text: "hunter2" },
      { action: "type", description: "Type the query", selector: "#q", text: "trains" },
    ],
  });
  assert.equal(good.ok, true);
  assert.equal(good.workflow.steps.length, 3);
  const cfg = await loadConfig();
  assert.equal(cfg.workflows.length, 1);
  assert.equal(cfg.workflows[0].name, "Login and search");

  const dry = features.dryRunWorkflowMessage(good.workflow);
  assert.equal(dry.ok, true);
  assert.equal(dry.plan.length, 3);
  assert.equal(dry.plan[1].blocked, true);
  assert.equal(dry.plan[1].secretField, true);
  assert.equal(dry.plan[1].willSubmit, false);
  assert.equal(dry.summary.blocked, 1);
  assert.equal(dry.summary.safe, 2);

  const replay = features.replayWorkflowPrompt(good.workflow, "");
  assert.equal(replay.ok, true);
  assert.equal(replay.skipped, 1);
  assert.equal(replay.prompt.includes("hunter2"), false);
  assert.equal(replay.prompt.includes("password"), false);
  assert.match(replay.prompt, /1 step\(s\) were skipped/);
  assert.match(replay.prompt, /Type the query/);
  assert.equal(replay.prompt.includes("#pw"), false);

  const onlySecret = features.replayWorkflowPrompt(
    { name: "Secret only", steps: [{ action: "type", selector: "#pw", description: "Password", text: "hunter2" }] },
    "Replay this",
  );
  assert.equal(onlySecret.ok, false);

  const del = await features.deleteWorkflowMessage(good.workflow.id);
  assert.equal(del.ok, true);
  assert.equal((await loadConfig()).workflows.length, 0);
});

test("provider discovery probe lists models, and bad addresses are rejected", async () => {
  const fakeFetch = async (url) => {
    assert.match(String(url), /localhost:11434/);
    return new Response(JSON.stringify({ data: [{ id: "llama3:8b" }, { id: "qwen3:4b" }] }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const out = await features.probeProvidersMessage("http://localhost:11434", { fetchImpl: fakeFetch });
  assert.equal(out.ok, true);
  assert.equal(out.found.id, "ollama");
  assert.equal(out.found.needsKey, false);
  assert.deepEqual(out.models, ["llama3:8b", "qwen3:4b"]);
  assert.equal(out.probeError, undefined);

  const bad = await features.probeProvidersMessage("not a url", { fetchImpl: fakeFetch });
  assert.equal(bad.ok, false);
  assert.equal(bad.found, null);

  const offline = await features.probeProvidersMessage("http://localhost:11434", {
    fetchImpl: async () => {
      throw new Error("refused");
    },
  });
  assert.equal(offline.ok, true);
  assert.equal(offline.found.id, "ollama");
  assert.deepEqual(offline.models, []);
  assert.ok(offline.probeError);
});

test("session history search and fold over stored chats", async () => {
  resetStore();
  store["trust5.sessions.v1"] = {
    v: 1,
    currentId: null,
    items: [
      { id: "a", title: "Train times", createdAt: 1, updatedAt: 30, model: "m", provider: "p" },
      { id: "b", title: "Groceries", createdAt: 2, updatedAt: 20, model: "m", provider: "p" },
    ],
  };
  store["trust5.session.v1.a"] = {
    id: "a",
    messages: [
      { role: "user", content: "Find budget train times to Leeds" },
      { role: "assistant", content: "The cheapest is 08:15." },
    ],
  };
  store["trust5.session.v1.b"] = { id: "b", messages: [{ role: "user", content: "Milk and bread" }] };
  const found = await features.searchSessionsMessage("budget");
  assert.equal(found.ok, true);
  assert.equal(found.results.length, 1);
  assert.equal(found.results[0].id, "a");
  assert.match(found.results[0].snippet, /budget/i);
  assert.equal(found.results[0].matchCount, 1);
  const none = await features.searchSessionsMessage("zzzz");
  assert.equal(none.results.length, 0);
  const folded = await features.foldSessionMessage("a");
  assert.equal(folded.ok, true);
  assert.match(folded.summary, /User: Find budget train times/);
  assert.match(folded.summary, /Assistant: The cheapest/);
  assert.equal((await features.foldSessionMessage("missing")).ok, false);
});

test("cloud sign-in stores the token only in storage, status refreshes, 401 and sign-out clear it", async () => {
  resetStore();
  const originalFetch = globalThis.fetch;
  let calls = [];
  let mode = "ok";
  const account = { id: "acc1", email: "a@example.com", emailVerified: true };
  const fakeFetch = async (url, opts = {}) => {
    calls.push({ url: String(url), method: opts.method || "GET", auth: (opts.headers || {}).authorization || "", body: opts.body });
    const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
    if (String(url).endsWith("/v1/auth/login")) {
      if (mode === "badpass") return json(401, { error: "invalid_credentials", message: "Invalid email or password" });
      if (mode === "unverified") return json(403, { error: "email_not_verified", message: "Verify your email" });
      return json(200, { token: "tok-123", account });
    }
    if (String(url).endsWith("/v1/me")) {
      if (mode === "expired" || opts.headers?.authorization !== "Bearer tok-123") return json(401, { error: "unauthorized" });
      return json(200, { account: { ...account, email: "new@example.com" }, workspaces: [] });
    }
    if (String(url).endsWith("/v1/auth/logout")) return json(200, { ok: true });
    return json(404, { error: "not_found" });
  };
  try {
    mode = "badpass";
    const bad = await features.cloudSignIn({ email: "a@example.com", password: "wrong" }, { fetchImpl: fakeFetch });
    mode = "ok";
    assert.equal(bad.ok, false);
    assert.equal(bad.error, "Wrong email or password.");
    const sessionAfterBad = await chrome.storage.local.get("cloudSession");
    assert.equal(sessionAfterBad.cloudSession, undefined);

    const ok = await features.cloudSignIn({ email: "A@Example.com ", password: "pw" }, { fetchImpl: fakeFetch });
    assert.equal(ok.ok, true);
    assert.equal(ok.account.email, "new@example.com");
    const putLogin = calls.find((c) => c.url.endsWith("/v1/auth/login"));
    assert.match(putLogin.url, /^http:\/\/127\.0\.0\.1:47810\//);
    assert.equal(JSON.parse(putLogin.body).email, "a@example.com");
    const stored = (await chrome.storage.local.get("cloudSession")).cloudSession;
    assert.equal(stored.token, "tok-123");
    assert.equal(stored.baseUrl, "http://127.0.0.1:47810");

    // Status refreshes the account with the bearer token.
    const status = await features.cloudStatus({ fetchImpl: fakeFetch });
    assert.equal(status.ok, true);
    assert.equal(status.signedIn, true);
    assert.equal(status.account.email, "new@example.com");
    const meCall = calls.find((c) => c.url.endsWith("/v1/me"));
    assert.equal(meCall.auth, "Bearer tok-123");

    // Expired session is cleared, not kept.
    mode = "expired";
    const expired = await features.cloudStatus({ fetchImpl: fakeFetch });
    assert.equal(expired.signedIn, false);
    assert.equal((await chrome.storage.local.get("cloudSession")).cloudSession, undefined);

    // Sign in again, then sign out: server logout is called and local token is gone.
    mode = "ok";
    await features.cloudSignIn({ email: "a@example.com", password: "pw" }, { fetchImpl: fakeFetch });
    const origFetch = globalThis.fetch;
    globalThis.fetch = fakeFetch;
    try {
      await features.cloudSignOut();
    } finally {
      globalThis.fetch = origFetch;
    }
    assert.ok(calls.some((c) => c.url.endsWith("/v1/auth/logout") && c.method === "POST"));
    assert.equal((await chrome.storage.local.get("cloudSession")).cloudSession, undefined);

    // Custom server base URL is respected (trailing slash trimmed).
    const custom = await features.cloudSignIn({ email: "a@example.com", password: "pw", baseUrl: "https://cloud.example.com/" }, { fetchImpl: fakeFetch });
    assert.equal(custom.ok, true);
    assert.equal(custom.baseUrl, "https://cloud.example.com");
    assert.equal((await features.cloudStatus({ fetchImpl: async () => { throw new Error("offline"); } })).signedIn, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
