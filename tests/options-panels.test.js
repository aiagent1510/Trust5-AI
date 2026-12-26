import test from "node:test";
import assert from "node:assert/strict";
import {
  formatRuleDate,
  standingRuleRows,
  mcpDecisionLabel,
  mcpScopeLabel,
  mcpSummaryRows,
  specialistDrafts,
  specialistDraftToSave,
  validateSpecialistDraft,
  skillStatusLabel,
  skillRowView,
  workflowPlanRows,
  workflowDraft,
  discoveryCandidates,
  cloudAccountRows,
  cloudAppUrl,
} from "../src/options/options-panels.js";

test("standing rules view: labels, dates and junk filtering", () => {
  assert.equal(formatRuleDate(null), "Not dated");
  assert.equal(formatRuleDate(0), "Not dated");
  assert.equal(formatRuleDate("nope"), "Not dated");
  assert.match(formatRuleDate(Date.UTC(2026, 11, 20, 12, 0), "en-GB"), /2026/);

  const rows = standingRuleRows([
    { origin: "https://example.com", rule: "allow", updatedAt: Date.UTC(2026, 0, 2) },
    { origin: "https://bank.test", rule: "block", updatedAt: null },
    { origin: "", rule: "allow" },
    null,
  ]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].ruleLabel, "Always allowed");
  assert.equal(rows[1].ruleLabel, "Blocked");
  assert.equal(rows[1].dateLabel, "Not dated");
  assert.equal(standingRuleRows(null).length, 0);
});

test("MCP summary rows: decisions, scopes, rate-limit text and missing fields", () => {
  assert.equal(mcpDecisionLabel("always"), "Always allowed");
  assert.equal(mcpDecisionLabel("block"), "Blocked");
  assert.equal(mcpDecisionLabel(undefined), "Ask first");
  assert.equal(mcpScopeLabel("read"), "Read");
  assert.equal(mcpScopeLabel("write"), "Write");

  const rows = mcpSummaryRows([
    {
      serverId: "s1",
      name: "GitHub",
      urlHost: "mcp.example.com",
      text: "GitHub (mcp.example.com): 2 tools — 1 read, 1 write.",
      rateLimit: { perMinute: 30, toolPerMinute: 10 },
      tools: [
        { name: "list_issues", scope: "read", decision: "always" },
        { name: "create_issue", scope: "write", decision: "block" },
        { name: "odd", scope: "weird" },
        { name: "" },
      ],
    },
    null,
    { name: "No tools" },
  ]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].rateLimitText, "Rate limit: 30 calls/min per server, 10 per tool.");
  assert.equal(rows[0].tools.length, 3);
  assert.deepEqual(rows[0].tools[0], {
    name: "list_issues",
    scope: "read",
    scopeLabel: "Read",
    decision: "always",
    decisionLabel: "Always allowed",
  });
  assert.equal(rows[0].tools[1].decisionLabel, "Blocked");
  assert.equal(rows[0].tools[2].scope, "write");
  assert.equal(rows[0].tools[2].decision, "ask");
  assert.equal(rows[1].rateLimitText, "");
  assert.equal(mcpSummaryRows(undefined).length, 0);
});

test("specialist drafts: copy, save shape and validation", () => {
  const source = [{ id: "r1", name: "Researcher", description: "Reads", allowedTools: ["web_search", "finish"], maxSteps: 8, systemPrompt: "Be short." }];
  const drafts = specialistDrafts(source);
  drafts[0].name = "Changed";
  assert.equal(source[0].name, "Researcher", "source must not be mutated");

  const saved = specialistDraftToSave({ id: "r1", name: "  Reader ", description: " d ", allowedTools: ["read_page", ""], maxSteps: 999, systemPrompt: " p " });
  assert.deepEqual(saved, { id: "r1", name: "Reader", description: "d", allowedTools: ["read_page"], maxSteps: 50, systemPrompt: "p" });

  assert.equal(validateSpecialistDraft({ name: "", allowedTools: ["finish"], maxSteps: 5 }).ok, false);
  assert.equal(validateSpecialistDraft({ name: "A".repeat(41), allowedTools: ["finish"], maxSteps: 5 }).ok, false);
  assert.equal(validateSpecialistDraft({ name: "No tools", allowedTools: [], maxSteps: 5 }).ok, false);
  assert.equal(validateSpecialistDraft({ name: "No finish", allowedTools: ["read_page"], maxSteps: 5 }).ok, false);
  assert.equal(validateSpecialistDraft({ name: "Bad steps", allowedTools: ["finish"], maxSteps: 0 }).ok, false);
  assert.equal(validateSpecialistDraft({ name: "Good", allowedTools: ["read_page", "finish"], maxSteps: 5 }).ok, true);
});

test("skills view: statuses and version actions", () => {
  assert.equal(skillStatusLabel("approved"), "Approved");
  assert.equal(skillStatusLabel("rejected"), "Rejected");
  assert.equal(skillStatusLabel("proposed"), "Proposed — not active");

  const view = skillRowView({
    id: "s1",
    name: "Reorder",
    description: "Reorders a list",
    status: "approved",
    activeVersion: 1,
    versions: [
      { v: 1, note: "First", content: { instructions: "Old text" }, approvedAt: 100 },
      { v: 2, note: "Change", content: { instructions: "New text" }, approvedAt: null },
    ],
  });
  assert.equal(view.name, "Reorder");
  assert.equal(view.activeLabel, "Active version: v1");
  assert.equal(view.latestInstructions, "New text");
  assert.equal(view.versions.length, 2);
  assert.equal(view.versions[0].canApprove, false);
  assert.equal(view.versions[0].canRollback, false);
  assert.equal(view.versions[1].canApprove, true);
  assert.equal(view.versions[1].canRollback, false);

  const rollback = skillRowView({ id: "x", status: "approved", activeVersion: 2, versions: [{ v: 1, content: {}, approvedAt: 5 }, { v: 2, content: {}, approvedAt: 8 }] });
  assert.equal(rollback.versions[0].canRollback, true);

  const junk = skillRowView({ name: "", status: "weird", versions: [null] });
  assert.equal(junk.status, "proposed");
  assert.equal(junk.name, "Untitled skill");
  assert.equal(junk.activeLabel, "No active version");
});

test("workflow dry-run rows: blocked, secret fields and never submitting", () => {
  const out = workflowPlanRows([
    { index: 0, action: "click", actionLabel: "Click", targetLabel: "Sign in", highlight: true, notes: ["Highlights the element only."], willSubmit: false },
    { index: 1, action: "type", actionLabel: "Type", targetLabel: "Password", blocked: true, secretField: true, notes: ["Not replayed."], willSubmit: false },
  ]);
  assert.equal(out.rows.length, 2);
  assert.equal(out.rows[0].indexLabel, "Step 1");
  assert.deepEqual(out.rows[0].tags, ["Highlights element only"]);
  assert.equal(out.rows[0].willSubmit, false);
  assert.deepEqual(out.rows[1].tags, ["Blocked", "Secret field"]);
  assert.equal(out.rows[1].blocked, true);
  assert.match(out.summaryText, /2 steps: 1 ready, 1 blocked/);
  assert.match(out.summaryText, /Nothing runs/);
  const empty = workflowPlanRows(null);
  assert.equal(empty.rows.length, 0);
  assert.equal(empty.summaryText, "Nothing to preview.");
});

test("workflow draft: keeps editable fields and drops junk steps", () => {
  const draft = workflowDraft({
    id: "wf1",
    name: "Buy milk",
    startUrl: "https://shop.test",
    extra: "drop me",
    steps: [
      { action: "click", description: "Open", selector: "#open", text: "ignored-for-click" },
      { action: "type", description: "Search", text: "milk" },
      null,
      "junk",
    ],
  });
  assert.deepEqual(draft, {
    id: "wf1",
    name: "Buy milk",
    startUrl: "https://shop.test",
    steps: [
      { action: "click", description: "Open", selector: "#open" },
      { action: "type", description: "Search", text: "milk" },
    ],
  });
  assert.deepEqual(workflowDraft(null), { id: "", name: "Untitled workflow", startUrl: "", steps: [] });
});

test("discovery candidates: single, list, models cap and junk", () => {
  const one = discoveryCandidates({ ok: true, found: { id: "ollama", name: "Ollama", kind: "local", baseUrl: "http://localhost:11434/v1", needsKey: false }, models: ["llama3", "qwen"] });
  assert.equal(one.length, 1);
  assert.equal(one[0].kindLabel, "Local server");
  assert.equal(one[0].needsKey, false);
  assert.deepEqual(one[0].models, ["llama3", "qwen"]);

  const hosted = discoveryCandidates({ ok: true, found: [{ id: "openai", name: "OpenAI", kind: "hosted", baseUrl: "https://api.openai.com/v1", needsKey: true }] });
  assert.equal(hosted[0].kindLabel, "Hosted provider");
  assert.equal(hosted[0].needsKey, true);
  assert.deepEqual(hosted[0].models, []);

  const many = discoveryCandidates({ found: { name: "Big", kind: "custom", baseUrl: "https://x.test/v1", models: Array.from({ length: 80 }, (_, i) => `m${i}`) } });
  assert.equal(many[0].models.length, 50);
  assert.equal(many[0].kindLabel, "Custom endpoint");
  assert.equal(discoveryCandidates(null).length, 0);
  assert.equal(discoveryCandidates({ found: [{ name: "No url" }] }).length, 0);
});

test("cloud account rows: signed-out, account fields, plan and no token", () => {
  assert.deepEqual(cloudAccountRows(false, { email: "a@b.c" }, "http://127.0.0.1:47810"), []);
  const rows = cloudAccountRows(
    true,
    { id: "a1", email: "me@example.com", name: "Me", emailVerified: true, plan: "pro", createdAt: Date.UTC(2026, 0, 5), token: "secret-token" },
    "http://127.0.0.1:47810",
    "en-GB",
  );
  const map = Object.fromEntries(rows.map((r) => [r.label, r.value]));
  assert.equal(map.Email, "me@example.com");
  assert.equal(map.Name, "Me");
  assert.equal(map["Email verified"], "Yes");
  assert.equal(map.Plan, "Pro");
  assert.equal(map.Server, "http://127.0.0.1:47810");
  assert.ok(map.Joined);
  assert.ok(!JSON.stringify(rows).includes("secret-token"));

  const withWs = cloudAccountRows(true, { email: "x@y.z", emailVerified: false, workspaces: [{ id: "ws_1", name: "Home", plan: "free" }] }, "", "en-GB");
  const wsMap = Object.fromEntries(withWs.map((r) => [r.label, r.value]));
  assert.equal(wsMap.Plan, "Free");
  assert.equal(wsMap.Workspace, "ws_1");
  assert.equal(wsMap["Email verified"], "No");
  assert.equal(wsMap.Server, undefined);

  assert.equal(cloudAppUrl("http://127.0.0.1:47810/"), "http://127.0.0.1:47810/app");
  assert.equal(cloudAppUrl(""), "http://127.0.0.1:47810/app");
});
