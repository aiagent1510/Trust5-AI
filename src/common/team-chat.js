// Trust5 Team workspace: a Slack-like shared chat where the Orchestrator
// builds a team of AI agents for each task. It looks at the models the user
// has set up, decides how many agents the task needs (1 to 100), hires each
// agent with the best model for its skill, hands out the jobs, asks a Judge
// to check the work, then hires or removes agents as the task changes.
// The base Thinker, Coder and Maker roles stay as the fallback team.
//
// Pure module (no chrome.* calls) so the rules are unit-tested in Node.

import { orderProvidersForCapability } from "./capability-router.js";
import { normalizeAgentProfiles } from "./agent-profiles.js";

export const TEAM_CHAT_KEY = "trust5.teamChat.v1";
export const TEAM_MAX_ROUNDS = 3;
export const TEAM_MAX_MESSAGE_CHARS = 4000;
export const TEAM_MAX_TASK_CHARS = 8000;
export const TEAM_MAX_JOBS = 3; // fallback team: one job per base worker
export const TEAM_MAX_AGENTS = 100;
export const TEAM_MAX_PARALLEL = 4;
export const TEAM_MAX_CATALOG_MODELS = 120;

export const TEAM_ROLES = [
  {
    id: "orchestrator",
    name: "Orchestrator",
    tag: "Lead",
    capability: "deep-reasoning",
    job: "Builds the team, hires and removes agents, hands out jobs and writes the final answer.",
  },
  {
    id: "thinker",
    name: "Thinker",
    tag: "Thinking",
    capability: "deep-reasoning",
    job: "Plans, reasons and checks facts. Uses the best thinking model.",
  },
  {
    id: "coder",
    name: "Coder",
    tag: "Coding",
    capability: "coding",
    job: "Writes and checks code. Uses the best coding model.",
  },
  {
    id: "maker",
    name: "Maker",
    tag: "Creative",
    capability: "creative",
    job: "Writes copy, names, designs and image prompts.",
  },
  {
    id: "judge",
    name: "Judge",
    tag: "QC",
    capability: "deep-reasoning",
    job: "Checks the work against the task and sends it back if it is wrong.",
  },
];

export const WORKER_ROLE_IDS = ["thinker", "coder", "maker"];
export const TEAM_SKILLS = ["thinking", "research", "coding", "creative", "design", "writing", "review", "data", "general"];
export const TEAM_AGENT_STATUSES = ["active", "working", "removed"];
export const TEAM_MESSAGE_KINDS = ["user", "plan", "work", "review", "summary", "system", "hire", "fire"];
export const TEAM_STATUSES = ["idle", "running", "done", "stopped", "error"];

const SKILL_LABELS = {
  thinking: "Thinking",
  research: "Research",
  coding: "Coding",
  creative: "Creative",
  design: "Design",
  writing: "Writing",
  review: "Review",
  data: "Data",
  general: "General",
};

const SKILL_ALIASES = {
  planner: "thinking",
  planning: "thinking",
  reasoning: "thinking",
  reason: "thinking",
  think: "thinking",
  researcher: "research",
  code: "coding",
  coder: "coding",
  developer: "coding",
  engineering: "coding",
  engineer: "coding",
  programmer: "coding",
  copy: "writing",
  copywriter: "writing",
  content: "writing",
  writer: "writing",
  designer: "design",
  ui: "design",
  ux: "design",
  artist: "creative",
  creative: "creative",
  qa: "review",
  reviewer: "review",
  checker: "review",
  tester: "review",
  test: "review",
  analyst: "data",
  analysis: "data",
  analytics: "data",
};

export function teamRole(id) {
  return TEAM_ROLES.find((r) => r.id === id) || null;
}

export function clipText(text, max) {
  const s = String(text == null ? "" : text).replace(/\r\n/g, "\n").trim();
  if (!max || s.length <= max) return s;
  return s.slice(0, Math.max(0, max - 1)).trimEnd() + "…";
}

export function slugify(value) {
  return String(value == null ? "" : value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

export function normalizeSkill(value) {
  const s = slugify(value);
  if (!s) return "general";
  if (TEAM_SKILLS.includes(s)) return s;
  if (SKILL_ALIASES[s]) return SKILL_ALIASES[s];
  if (s.includes("code") || s.includes("dev") || s.includes("engineer")) return "coding";
  if (s.includes("research")) return "research";
  if (s.includes("writ") || s.includes("copy") || s.includes("content")) return "writing";
  if (s.includes("design") || s.includes("art")) return "design";
  if (s.includes("review") || s.includes("qa") || s.includes("test") || s.includes("check")) return "review";
  if (s.includes("data") || s.includes("analy")) return "data";
  if (s.includes("think") || s.includes("plan") || s.includes("reason")) return "thinking";
  if (s.includes("creat")) return "creative";
  return "general";
}

export function skillLabel(skill) {
  return SKILL_LABELS[normalizeSkill(skill)] || "General";
}

export function normalizeAgentStatus(status) {
  const s = String(status || "").trim().toLowerCase();
  if (s === "working") return "working";
  if (s === "removed" || s === "fired" || s === "left") return "removed";
  return "active";
}

// A tidy agent record with safe lengths. The Orchestrator's plan gives a
// name, title, skill, model and job; anything missing gets a safe default.
export function makeTeamAgent(raw, { at = 0, id = "" } = {}) {
  const r = raw && typeof raw === "object" ? raw : {};
  const title = clipText(String(r.title || r.role || "Agent").replace(/\s+/g, " "), 48) || "Agent";
  const skill = normalizeSkill(r.skill || r.capability || title);
  return {
    id: String(id || r.id || slugify(r.name || title) || `agent-${Math.random().toString(36).slice(2, 6)}`).slice(0, 40),
    name: clipText(String(r.name || title).replace(/\s+/g, " "), 40) || "Agent",
    title,
    skill,
    tag: clipText(skillLabel(skill), 20),
    job: clipText(r.job || r.task || "", 1200),
    providerId: String(r.providerId || "").slice(0, 80),
    providerName: String(r.providerName || "").slice(0, 80),
    model: String(r.model || "").slice(0, 160),
    status: normalizeAgentStatus(r.status),
    hiredAt: Math.max(0, Math.floor(Number(r.hiredAt) || Number(at) || 0)),
    removedAt: Math.max(0, Math.floor(Number(r.removedAt) || 0)),
  };
}

// Jobs for a skill when no fixed profile is set: map the skill onto the base
// roles whose capability fits best.
const SKILL_ROLE = {
  thinking: "thinker",
  research: "thinker",
  review: "thinker",
  data: "thinker",
  coding: "coder",
  creative: "maker",
  writing: "maker",
  design: "maker",
  general: "maker",
};

// True for the Trust5 local router card (Free-LLM Router on this PC). It is
// free and holds all the keys found on this PC.
export function isLocalRouterProvider(provider) {
  if (!provider || typeof provider !== "object" || provider.enabled === false) return false;
  if (provider.id === "builtin-free-router" || provider.catalogId === "free-llm-router") return true;
  const base = String(provider.baseUrl || "").trim().toLowerCase().replace(/\/+$/, "");
  return /^https?:\/\/(127\.0\.0\.1|localhost):4000(\/v1)?$/.test(base);
}

// The provider and model the user picked in Settings, when it is usable.
export function teamActiveRoute(config) {
  const providers = Array.isArray(config?.providers) ? config.providers.filter(Boolean) : [];
  const active = providers.find((p) => p && p.id === config?.activeProviderId && p.enabled !== false) || null;
  const model = String(config?.activeModel || active?.model || "").trim();
  if (!active || !model) return null;
  return {
    providerId: active.id,
    providerName: active.name || active.id,
    model,
    reason: "active",
    provider: active,
  };
}

// Pick the route for a role from the providers the user already set up.
// A Coding or Research profile wins when it is set. Next is the active
// provider and model from Settings, so the team runs on the same model as the
// chat. Without an active model it uses the local free router when it is set
// up. With no router it uses the first configured provider.
export function pickTeamRoute(roleId, config) {
  const role = teamRole(roleId);
  if (!role) return null;
  const providers = Array.isArray(config?.providers) ? config.providers.filter(Boolean) : [];
  const routes = orderProvidersForCapability(role.capability, providers, {
    activeId: config?.activeProviderId || null,
    profiles: normalizeAgentProfiles(config?.agentProfiles || {}),
    activeModel: config?.activeModel || "",
  });
  const first = routes[0];
  if (first && String(first.reason || "").startsWith("profile:")) {
    return {
      providerId: first.provider.id,
      providerName: first.provider.name || first.provider.id,
      model: first.model,
      reason: first.reason || "",
    };
  }
  // The active provider and model from Settings come next: it is the model
  // the user picked for chat, so the team runs as fast as the chat does.
  const active = teamActiveRoute(config);
  if (active) {
    return { providerId: active.providerId, providerName: active.providerName, model: active.model, reason: "active" };
  }
  const router = providers.find((p) => isLocalRouterProvider(p) && String(p.baseUrl || "").trim() && String(p.model || "").trim());
  if (router) {
    const model = String(router.model).trim();
    if (model) {
      return { providerId: router.id, providerName: router.name || router.id, model, reason: "local-router" };
    }
  }
  if (first) {
    return {
      providerId: first.provider.id,
      providerName: first.provider.name || first.provider.id,
      model: first.model,
      reason: first.reason || "",
    };
  }
  return null;
}

// Fallback route for a dynamic agent whose chosen model is no longer set up.
export function pickRouteForSkill(skill, config) {
  const roleId = SKILL_ROLE[normalizeSkill(skill)] || "maker";
  return pickTeamRoute(roleId, config);
}

// The role list with the model each role will use, for the Team page.
export function teamRosterFor(config) {
  return TEAM_ROLES.map((r) => ({
    id: r.id,
    name: r.name,
    tag: r.tag,
    job: r.job,
    route: pickTeamRoute(r.id, config),
  }));
}

// The models the Orchestrator can see and choose from. Never includes keys:
// only provider ids, names and model ids.
export function teamModelCatalog(config) {
  const providers = Array.isArray(config?.providers) ? config.providers.filter(Boolean) : [];
  const out = [];
  for (const p of providers) {
    if (p.enabled === false || !p.id) continue;
    if (!String(p.baseUrl || "").trim() && p.type !== "builtin") continue;
    const models = [];
    const add = (m) => {
      const v = typeof m === "string" ? m.trim() : "";
      if (v && !models.includes(v)) models.push(v);
    };
    if (config?.activeProviderId === p.id && config?.activeModel) add(config.activeModel);
    add(p.model);
    for (const m of Array.isArray(p.models) ? p.models : []) add(m);
    if (!models.length) continue;
    out.push({
      providerId: String(p.id),
      providerName: String(p.name || p.id),
      active: config?.activeProviderId === p.id,
      models: models.slice(0, TEAM_MAX_CATALOG_MODELS),
    });
  }
  // The active provider comes first, so the Orchestrator sees the model the
  // user picked before the rest.
  out.sort((a, b) => Number(b.active) - Number(a.active));
  return out;
}

// Plain text model list for the Orchestrator's prompt, plus the user's
// profile hints so it knows which models the user prefers for each kind of
// work. Returns { catalog, text }.
//
// The local free router is left out while another provider is active: the
// user picked a faster model, so the Orchestrator must not send an agent to
// the router's slow unknown model. When the router is listed (it is active, or
// there is no active model), only its auto modes are shown so the plan prompt
// stays short and does not pick a slow backend model.
export function formatTeamModels(config) {
  const catalog = teamModelCatalog(config);
  const providers = Array.isArray(config?.providers) ? config.providers.filter(Boolean) : [];
  const active = teamActiveRoute(config);
  const hideRouter = !!(active && !isLocalRouterProvider(active.provider));
  const lines = [];
  let count = 0;
  for (const p of catalog) {
    const raw = providers.find((x) => x && x.id === p.providerId) || null;
    const router = isLocalRouterProvider(raw);
    if (hideRouter && router) continue;
    let list = p.models;
    if (router) {
      const auto = list.filter((m) => /^auto(?::|$)/i.test(m) || (p.active && m === active?.model));
      if (auto.length) list = auto;
    }
    const models = [];
    for (const m of list) {
      if (count >= TEAM_MAX_CATALOG_MODELS) break;
      models.push(m);
      count++;
    }
    if (!models.length) continue;
    lines.push(`- providerId "${p.providerId}" (${p.providerName}${p.active ? ", active" : ""}): ${models.join(", ")}`);
    if (count >= TEAM_MAX_CATALOG_MODELS) break;
  }
  let text = lines.join("\n") || "(no models are set up)";
  const profiles = normalizeAgentProfiles(config?.agentProfiles || {});
  const hints = [];
  for (const [key, p] of Object.entries(profiles)) {
    if (p.providerId && p.model) hints.push(`- ${key} profile: providerId "${p.providerId}", model "${p.model}"`);
  }
  if (hints.length) text += `\nProfiles the user prefers:\n${hints.join("\n")}`;
  return { catalog, text };
}

export function newTeamMessage({
  from = "system",
  kind = "system",
  text = "",
  round = 0,
  model = "",
  name = "",
  at = Date.now(),
  id = "",
} = {}) {
  const role = teamRole(from);
  const stamp = Number(at) || Date.now();
  return {
    id: id || `m-${stamp}-${Math.random().toString(36).slice(2, 8)}`,
    from,
    name: name || (role ? role.name : from === "user" ? "You" : "System"),
    kind: TEAM_MESSAGE_KINDS.includes(kind) ? kind : "system",
    text: clipText(text, TEAM_MAX_MESSAGE_CHARS),
    round: Math.max(0, Math.floor(Number(round) || 0)),
    model: String(model || "").slice(0, 160),
    at: stamp,
  };
}

export function createTeamState(task, { now = Date.now(), id = "" } = {}) {
  const stamp = Number(now) || Date.now();
  return {
    id: id || `team-${stamp}`,
    task: clipText(task, TEAM_MAX_TASK_CHARS),
    status: "running",
    round: 0,
    maxRounds: TEAM_MAX_ROUNDS,
    messages: [],
    agents: [],
    startedAt: stamp,
    finishedAt: 0,
    error: "",
  };
}

export function normalizeTeamState(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const task = clipText(raw.task, TEAM_MAX_TASK_CHARS);
  const rawAgents = Array.isArray(raw.agents) ? raw.agents.filter((a) => a && typeof a === "object") : [];
  const agents = rawAgents.slice(-200).map((a, i) => {
    const agent = makeTeamAgent(a, { at: Number(a.hiredAt) || 0, id: String(a.id || `agent-${i}`).slice(0, 40) });
    agent.status = normalizeAgentStatus(a.status);
    if (agent.status === "working") agent.status = "active";
    agent.removedAt = Math.max(0, Math.floor(Number(a.removedAt) || 0));
    return agent;
  });
  const agentById = new Map(agents.map((a) => [a.id, a]));
  const messages = (Array.isArray(raw.messages) ? raw.messages : [])
    .slice(-300)
    .filter((m) => m && typeof m === "object")
    .map((m, i) => {
      const from = String(m.from || "system");
      const role = teamRole(from);
      const known = agentById.get(from);
      const kind = TEAM_MESSAGE_KINDS.includes(m.kind) ? m.kind : "system";
      return {
        id: String(m.id || `m-${i}`),
        from,
        name: String(m.name || (known ? known.name : role ? role.name : from === "user" ? "You" : "System")).slice(0, 60),
        kind,
        text: clipText(m.text, TEAM_MAX_MESSAGE_CHARS),
        round: Math.max(0, Math.floor(Number(m.round) || 0)),
        model: String(m.model || "").slice(0, 160),
        at: Number(m.at) || 0,
      };
    });
  if (!task && !messages.length) return null;
  const status = TEAM_STATUSES.includes(raw.status) ? raw.status : "idle";
  return {
    id: String(raw.id || ""),
    task,
    status,
    round: Math.max(0, Math.floor(Number(raw.round) || 0)),
    maxRounds: Math.max(1, Math.min(6, Math.floor(Number(raw.maxRounds) || TEAM_MAX_ROUNDS))),
    messages,
    agents,
    startedAt: Number(raw.startedAt) || 0,
    finishedAt: Number(raw.finishedAt) || 0,
    error: String(raw.error || "").slice(0, 1000),
  };
}

// Recent team chat as plain lines, so each agent sees what the others said.
export function buildTranscript(messages, { limit = 14, maxChars = 6000 } = {}) {
  const list = (Array.isArray(messages) ? messages : [])
    .filter((m) => m && m.text && m.kind !== "system" && m.kind !== "hire" && m.kind !== "fire")
    .slice(-limit);
  const lines = list.map((m) => `${m.name || m.from}${m.kind === "review" ? " (QC)" : ""}: ${clipText(m.text, 900)}`);
  let out = lines.join("\n\n");
  while (out.length > maxChars && lines.length > 2) {
    lines.shift();
    out = lines.join("\n\n");
  }
  return out.slice(-maxChars);
}

// Find and read the first JSON object in a model reply (also inside fences).
export function extractJsonObject(text) {
  const s = String(text == null ? "" : text);
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = [];
  if (fenced) candidates.push(fenced[1]);
  candidates.push(s);
  for (const c of candidates) {
    for (let i = c.indexOf("{"); i >= 0; i = c.indexOf("{", i + 1)) {
      for (let j = c.lastIndexOf("}"); j > i; j = c.lastIndexOf("}", j - 1)) {
        try {
          const obj = JSON.parse(c.slice(i, j + 1));
          if (obj && typeof obj === "object" && !Array.isArray(obj)) return obj;
        } catch {
          /* try a smaller slice */
        }
      }
    }
  }
  return null;
}

// Read the Orchestrator's plan. Three shapes are accepted:
//   - a team plan: { plan, hire: [{ id, name, title, skill, providerId, model, job }] }
//     plus optional fire: [ids] and jobs: [{ agent, job }] for later rounds;
//   - a direct reply: { plan, answer } for a greeting or a short answer;
//   - the base plan: { plan, jobs: [{ agent: "thinker"|"coder"|"maker", job }] }.
// Anything unclear falls back to giving every base worker the same task, so
// the team still starts.
export function parsePlan(text) {
  const obj = extractJsonObject(text);
  if (obj) {
    const rawHires = Array.isArray(obj.hire)
      ? obj.hire
      : Array.isArray(obj.team)
        ? obj.team
        : Array.isArray(obj.agents)
          ? obj.agents
          : null;
    if (rawHires) {
      const used = new Set(["orchestrator", "judge", "system", "user"]);
      const hire = [];
      for (const raw of rawHires) {
        if (!raw || typeof raw !== "object") continue;
        if (hire.length >= TEAM_MAX_AGENTS) break;
        const baseId = slugify(raw.id || raw.name || raw.title) || `agent-${hire.length + 1}`;
        let id = baseId;
        let n = 2;
        while (used.has(id)) id = `${baseId.slice(0, 30)}-${n++}`;
        used.add(id);
        const name = clipText(String(raw.name || raw.title || raw.role || `Agent ${hire.length + 1}`).replace(/\s+/g, " "), 40);
        const title = clipText(String(raw.title || raw.role || raw.jobTitle || `${skillLabel(raw.skill)} agent`).replace(/\s+/g, " "), 48);
        const skill = normalizeSkill(raw.skill || raw.capability || raw.role || title);
        const job = clipText(raw.job || raw.task || raw.prompt || "", 1200);
        hire.push({
          id,
          name,
          title,
          skill,
          tag: skillLabel(skill),
          providerId: String(raw.providerId || raw.provider || "").trim().slice(0, 80),
          model: String(raw.model || "").trim().slice(0, 160),
          job,
        });
      }
      const fire = [];
      const rawFire = Array.isArray(obj.fire) ? obj.fire : obj.fire != null ? [obj.fire] : [];
      for (const x of rawFire) {
        const id = slugify(typeof x === "string" ? x : x?.id || x?.agent || "");
        if (id && !fire.includes(id)) fire.push(id);
      }
      const jobs = [];
      const seen = new Set();
      if (Array.isArray(obj.jobs)) {
        for (const raw of obj.jobs) {
          const ref = slugify(String(raw?.agent || raw?.id || raw?.to || raw?.role || ""));
          const match =
            hire.find((a) => a.id === ref || slugify(a.name) === ref || a.skill === ref || slugify(a.title) === ref) || null;
          const agentId = match ? match.id : ref;
          const job = clipText(raw?.job || raw?.task || raw?.prompt || "", 1200);
          if (!agentId || !job || seen.has(agentId)) continue;
          seen.add(agentId);
          jobs.push({ agent: agentId, job });
          if (jobs.length >= TEAM_MAX_AGENTS) break;
        }
      }
      for (const a of hire) {
        if (a.job && !seen.has(a.id)) {
          seen.add(a.id);
          jobs.push({ agent: a.id, job: a.job });
        }
      }
      if (hire.length || jobs.length || fire.length) {
        return {
          ok: true,
          dynamic: true,
          plan: clipText(obj.plan || obj.summary || obj.note || "", 1200) || "The Orchestrator built the team.",
          hire,
          fire,
          jobs,
        };
      }
    }
    if (Array.isArray(obj.jobs)) {
      const jobs = [];
      for (const raw of obj.jobs) {
        const agent = String(raw?.agent || raw?.role || raw?.to || "").trim().toLowerCase();
        const job = clipText(raw?.job || raw?.task || raw?.prompt || "", 1200);
        if (!WORKER_ROLE_IDS.includes(agent) || !job || jobs.some((j) => j.agent === agent)) continue;
        jobs.push({ agent, job });
        if (jobs.length >= TEAM_MAX_JOBS) break;
      }
      if (jobs.length) {
        return {
          ok: true,
          plan: clipText(obj.plan || obj.summary || "", 1200) || "The Orchestrator split the task.",
          jobs,
        };
      }
    }
    // A greeting or a short reply the Orchestrator can write on its own: no
    // team, no Judge and no final rewrite.
    const answer = clipText(obj.answer || obj.reply || "", TEAM_MAX_MESSAGE_CHARS);
    if (answer) {
      return {
        ok: true,
        direct: true,
        dynamic: false,
        plan: clipText(obj.plan || obj.summary || "", 1200) || "Answered directly.",
        answer,
        hire: [],
        fire: [],
        jobs: [],
      };
    }
  }
  const fallbackPlan = clipText(text, 600);
  return {
    ok: false,
    plan: fallbackPlan || "Split the task and work on it together.",
    jobs: WORKER_ROLE_IDS.map((agent) => ({
      agent,
      job: "Do the part of this task that fits your role. Build on what the other agents say.",
    })),
  };
}

// Read the Judge's verdict. A reply without a clear verdict is a "revise",
// so the team checks the work again. `agentIds` lets the Judge name hired
// agents by id as well as the base worker roles.
export function parseVerdict(text, { agentIds = [] } = {}) {
  const obj = extractJsonObject(text);
  const raw = obj && typeof obj === "object" ? obj : {};
  const v = String(raw.verdict || raw.result || "").trim().toLowerCase();
  const pass = v === "pass" || v === "passed" || raw.pass === true;
  const clear = pass || v === "revise" || v === "revised" || v === "fail" || v === "failed" || raw.pass === false;
  const verdict = pass ? "pass" : "revise";
  let summary = clipText(raw.summary || raw.feedback || raw.reason || "", 1200);
  const issues = (Array.isArray(raw.issues) ? raw.issues : raw.issues != null ? [raw.issues] : [])
    .map((x) => clipText(typeof x === "string" ? x : x?.issue || x?.text || x, 500))
    .filter(Boolean)
    .slice(0, 8);
  const sendBackRaw = Array.isArray(raw.sendBackTo)
    ? raw.sendBackTo
    : raw.sendBackTo != null
      ? [raw.sendBackTo]
      : [];
  const allowed = new Set([...WORKER_ROLE_IDS, ...(Array.isArray(agentIds) ? agentIds : []).map((x) => String(x || "").trim().toLowerCase())]);
  const sendBackTo = [];
  for (const x of sendBackRaw) {
    const agent = String(x || "").trim().toLowerCase();
    if (allowed.has(agent) && !sendBackTo.includes(agent)) sendBackTo.push(agent);
  }
  if (!clear) {
    const fallback = clipText(text, 1200);
    return {
      ok: false,
      verdict: "revise",
      score: 0,
      summary: fallback || "The Judge did not give a clear verdict.",
      issues: issues.length ? issues : ["The Judge did not give a clear verdict."],
      sendBackTo: [],
    };
  }
  const n = Number(raw.score);
  const score = Math.max(0, Math.min(10, Number.isFinite(n) ? n : pass ? 8 : 4));
  if (!summary) summary = verdict === "pass" ? "The work meets the task." : "The work needs changes.";
  if (verdict === "revise" && !issues.length) issues.push(summary);
  return { ok: true, verdict, score, summary, issues, sendBackTo: verdict === "pass" ? [] : sendBackTo };
}

export function formatPlanMessage(plan, jobs) {
  const lines = [clipText(plan, 1200) || "Here is the plan."];
  for (const j of jobs || []) {
    const role = teamRole(j.agent);
    lines.push(`@${role ? role.name : j.agent}: ${clipText(j.job, 1200)}`);
  }
  return lines.join("\n\n");
}

export function formatReviewMessage(v) {
  const head = v.verdict === "pass" ? `PASS (${v.score}/10)` : `NEEDS CHANGES (${v.score}/10)`;
  const lines = [head, v.summary];
  if (v.verdict !== "pass" && v.issues?.length) {
    lines.push(v.issues.map((x, i) => `${i + 1}. ${x}`).join("\n"));
  }
  if (v.sendBackTo?.length) {
    lines.push(`Back to: ${v.sendBackTo.map((id) => `@${teamRole(id)?.name || id}`).join(", ")}`);
  }
  return lines.filter(Boolean).join("\n");
}

// One short line in the chat when the Orchestrator hires or removes an agent.
export function formatAgentEvent(kind, agent) {
  if (!agent) return "";
  if (kind === "fire") return `Removed ${agent.name} (${agent.title}) from the team.`;
  const model = agent.providerName && agent.model ? ` · ${agent.providerName} / ${agent.model}` : agent.model ? ` · ${agent.model}` : "";
  const job = agent.job ? `. Job: ${clipText(agent.job, 300)}` : "";
  return `Hired ${agent.name} — ${agent.title}${model}${job}`;
}
