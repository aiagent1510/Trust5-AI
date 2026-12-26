// Storage-backed handlers for the v0.22.0 features: standing site rules,
// MCP per-tool consent, specialist roles, child-task checkpoints, skills,
// workflow editing, provider discovery, session search and cloud sign-in.
//
// The service worker calls these from its message switch. Everything here is
// plain async code over chrome.storage.local (plus fetch for cloud and model
// probes), and every function tolerates a missing chrome object so it can be
// unit-tested in Node with a small fake, like the rest of src/background.

import {
  STORAGE_KEY,
  SITE_RULE_META_KEY,
  MCP_CONSENTS_KEY,
  MCP_TOOLS_CACHE_KEY,
  SPECIALISTS_KEY,
  CHILD_TASKS_KEY,
  SKILLS_KEY,
  CLOUD_SESSION_KEY,
} from "../common/constants.js";
import { loadConfig, saveConfig, loadSessionIndex, loadSessionBody } from "./storage.js";
import {
  listStandingRules as rulesList,
  summarizeRules,
  setRule as rulesSet,
  revokeRule as rulesRevoke,
  readRuleMeta,
} from "../common/standing-rules.js";
import {
  normalizeConsents,
  grantConsent,
  revokeConsent,
  decideMcpCall,
  rateLimitFor,
  toolScope,
  dataFlowSummary,
} from "../common/mcp-consent.js";
import { normalizeSpecialists, defaultSpecialists } from "../common/specialists.js";
import {
  createChildTask,
  checkpointChildTask,
  finishChildTask,
  recoverAfterRestart,
  readChildTasks,
  upsertChildTask,
  childrenForParent,
  normalizeChildTask,
} from "../common/child-tasks.js";
import * as Skills from "../common/skills.js";
import {
  readWorkflow,
  validateWorkflow,
  dryRunPlan,
  dryRunSummary,
} from "../common/workflow-edit.js";
import { discoverFromUrl, modelListRequest, DEFAULT_PROBE_TIMEOUT_MS } from "../common/provider-discovery.js";
import { searchSessions as searchHistory, foldSession as foldHistory } from "../common/session-search.js";
import { containsSecret } from "../common/secret-redaction.js";
import { normalizeAiMode, managedProviderFromSession } from "../common/ai-mode.js";
import { connectServer, listTools, closeSession } from "./mcp.js";

export const CLOUD_DEFAULT_BASE_URL = "http://127.0.0.1:47810";
const CLOUD_TIMEOUT_MS = 8000;
const PROBE_TIMEOUT_MS = DEFAULT_PROBE_TIMEOUT_MS + 1000;

// ---------------------------------------------------------------------------
// Storage helpers
// ---------------------------------------------------------------------------

function localArea() {
  try {
    return (typeof chrome !== "undefined" && chrome && chrome.storage && chrome.storage.local) || null;
  } catch {
    return null;
  }
}

async function readKey(key) {
  const area = localArea();
  if (!area) return undefined;
  try {
    const raw = await area.get(key);
    return raw ? raw[key] : undefined;
  } catch {
    return undefined;
  }
}

async function writeKey(key, value) {
  const area = localArea();
  if (!area) return false;
  try {
    await area.set({ [key]: value });
    return true;
  } catch {
    return false;
  }
}

async function removeKey(key) {
  const area = localArea();
  if (!area) return;
  try {
    await area.remove(key);
  } catch {
    /* best effort */
  }
}

function objOr(value, fallback) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : fallback;
}

function friendlyError(value, fallback = "Something went wrong.") {
  const s = String(value == null ? "" : value).trim();
  return s ? s.slice(0, 300) : fallback;
}

// ---------------------------------------------------------------------------
// 1. Standing site rules (origin, rule, date, revoke)
// ---------------------------------------------------------------------------

export async function loadRuleMeta() {
  return readRuleMeta(await readKey(SITE_RULE_META_KEY));
}

export async function listStandingRules() {
  const config = await loadConfig();
  const meta = await loadRuleMeta();
  const rules = rulesList(config.sitePermissions, meta);
  return { ok: true, rules, summary: summarizeRules(rules) };
}

export async function setStandingRule(origin, rule, now = Date.now()) {
  const config = await loadConfig();
  const meta = await loadRuleMeta();
  const out = rulesSet(config.sitePermissions, meta, origin, rule, now);
  if (!out.ok) return { ok: false, error: "Use an http(s) site address and the rule allow or block." };
  config.sitePermissions = out.sitePermissions;
  await saveConfig(config);
  await writeKey(SITE_RULE_META_KEY, out.ruleMeta);
  const rules = rulesList(out.sitePermissions, out.ruleMeta);
  return { ok: true, origin: out.origin, rule: out.rule, rules, summary: summarizeRules(rules) };
}

export async function revokeStandingRule(origin) {
  const config = await loadConfig();
  const meta = await loadRuleMeta();
  const out = rulesRevoke(config.sitePermissions, meta, origin);
  if (out.revoked) {
    config.sitePermissions = out.sitePermissions;
    await saveConfig(config);
  }
  await writeKey(SITE_RULE_META_KEY, out.ruleMeta);
  const rules = rulesList(out.sitePermissions, out.ruleMeta);
  return { ok: true, revoked: out.revoked, rules, summary: summarizeRules(rules) };
}

// ---------------------------------------------------------------------------
// 2. MCP per-tool consent, tool cache and summaries
// ---------------------------------------------------------------------------

export async function loadMcpConsents() {
  return normalizeConsents(await readKey(MCP_CONSENTS_KEY));
}

export async function saveMcpConsents(consents) {
  const clean = normalizeConsents(consents);
  await writeKey(MCP_CONSENTS_KEY, clean);
  return clean;
}

export async function setMcpConsent({ serverId, toolName, decision, serverLevel } = {}) {
  const id = typeof serverId === "string" ? serverId.trim() : "";
  if (!id) return { ok: false, error: "Choose an MCP server.", consents: await loadMcpConsents() };
  const tool = typeof toolName === "string" ? toolName.trim() : "";
  let consents = await loadMcpConsents();
  const level = serverLevel === true || (serverLevel == null && !tool);
  if (decision === "revoke") {
    consents = revokeConsent(consents, id, tool || "");
  } else if (decision === "always" || decision === "block") {
    consents = grantConsent(consents, { serverId: id, toolName: tool, decision, serverLevel: level });
  } else if (decision === "once") {
    // A once-only grant lives in one run's memory, not in storage.
    return { ok: true, consents, note: "Once-only consent applies to the current task and is not saved." };
  } else {
    return { ok: false, error: "Unknown consent decision.", consents };
  }
  consents = await saveMcpConsents(consents);
  return { ok: true, consents };
}

// Remote tool names seen when a server last connected, so Settings can show
// scopes and consent per tool without making network calls itself.
export async function recordMcpTools(serverId, toolNames) {
  const id = typeof serverId === "string" ? serverId : "";
  if (!id) return;
  const cache = { ...objOr(await readKey(MCP_TOOLS_CACHE_KEY), {}) };
  cache[id] = (Array.isArray(toolNames) ? toolNames : []).filter((n) => typeof n === "string" && n).slice(0, 200);
  await writeKey(MCP_TOOLS_CACHE_KEY, cache);
}

export async function loadMcpToolCache() {
  return objOr(await readKey(MCP_TOOLS_CACHE_KEY), {});
}

// Connect to one saved MCP server and list its tools. No tool is called and no
// arguments are sent. The tool names are saved in MCP_TOOLS_CACHE_KEY so
// Settings can show scopes, consent switches and rate limits before any task
// runs. `deps` lets tests pass fake connect/list/close functions.
export async function listMcpToolsMessage({ serverId } = {}, deps = {}) {
  const id = typeof serverId === "string" ? serverId.trim() : "";
  if (!id) return { ok: false, error: "Choose an MCP server." };
  const config = await loadConfig();
  const servers = Array.isArray(config.mcpServers) ? config.mcpServers : [];
  const server = servers.find((s) => s && s.id === id);
  if (!server) return { ok: false, error: "MCP server not found. Save the server first." };
  if (!server.url) return { ok: false, error: "Enter a server URL first." };
  const connect = deps.connectServer || connectServer;
  const list = deps.listTools || listTools;
  const close = deps.closeSession || closeSession;
  let session = null;
  try {
    session = await connect(server);
    const remote = await list(server, session);
    const names = [];
    for (const t of Array.isArray(remote) ? remote : []) {
      const name = typeof t === "string" ? t : t && typeof t.name === "string" ? t.name : "";
      if (name && !names.includes(name)) names.push(name);
    }
    await recordMcpTools(id, names);
    const overrides = objOr(server.toolScopes, null) || undefined;
    const tools = names.map((name) => ({ name, scope: toolScope(name, overrides) }));
    return { ok: true, serverId: id, tools, count: tools.length };
  } catch (e) {
    return { ok: false, error: friendlyError(e && e.message, "Could not connect to the MCP server.") };
  } finally {
    if (session) {
      try {
        await close(server, session);
      } catch {
        /* session teardown is best effort */
      }
    }
  }
}

export async function getMcpSummaries() {
  const config = await loadConfig();
  const consents = await loadMcpConsents();
  const cache = await loadMcpToolCache();
  const servers = Array.isArray(config.mcpServers) ? config.mcpServers.filter((s) => s && s.id) : [];
  const summaries = servers.map((server) => {
    const overrides = objOr(server.toolScopes, null) || undefined;
    const cached = Array.isArray(cache[server.id]) ? cache[server.id] : [];
    // Saved tool list plus any tool names with a scope override, deduped.
    const names = [...new Set([...cached, ...Object.keys(objOr(server.toolScopes, {}))])];
    const entry = consents[server.id] || null;
    const tools = names.map((name) => ({
      name,
      scope: toolScope(name, overrides),
      decision: (entry && entry.tools && entry.tools[name]) || (entry && entry.serverGrant === "always" ? "always" : entry && entry.serverGrant === "block" ? "block" : null),
    }));
    let urlHost = "";
    try {
      urlHost = new URL(server.url).host;
    } catch {
      /* invalid URL shown empty */
    }
    const limits = rateLimitFor(server);
    return {
      serverId: server.id,
      id: server.id,
      name: server.name || "MCP server",
      urlHost,
      enabled: server.enabled !== false,
      trusted: server.trustAllTools === true,
      serverGrant: entry ? entry.serverGrant : null,
      tools,
      rateLimit: limits,
      text: dataFlowSummary(server, names, consents, overrides),
    };
  });
  return { ok: true, summaries };
}

// One MCP call's decision, exported so the agent and tests share the logic.
export function mcpCallDecision({ server, toolName, consents, sessionGrants, autonomy }) {
  return decideMcpCall({ server, toolName, consents, sessionGrants, autonomy });
}

// ---------------------------------------------------------------------------
// 3. Specialist roles
// ---------------------------------------------------------------------------

export async function loadSpecialists() {
  const raw = await readKey(SPECIALISTS_KEY);
  return Array.isArray(raw) ? normalizeSpecialists(raw) : defaultSpecialists();
}

export async function saveSpecialists(list) {
  const specialists = normalizeSpecialists(list);
  await writeKey(SPECIALISTS_KEY, specialists);
  return { ok: true, specialists };
}

// ---------------------------------------------------------------------------
// 4. Background child tasks with checkpoints
// ---------------------------------------------------------------------------

let childWrite = Promise.resolve();
function queueChild(fn) {
  const job = childWrite.then(fn);
  childWrite = job.catch(() => {});
  return job;
}

// Stored tasks as they are; does NOT mark running tasks interrupted, because
// a running task here is one this worker is still running.
export async function loadChildTasks() {
  const raw = await readKey(CHILD_TASKS_KEY);
  return readChildTasks(raw, { recover: false });
}

// Called once when the worker starts: nothing can still be running from a
// previous worker life, so stale "running" tasks become "interrupted".
export async function recoverChildTasksOnStart() {
  return queueChild(async () => {
    const raw = await readKey(CHILD_TASKS_KEY);
    if (!Array.isArray(raw) || !raw.length) return [];
    const before = readChildTasks(raw, { recover: false });
    const after = recoverAfterRestart(raw);
    const changed = JSON.stringify(before) !== JSON.stringify(after);
    if (changed) await writeKey(CHILD_TASKS_KEY, after);
    return after;
  });
}

export async function listChildTasks(parentTaskId) {
  const tasks = await loadChildTasks();
  const list = parentTaskId ? childrenForParent(tasks, parentTaskId, { recover: false }) : tasks;
  return { ok: true, tasks: list };
}

export async function clearChildTasks() {
  return queueChild(async () => {
    await writeKey(CHILD_TASKS_KEY, []);
    return { ok: true, tasks: [] };
  });
}

// Per-run tracker passed to the agent loop. start() returns the new id; the
// list write is serialized with every other child-task write.
export function createChildTaskTracker(parentTaskId) {
  const parent = typeof parentTaskId === "string" && parentTaskId ? parentTaskId.slice(0, 80) : null;
  const update = (id, fn) =>
    queueChild(async () => {
      const tasks = await loadChildTasks();
      const cur = tasks.find((t) => t && t.id === id);
      if (!cur) return null;
      const next = fn(cur);
      if (!next) return cur;
      await writeKey(CHILD_TASKS_KEY, upsertChildTask(tasks, next));
      return next;
    });
  return {
    parentTaskId: parent,
    async start(entry = {}) {
      const task = createChildTask({
        id: `child-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
        parentTaskId: parent,
        title: `${entry.specialistName || "Specialist"}: ${entry.task || "Sub-task"}`,
        prompt: entry.task || "",
        role: entry.specialistId || entry.role || "",
      });
      return queueChild(async () => {
        const tasks = await loadChildTasks();
        await writeKey(CHILD_TASKS_KEY, upsertChildTask(tasks, task));
        return task.id;
      });
    },
    async checkpoint(id, note) {
      if (!id) return null;
      return update(id, (cur) => checkpointChildTask(cur, note));
    },
    async finish(id, outcome = {}) {
      if (!id) return null;
      return update(id, (cur) => finishChildTask(cur, outcome));
    },
  };
}

// ---------------------------------------------------------------------------
// 5. Skills: propose, test locally, approve, version, rollback
// ---------------------------------------------------------------------------

export async function loadSkillsState() {
  return Skills.readSkillsState(await readKey(SKILLS_KEY));
}

export async function saveSkillsState(state) {
  const clean = Skills.readSkillsState(state);
  await writeKey(SKILLS_KEY, clean);
  return clean;
}

function skillsOut(state, extra = {}) {
  return { ok: true, skills: Skills.listSkills(state), ...extra };
}

export async function listSkillsMessage() {
  const state = await loadSkillsState();
  return { ok: true, skills: Skills.listSkills(state) };
}

export async function loadActiveSkills() {
  return Skills.getActiveSkills(await loadSkillsState());
}

export async function proposeSkillMessage(skill) {
  const before = await loadSkillsState();
  const next = Skills.proposeSkill(before, skill);
  if (JSON.stringify(before) === JSON.stringify(next)) {
    return { ok: false, error: "Add a skill name and some text to propose it.", skills: Skills.listSkills(before) };
  }
  await saveSkillsState(next);
  return skillsOut(next);
}

export async function updateSkillMessage(id, changes) {
  const before = await loadSkillsState();
  if (!Skills.getSkill(before, id)) return { ok: false, error: "Skill not found.", skills: Skills.listSkills(before) };
  const next = Skills.updateSkill(before, id, changes || {});
  if (JSON.stringify(before) === JSON.stringify(next)) {
    return { ok: false, error: "The change was empty or invalid.", skills: Skills.listSkills(before) };
  }
  await saveSkillsState(next);
  return skillsOut(next);
}

// Local test before approval: the version's text must be non-empty and must
// not look like it carries a secret. No page or model is touched.
export function testSkillVersion(skill, version) {
  if (!skill || !Array.isArray(skill.versions) || !skill.versions.length) {
    return { ok: false, error: "The skill has no version to test." };
  }
  const v = version == null ? skill.versions[skill.versions.length - 1] : skill.versions.find((x) => x.v === Number(version));
  if (!v) return { ok: false, error: "That skill version does not exist." };
  // Content is { instructions, steps } (sanitized) — gather every text field.
  const c = v.content;
  const content = (
    typeof c === "string"
      ? c
      : [
          c && c.instructions ? String(c.instructions) : "",
          ...((c && Array.isArray(c.steps) ? c.steps : []).map((s) => [s && s.text, s && s.description, s && s.selector, s && s.value].filter(Boolean).join(" "))),
        ].join("\n")
  ).trim();
  if (!content) return { ok: false, error: "The skill text is empty." };
  if (containsSecret(content)) {
    return { ok: false, error: "The skill text looks like it holds a secret (key, token, password or card number). Remove it before approving." };
  }
  return { ok: true, note: "Text checked: not empty, no secret-looking values." };
}

export async function approveSkillMessage(id, version) {
  const state = await loadSkillsState();
  const skill = Skills.getSkill(state, id);
  if (!skill) return { ok: false, error: "Skill not found.", skills: Skills.listSkills(state) };
  const testResult = testSkillVersion(skill, version);
  const review = Skills.reviewSkill(testResult);
  if (!review.ok) return { ok: false, error: review.reason, skills: Skills.listSkills(state) };
  const next = Skills.approveSkill(state, id, { testResult, version });
  if (JSON.stringify(state) === JSON.stringify(next)) {
    return { ok: false, error: "That version could not be approved.", skills: Skills.listSkills(state) };
  }
  await saveSkillsState(next);
  return skillsOut(next, { testResult });
}

export async function rejectSkillMessage(id) {
  const state = await loadSkillsState();
  if (!Skills.getSkill(state, id)) return { ok: false, error: "Skill not found.", skills: Skills.listSkills(state) };
  const next = Skills.rejectSkill(state, id);
  await saveSkillsState(next);
  return skillsOut(next);
}

export async function rollbackSkillMessage(id, version) {
  const state = await loadSkillsState();
  if (!Skills.getSkill(state, id)) return { ok: false, error: "Skill not found.", skills: Skills.listSkills(state) };
  const next = Skills.rollbackSkill(state, id, version);
  if (JSON.stringify(state) === JSON.stringify(next)) {
    return { ok: false, error: "Only an approved earlier version can be restored.", skills: Skills.listSkills(state) };
  }
  await saveSkillsState(next);
  return skillsOut(next);
}

export async function removeSkillMessage(id) {
  const state = await loadSkillsState();
  if (!Skills.getSkill(state, id)) return { ok: false, error: "Skill not found.", skills: Skills.listSkills(state) };
  const next = Skills.removeSkill(state, id);
  await saveSkillsState(next);
  return skillsOut(next);
}

// ---------------------------------------------------------------------------
// 6. Workflow editor support and dry-run
// ---------------------------------------------------------------------------

export async function saveWorkflowMessage(workflow) {
  const config = await loadConfig();
  // Validate the raw input before defaults hide an empty name.
  const raw = workflow && typeof workflow === "object" && !Array.isArray(workflow) ? workflow : null;
  const validation = validateWorkflow(raw);
  if (!validation.ok) {
    return { ok: false, error: validation.errors[0] ? validation.errors[0].message : "Invalid workflow.", errors: validation.errors };
  }
  const wf = readWorkflow(raw);
  if (!wf) return { ok: false, error: "Invalid workflow.", errors: [] };
  const id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim().slice(0, 80) : wf.id;
  const saved = { id, name: wf.name, startUrl: wf.startUrl, steps: wf.steps };
  const list = Array.isArray(config.workflows) ? config.workflows : [];
  config.workflows = list.some((w) => w && w.id === id) ? list.map((w) => (w && w.id === id ? saved : w)) : [...list, saved];
  await saveConfig(config);
  return { ok: true, workflow: saved, workflows: config.workflows };
}

export async function deleteWorkflowMessage(id) {
  const config = await loadConfig();
  const list = Array.isArray(config.workflows) ? config.workflows : [];
  const next = list.filter((w) => !(w && w.id === id));
  if (next.length !== list.length) {
    config.workflows = next;
    await saveConfig(config);
  }
  return { ok: true, workflows: next };
}

export function dryRunWorkflowMessage(workflow) {
  const plan = dryRunPlan(workflow);
  return { ok: true, plan, summary: dryRunSummary(plan) };
}

// A replay prompt built from the safe steps only. Blocked steps (secret
// fields, card numbers, password-looking text) are listed as skipped and
// never described for the model to perform.
export function replayWorkflowPrompt(workflow, rawTask = "") {
  const wf = readWorkflow(workflow);
  if (!wf) return { ok: false, error: "Workflow not found." };
  const plan = dryRunPlan(wf);
  const safe = plan.filter((e) => e.safe === true && e.blocked !== true);
  if (!safe.length) {
    return { ok: false, error: "This workflow has no steps that can safely run. Secret-field steps are never replayed." };
  }
  if (safe.length === plan.length && rawTask) {
    return { ok: true, prompt: String(rawTask), plan, summary: dryRunSummary(plan), skipped: 0 };
  }
  const lines = safe.map((e) => {
    const label = e.targetLabel || e.actionLabel || e.action;
    return `- ${e.actionLabel || e.action}: ${String(label).replace(/\s+/g, " ").slice(0, 200)}`;
  });
  const skipped = plan.length - safe.length;
  const prompt =
    `Replay this saved workflow named "${wf.name}". Perform each allowed step in order on the page using your tools (read_page, click, type, and so on). ` +
    `Adapt to the current page if it differs slightly, and stop if a step can't be completed. ` +
    (skipped ? `${skipped} step(s) were skipped by the safety check and must not be performed. ` : "") +
    `\n\nSteps:\n${lines.join("\n")}`;
  return { ok: true, prompt, plan, summary: dryRunSummary(plan), skipped };
}

// ---------------------------------------------------------------------------
// 7. Provider auto-discovery probe
// ---------------------------------------------------------------------------

function modelIdsFrom(data) {
  const list = Array.isArray(data && data.data) ? data.data : Array.isArray(data && data.models) ? data.models : [];
  const out = [];
  for (const m of list) {
    const id = typeof m === "string" ? m : m && (m.id || m.name || m.model);
    if (typeof id === "string" && id && !out.includes(id)) out.push(id);
    if (out.length >= 100) break;
  }
  return out;
}

export async function probeProvidersMessage(url, { fetchImpl = globalThis.fetch, apiKey = "" } = {}) {
  const found = discoverFromUrl(url);
  if (!found) return { ok: false, found: null, models: [], error: "Enter an http(s) address or a local host:port." };
  const req = modelListRequest(found, "");
  const targets = [req.url, ...(Array.isArray(found.probes) ? found.probes : []).filter((u) => u && u !== req.url)].slice(0, 4);
  let models = [];
  let probeError = "";
  if (typeof fetchImpl === "function") {
    for (const target of targets) {
      const ctrl = typeof AbortController === "function" ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS) : null;
      try {
        const headers = { ...req.headers };
        if (apiKey && found.type === "anthropic") headers["x-api-key"] = apiKey;
        else if (apiKey) headers.authorization = "Bearer " + apiKey;
        const res = await fetchImpl(target, { method: "GET", headers, signal: ctrl ? ctrl.signal : undefined });
        if (!res || !res.ok) {
          probeError = `HTTP ${res ? res.status : "error"}`;
          continue;
        }
        let data = null;
        try {
          data = await res.json();
        } catch {
          probeError = "The reply was not JSON.";
          continue;
        }
        models = modelIdsFrom(data);
        probeError = "";
        break;
      } catch (e) {
        probeError = e && e.name === "AbortError" ? "The server did not answer in time." : friendlyError(e && e.message, "The server could not be reached.");
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
  }
  return { ok: true, found, models, ...(probeError ? { probeError } : {}) };
}

// ---------------------------------------------------------------------------
// 8. Session history search and folding
// ---------------------------------------------------------------------------

export async function searchSessionsMessage(query, { limit } = {}) {
  const index = await loadSessionIndex();
  const bodies = {};
  for (const item of index.items) {
    const body = await loadSessionBody(item.id);
    if (body) bodies[item.id] = body;
  }
  const results = searchHistory(index.items, bodies, query, limit ? { limit } : {});
  return { ok: true, results };
}

export async function foldSessionMessage(id) {
  if (typeof id !== "string" || !id) return { ok: false, error: "not-found", summary: "" };
  const body = await loadSessionBody(id);
  if (!body || !Array.isArray(body.messages) || !body.messages.length) return { ok: false, error: "not-found", summary: "" };
  return { ok: true, summary: foldHistory(body) };
}

// ---------------------------------------------------------------------------
// 9. Cloud account sign-in from the extension
// ---------------------------------------------------------------------------

function cloudBase(input) {
  const raw = String(input || "").trim() || CLOUD_DEFAULT_BASE_URL;
  try {
    const u = new URL(raw.includes("://") ? raw : "http://" + raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return CLOUD_DEFAULT_BASE_URL;
    return (u.origin + u.pathname.replace(/\/+$/, "")).replace(/\/+$/, "");
  } catch {
    return CLOUD_DEFAULT_BASE_URL;
  }
}

async function cloudFetchJson(fetchImpl, url, options = {}, timeoutMs = CLOUD_TIMEOUT_MS) {
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetchImpl(url, { ...options, signal: ctrl ? ctrl.signal : undefined });
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    return { ok: !!res.ok, status: res.status, data };
  } catch (e) {
    const msg = e && e.name === "AbortError" ? "The server did not answer in time." : friendlyError(e && e.message, "Could not reach the server.");
    return { ok: false, status: 0, data: null, networkError: msg };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function cloudErrorText(result, code) {
  if (result.networkError) return `Could not reach the Trust5 Cloud server (${result.networkError}). Check that it is running.`;
  const data = result.data || {};
  const codeStr = String(data.error || "");
  if (result.status === 401) return "Wrong email or password.";
  if (result.status === 403 && codeStr === "email_not_verified") return "Verify your email address before you sign in.";
  if (result.status === 429) return "Too many attempts. Wait a minute and try again.";
  if (codeStr) return friendlyError(data.message || (code === "email_not_verified" ? "Verify your email address first." : codeStr.replace(/_/g, " ")));
  return `The Cloud request failed (HTTP ${result.status}).`;
}

export async function cloudSignIn({ email, password, baseUrl } = {}, { fetchImpl = globalThis.fetch } = {}) {
  const mail = String(email || "").trim().toLowerCase();
  const pass = String(password || "");
  if (!mail || !pass) return { ok: false, account: null, error: "Enter your email and password." };
  if (typeof fetchImpl !== "function") return { ok: false, account: null, error: "Network is not available." };
  const base = cloudBase(baseUrl);
  const login = await cloudFetchJson(fetchImpl, `${base}/v1/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: mail, password: pass }),
  });
  if (!login.ok || !login.data || !login.data.token) {
    return { ok: false, account: null, error: cloudErrorText(login), status: login.status };
  }
  const token = String(login.data.token);
  let account = login.data.account || null;
  const me = await cloudFetchJson(fetchImpl, `${base}/v1/me`, { headers: { authorization: "Bearer " + token } });
  if (me.ok && me.data && me.data.account) account = me.data.account;
  // Token stays in chrome.storage.local only; it is never logged or backed up.
  await writeKey(CLOUD_SESSION_KEY, { baseUrl: base, token, account });
  return { ok: true, account, baseUrl: base };
}

export async function cloudSignOut() {
  const session = objOr(await readKey(CLOUD_SESSION_KEY), null);
  if (session && session.token && typeof globalThis.fetch === "function") {
    // Best effort: end the session on the server too, then always clear locally.
    try {
      const base = cloudBase(session.baseUrl);
      await cloudFetchJson(globalThis.fetch, `${base}/v1/auth/logout`, {
        method: "POST",
        headers: { authorization: "Bearer " + session.token, "content-type": "application/json" },
        body: "{}",
      }, 3000);
    } catch {
      /* local sign-out must work offline */
    }
  }
  await removeKey(CLOUD_SESSION_KEY);
  return { ok: true };
}

export async function cloudStatus({ fetchImpl = globalThis.fetch } = {}) {
  const session = objOr(await readKey(CLOUD_SESSION_KEY), null);
  const base = cloudBase(session && session.baseUrl);
  if (!session || !session.token) return { ok: true, signedIn: false, account: null, baseUrl: base };
  if (typeof fetchImpl !== "function") {
    return { ok: true, signedIn: true, account: session.account || null, baseUrl: base };
  }
  const me = await cloudFetchJson(fetchImpl, `${base}/v1/me`, { headers: { authorization: "Bearer " + session.token } });
  if (me.ok && me.data && me.data.account) {
    await writeKey(CLOUD_SESSION_KEY, { ...session, baseUrl: base, account: me.data.account });
    return { ok: true, signedIn: true, account: me.data.account, baseUrl: base };
  }
  if (me.status === 401 || me.status === 403) {
    await removeKey(CLOUD_SESSION_KEY);
    return { ok: true, signedIn: false, account: null, baseUrl: base, error: "Your Cloud session ended. Sign in again." };
  }
  // Server unreachable: keep the saved session and show its cached account.
  return { ok: false, signedIn: true, account: session.account || null, baseUrl: base, error: cloudErrorText(me) };
}

// Check whether the signed-in Trust5 Cloud account can use Managed AI.
export async function cloudAiStatus({ fetchImpl = globalThis.fetch } = {}) {
  const session = objOr(await readKey(CLOUD_SESSION_KEY), null);
  const base = cloudBase(session && session.baseUrl);
  if (!session || !session.token) {
    return { ok: true, signedIn: false, ready: false, baseUrl: base, reason: "Sign in to Trust5 Cloud first." };
  }
  if (typeof fetchImpl !== "function") {
    return { ok: false, signedIn: true, ready: false, baseUrl: base, error: "Network is not available." };
  }
  const res = await cloudFetchJson(fetchImpl, `${base}/v1/ai/status`, {
    headers: { authorization: "Bearer " + session.token },
  });
  if (res.status === 401 || res.status === 403) {
    return { ok: true, signedIn: false, signedOut: true, ready: false, baseUrl: base, reason: "Your Cloud session ended. Sign in again." };
  }
  if (!res.ok || !res.data) {
    const data = res.data || {};
    const errObj = data && data.error && typeof data.error === "object" ? data.error : null;
    const error = res.networkError
      ? `Could not reach the Trust5 Cloud server (${res.networkError}). Check that it is running.`
      : friendlyError(errObj && errObj.message ? errObj.message : (data.message || `The Cloud request failed (HTTP ${res.status}).`), "Could not check Trust5 Managed AI.");
    return { ok: false, signedIn: true, ready: false, baseUrl: base, error };
  }
  return { ...res.data, ok: res.data.ok !== false, signedIn: true, baseUrl: base, ready: !!res.data.ready };
}

// Add (or refresh) the Trust5 Managed AI provider from the signed-in Cloud
// session, make it the active provider, and save the chosen AI mode.
export async function cloudAiProvision({ mode = "managed" } = {}, { fetchImpl = globalThis.fetch } = {}) {
  const wanted = mode === "hybrid" ? "hybrid" : "managed";
  const session = objOr(await readKey(CLOUD_SESSION_KEY), null);
  if (!session || !session.token) return { ok: false, error: "Sign in to Trust5 Cloud first." };
  const status = await cloudAiStatus({ fetchImpl });
  if (!status.signedIn) return { ok: false, error: status.reason || "Sign in to Trust5 Cloud first.", signedIn: false };
  if (status.ok === false) return { ok: false, error: status.error || "Could not check Trust5 Managed AI." };
  if (!status.ready) return { ok: false, error: status.error || "Managed AI is not switched on for this server yet." };
  const config = await loadConfig();
  const provider = managedProviderFromSession(session, normalizeAiMode({ ...(config.aiMode || {}), mode: wanted }));
  if (!provider) return { ok: false, error: "Sign in to Trust5 Cloud first." };
  const list = Array.isArray(config.providers) ? config.providers.slice() : [];
  const idx = list.findIndex((p) => p && p.id === provider.id);
  if (idx >= 0) list[idx] = { ...list[idx], ...provider };
  else list.push(provider);
  config.providers = list;
  config.activeProviderId = provider.id;
  config.activeModel = provider.model;
  config.aiMode = normalizeAiMode({ ...(config.aiMode || {}), mode: wanted });
  await saveConfig(config);
  return { ok: true, provider, mode: config.aiMode, account: session.account || null };
}

export { childrenForParent, normalizeChildTask };
