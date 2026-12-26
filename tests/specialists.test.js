// Tests for named specialist agents with fixed tool scopes (common/specialists.js).
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_SPECIALISTS,
  SPECIALISTS_MAX,
  SPECIALIST_TOOLS_MAX,
  BROWSER_TOOLS,
  defaultSpecialists,
  normalizeSpecialist,
  normalizeSpecialists,
  findSpecialist,
  isAllowedToolEntry,
  toolAllowed,
  filterToolsForRole,
  validateSubAgent,
  delegatePlan,
  publicSpecialists,
} from "../src/common/specialists.js";

test("specialists: built-in roles have unique ids, finish, and narrow scopes", () => {
  const roles = defaultSpecialists();
  assert.deepEqual(roles.map((r) => r.id), ["researcher", "coder", "shopper", "writer"]);
  for (const role of roles) {
    assert.ok(role.name && role.description && role.systemPrompt);
    assert.ok(role.maxSteps >= 1);
    assert.ok(role.allowedTools.includes("finish"), `${role.id} must be able to finish`);
    assert.equal(new Set(role.allowedTools).size, role.allowedTools.length);
  }
  const byId = Object.fromEntries(roles.map((r) => [r.id, r.allowedTools]));
  assert.ok(byId.researcher.includes("web_search"));
  assert.ok(!byId.researcher.includes("click_element"));
  assert.ok(!byId.researcher.includes("type_text"));
  assert.ok(byId.shopper.includes("click_element"));
  for (const tool of ["run_javascript", "download_file", "upload_file", "generate_image", "delegate_task"]) {
    assert.ok(!byId.shopper.includes(tool), `shopper must not get ${tool}`);
  }
  assert.ok(byId.writer.every((t) => ["read_page", "get_page_text", "web_search", "memory_search", "finish"].includes(t)));
  assert.ok(byId.coder.includes("run_javascript"));
});

test("specialists: toolAllowed checks the exact scope, finish, and never ask_user/delegate_task", () => {
  const researcher = findSpecialist(DEFAULT_SPECIALISTS, "researcher");
  assert.equal(toolAllowed(researcher, "web_search"), true);
  assert.equal(toolAllowed(researcher, "click_element"), false);
  assert.equal(toolAllowed("researcher", "read_page"), true, "role id resolves to the built-in role");
  assert.equal(toolAllowed("nobody", "read_page"), false);
  assert.equal(toolAllowed(researcher, "finish"), true, "finish is always allowed");
  assert.equal(toolAllowed({ name: "X", allowedTools: ["ask_user", "delegate_task", "finish"] }, "ask_user"), false);
  assert.equal(toolAllowed({ name: "X", allowedTools: ["ask_user", "delegate_task"] }, "delegate_task"), false);
  assert.equal(toolAllowed(researcher, ""), false);
  assert.equal(toolAllowed(researcher, null), false);
  assert.equal(toolAllowed(null, "read_page"), false);
  assert.equal(toolAllowed(researcher, "x".repeat(200)), false);
});

test("specialists: MCP tools only when the role names them exactly or by mcp_ prefix", () => {
  assert.equal(isAllowedToolEntry("mcp_github_create_issue"), true);
  assert.equal(isAllowedToolEntry("mcp_github_*"), true);
  assert.equal(isAllowedToolEntry("mcp_*"), true);
  assert.equal(isAllowedToolEntry("mcp_"), false);
  assert.equal(isAllowedToolEntry("*"), false);
  assert.equal(isAllowedToolEntry("read_*"), false);
  assert.equal(isAllowedToolEntry("not_a_tool"), false);
  assert.equal(isAllowedToolEntry(42), false);

  const role = normalizeSpecialist({
    id: "gh",
    name: "GitHub helper",
    allowedTools: ["read_page", "mcp_github_*", "*", "read_*", "mcp_slack_post"],
  });
  assert.deepEqual(role.allowedTools, ["read_page", "mcp_github_*", "mcp_slack_post", "finish"]);
  assert.equal(toolAllowed(role, "mcp_github_create_issue"), true);
  assert.equal(toolAllowed(role, "mcp_slack_post"), true);
  assert.equal(toolAllowed(role, "mcp_slack_delete"), false);
  assert.equal(toolAllowed(role, "mcp_other_tool"), false);
  assert.equal(toolAllowed(role, "click_element"), false);

  const all = [{ name: "read_page" }, "click_element", { name: "mcp_github_list" }, { name: "mcp_other_x" }];
  assert.deepEqual(
    filterToolsForRole(role, all).map((t) => (typeof t === "string" ? t : t.name)),
    ["read_page", "mcp_github_list"],
  );
  assert.deepEqual(filterToolsForRole(role, null), []);
});

test("specialists: validateSubAgent denies tools outside the role with a short reason", () => {
  const shopper = findSpecialist(DEFAULT_SPECIALISTS, "shopper");
  assert.deepEqual(validateSubAgent(shopper, "click_element"), { ok: true });
  assert.deepEqual(validateSubAgent(shopper, "finish"), { ok: true });
  const bad = validateSubAgent(shopper, "run_javascript");
  assert.equal(bad.ok, false);
  assert.match(bad.error, /Shopper specialist is not allowed to use run_javascript/);
  assert.equal(validateSubAgent(shopper, "").ok, false);
  assert.equal(validateSubAgent(null, "read_page").ok, false);
});

test("specialists: normalizeSpecialists drops junk, dedupes ids and falls back to defaults", () => {
  assert.deepEqual(normalizeSpecialists(null).map((r) => r.id), ["researcher", "coder", "shopper", "writer"]);
  assert.deepEqual(normalizeSpecialists([]).map((r) => r.id), ["researcher", "coder", "shopper", "writer"]);
  assert.deepEqual(normalizeSpecialists("nope").map((r) => r.id), ["researcher", "coder", "shopper", "writer"]);
  assert.deepEqual(normalizeSpecialists([{ nonsense: true }, null, { name: "" }]).map((r) => r.id), ["researcher", "coder", "shopper", "writer"]);

  const roles = normalizeSpecialists([
    { id: "My Helper!", name: "My Helper", allowedTools: ["read_page", "read_page", "made_up"], maxSteps: 999, systemPrompt: "" },
    { id: "my-helper", name: "Duplicate", allowedTools: ["click_element"] },
    { name: "No Id", allowedTools: [] },
    null,
  ]);
  assert.equal(roles.length, 2);
  assert.equal(roles[0].id, "my-helper");
  assert.equal(roles[0].name, "My Helper");
  assert.deepEqual(roles[0].allowedTools, ["read_page", "finish"]);
  assert.equal(roles[0].maxSteps, 50, "max steps is clamped");
  assert.match(roles[0].systemPrompt, /My Helper specialist/);
  assert.equal(roles[1].id, "no-id");
  assert.deepEqual(roles[1].allowedTools, ["finish"], "finish added to a role with no tools");
});

test("specialists: limits on role count, tool count and text length hold", () => {
  const many = [];
  for (let i = 0; i < SPECIALISTS_MAX + 8; i++) many.push({ id: "r" + i, name: "Role " + i, allowedTools: BROWSER_TOOLS });
  const roles = normalizeSpecialists(many);
  assert.equal(roles.length, SPECIALISTS_MAX);
  assert.ok(roles[0].allowedTools.length <= SPECIALIST_TOOLS_MAX);
  assert.ok(roles[0].allowedTools.includes("finish"));

  const long = normalizeSpecialist({ name: "n".repeat(120), description: "d".repeat(400), systemPrompt: "p".repeat(5000), maxSteps: 0 });
  assert.ok(long.name.length <= 40);
  assert.ok(long.description.length <= 160);
  assert.ok(long.systemPrompt.length <= 1200);
  assert.equal(long.maxSteps, 1, "zero steps is raised to one");
  assert.equal(normalizeSpecialist({ name: "st" }).maxSteps, 10, "default step cap");
});

test("specialists: delegatePlan validates the manager, the roles and the task text", () => {
  assert.equal(delegatePlan(null, [], DEFAULT_SPECIALISTS).ok, false);
  assert.equal(delegatePlan(null, null, DEFAULT_SPECIALISTS).ok, false);

  const ok = delegatePlan(null, ["Find the prices", { task: "Check the docs", role: "writer" }], DEFAULT_SPECIALISTS);
  assert.equal(ok.ok, true);
  assert.equal(ok.plan.length, 2);
  assert.equal(ok.plan[0].specialistId, "researcher", "default role is researcher");
  assert.equal(ok.plan[1].specialistId, "writer");
  assert.ok(ok.plan[0].allowedTools.includes("web_search"));
  assert.ok(!ok.plan[0].allowedTools.includes("click_element"));

  const unknown = delegatePlan(null, [{ task: "x", role: "astronaut" }], DEFAULT_SPECIALISTS);
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /Unknown specialist "astronaut"/);
  assert.deepEqual(unknown.errors, [{ index: 0, error: 'Unknown specialist "astronaut".' }]);

  const empty = delegatePlan(null, [{ task: "   ", role: "writer" }], DEFAULT_SPECIALISTS);
  assert.equal(empty.ok, false);

  const tooMany = delegatePlan(null, ["a", "b", "c", "d", "e", "f"], DEFAULT_SPECIALISTS);
  assert.equal(tooMany.ok, false);
  assert.match(tooMany.error, /At most 5/);

  const researcher = findSpecialist(DEFAULT_SPECIALISTS, "researcher");
  const denied = delegatePlan(researcher, ["a"], DEFAULT_SPECIALISTS);
  assert.equal(denied.ok, false, "a researcher role has no delegate_task");
  assert.deepEqual(denied.plan, []);

  const manager = normalizeSpecialist({ id: "manager", name: "Manager", allowedTools: ["delegate_task", "read_page"] });
  const allowed = delegatePlan(manager, ["a"], DEFAULT_SPECIALISTS);
  assert.equal(allowed.ok, true);
  assert.equal(delegatePlan("coder", ["a"], DEFAULT_SPECIALISTS).ok, false);
});

test("specialists: publicSpecialists marks built-ins and does not share arrays", () => {
  const list = publicSpecialists([{ id: "researcher", name: "Researcher", allowedTools: ["read_page"] }, { id: "custom", name: "Custom", allowedTools: ["click_element"] }]);
  assert.equal(list.length, 2);
  assert.equal(list[0].builtin, true);
  assert.equal(list[1].builtin, false);
  list[0].allowedTools.push("click_element");
  assert.ok(!DEFAULT_SPECIALISTS[0].allowedTools.includes("click_element"), "defaults are not mutated through the copy");
});
