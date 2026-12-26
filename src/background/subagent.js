// Sub-agent delegation: the lead agent can hand sub-tasks to fresh sub-agents
// with their own context windows, the way a deep-search system splits a
// question into parallel lookups and condenses the findings.
//
// Sub-agents are deliberately narrower than the lead: each one runs under a
// specialist role (see common/specialists.js) with a fixed tool scope, so a
// parallel sub-agent can't act beyond the tools its role allows. By default
// the only tool a sub-agent has is web_search; read_page / get_page_text and
// memory_search are offered only when the role lists them AND the caller
// supplies a runTool gate (which checks page permissions first). Every tool
// call is checked with validateSubAgent before it runs. Each returns a short
// condensed note to the lead agent's context, not to the user.

import { callModel } from "./providers.js";
import { runWebSearch } from "./websearch.js";
import { clampMaxResults, clampQuery, formatResultsForModel } from "../common/websearch.js";
import { filterToolsForRole, validateSubAgent, normalizeSpecialists } from "../common/specialists.js";

export const SUB_MAX_STEPS = 6;
export const SUB_MAX_CHARS = 2000;
export const SUB_MAX_STEPS_CAP = 20;

const SUB_SYSTEM_PROMPT = `You are a research sub-agent inside the Trust5 browser extension. A lead agent gave you ONE research task. Do it with the web_search tool and nothing else.

Rules:
- Call web_search with the queries that answer your task. Refine and search again if the results don't.
- You cannot click, open pages or read the user's tabs — only search. Work with the snippets and URLs the search returns.
- When you have enough, stop calling tools and write your findings as plain text for the LEAD agent (not the user).
- Your reply is the only thing the lead agent sees: keep it under 200 words, concrete, with the key numbers or facts and the source URLs. Say clearly if you could not find the answer.`;

const WEB_SEARCH_TOOL = {
  name: "web_search",
  description: "Search the web. Returns numbered results with titles, URLs and snippets.",
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "The search query." },
      max_results: { type: "number", description: "Optional: 1-8 results." },
    },
    additionalProperties: false,
  },
};

const READ_PAGE_TOOL = {
  name: "read_page",
  description: "Read the current page's interactive elements and text. Read-only.",
  parameters: { type: "object", properties: {}, additionalProperties: false },
};

const GET_PAGE_TEXT_TOOL = {
  name: "get_page_text",
  description: "Read the text of the current page. Read-only.",
  parameters: { type: "object", properties: {}, additionalProperties: false },
};

const MEMORY_SEARCH_TOOL = {
  name: "memory_search",
  description: "Search long-term memory for facts about the user.",
  parameters: {
    type: "object",
    properties: { query: { type: "string", description: "What to look up." } },
    required: ["query"],
    additionalProperties: false,
  },
};

const WEB_DATA_TOOL = {
  name: "web_data",
  description:
    "Read public data from a supported website as JSON (api-anything). Give the page address and optional fields, or a bundled site and operation with arguments.",
  parameters: {
    type: "object",
    properties: {
      url: { type: "string", description: "Page address on a supported site." },
      fields: { type: "string", description: "Comma-separated fields to keep." },
      site: { type: "string", description: "Bundled site name, used with op instead of url." },
      op: { type: "string", description: "Operation name on that site." },
      args: { type: "object", description: "Optional operation arguments.", additionalProperties: true },
    },
    additionalProperties: false,
  },
};

// Tools a sub-agent loop can actually offer. Anything else a role lists is
// simply not offered inside a sub-agent (the lead agent still has it).
const SUB_TOOL_DEFS = [WEB_SEARCH_TOOL, READ_PAGE_TOOL, GET_PAGE_TEXT_TOOL, MEMORY_SEARCH_TOOL, WEB_DATA_TOOL];
const PAGE_TOOLS = new Set(["read_page", "get_page_text"]);

function webSearchAvailable(ws) {
  return !!(ws && ws.enabled && ws.apiKey && ws.provider);
}

function safeArgs(raw) {
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw);
    } catch {
      return { query: String(raw) };
    }
  }
  return raw && typeof raw === "object" ? raw : {};
}

// What tools this role may use inside a sub-agent run.
function toolsForRun(role, webSearch, runTool) {
  const allowed = [];
  for (const def of SUB_TOOL_DEFS) {
    if (def.name === "web_search" && !webSearchAvailable(webSearch)) continue;
    if ((PAGE_TOOLS.has(def.name) || def.name === "web_data") && typeof runTool !== "function") continue;
    allowed.push(def);
  }
  if (!role) return allowed.filter((d) => d.name === "web_search");
  return filterToolsForRole(role, allowed);
}

// One sub-agent run. `provider` is the active provider; `model` its model id.
// webSearch is the config.webSearch block (provider/apiKey/maxResults) or null.
// Optional: role (normalized specialist), runTool(role, name, args) gate,
// onCheckpoint(note). Without a role the behaviour is the original
// web-search-only research sub-agent.
export async function runSubAgent(provider, { model, task, context, webSearch, maxTokens = 1024, role = null, runTool = null, onCheckpoint = null }) {
  const messages = [
    {
      role: "user",
      content:
        (context ? `Context from the lead agent:\n${String(context).slice(0, 1500)}\n\n` : "") +
        `Your task: ${String(task).slice(0, 1000)}`,
    },
  ];
  const tools = toolsForRun(role, webSearch, runTool);
  const roleName = role ? role.name || role.id : "Researcher";
  const system = role
    ? `${role.systemPrompt || `You are the ${roleName} specialist.`}\n\nYou are a ${roleName} sub-agent inside the Trust5 browser extension. A lead agent gave you ONE task. Use only the tools offered. Your role allows these tools: ${role.allowedTools.join(", ")}. Do not ask the user anything. When you have enough, stop calling tools and write your findings as plain text for the LEAD agent (not the user): concrete, under 200 words, with sources where you have them. Say clearly if you could not do the task.`
    : SUB_SYSTEM_PROMPT;
  const maxSteps = role ? Math.max(1, Math.min(SUB_MAX_STEPS_CAP, Number(role.maxSteps) || SUB_MAX_STEPS)) : SUB_MAX_STEPS;

  for (let step = 0; step < maxSteps; step++) {
    let result;
    try {
      result = await callModel(provider, {
        model,
        system,
        messages,
        tools,
        maxTokens,
        temperature: 0.2,
      });
    } catch (e) {
      return { ok: false, task, roleName, error: String(e.message || e) };
    }
    const calls = result.toolCalls || [];
    if (!calls.length) {
      const text = String(result.content || "").trim();
      return {
        ok: !!text,
        task,
        roleName,
        report: text.slice(0, SUB_MAX_CHARS) || "(sub-agent returned nothing)",
      };
    }
    messages.push({ role: "assistant", content: result.content || "", toolCalls: calls });
    // Run its calls in parallel (rounds are sequential, calls aren't).
    const results = await Promise.all(
      calls.map(async (c) => {
        // Every call must pass the role scope check, whatever the tool list.
        const verdict = role ? validateSubAgent(role, c.name) : c.name === "web_search" ? { ok: true } : { ok: false, error: "This sub-agent can only use web_search." };
        if (!verdict.ok) return { role: "tool", content: verdict.error || "This tool is not allowed for this sub-agent." };
        if (!tools.some((t) => t.name === c.name)) {
          return { role: "tool", content: `The ${roleName} sub-agent was not offered the tool ${c.name}. Use only the tools offered, or answer in text.` };
        }
        // callModel returns tool calls as { id, name, args }.
        const args = safeArgs(c.args);
        try {
          if (c.name === "web_search") {
            const raw = await runWebSearch(webSearch, clampQuery(args.query), clampMaxResults(args.max_results));
            return { role: "tool", content: formatResultsForModel(raw) };
          }
          if (typeof runTool !== "function") {
            return { role: "tool", content: `${c.name} is not available to sub-agents in this task.` };
          }
          const out = await runTool(role, c.name, args);
          const text = out && out.ok !== false ? String(out.text || out.note || JSON.stringify(out)).slice(0, 6000) : `Tool failed: ${(out && out.error) || "unknown error"}`;
          return { role: "tool", content: text };
        } catch (e) {
          return { role: "tool", content: `Tool failed: ${e.message || e}` };
        }
      }),
    );
    for (const r of results) messages.push(r);
    if (typeof onCheckpoint === "function") {
      try {
        onCheckpoint(`Step ${step + 1}: ran ${calls.map((c) => c.name).join(", ")}`);
      } catch {
        /* a checkpoint must never break the run */
      }
    }
  }
  return { ok: false, task, roleName, error: `Sub-agent hit its ${maxSteps}-step limit without a final answer.` };
}

// Several sub-tasks at once, capped (a leader spawning 20 sub-agents is a
// runaway, not a plan). Each task is a string or { task, role } where role is
// a normalized specialist entry. Returns `results` (text blocks, for the
// model) and `items` (per-task ok/report/error, for child-task bookkeeping).
export async function runSubAgents(provider, opts) {
  const raw = Array.isArray(opts.tasks) && opts.tasks.length ? opts.tasks : opts.task != null ? [opts.task] : [];
  const tasks = raw
    .map((t) => {
      if (t && typeof t === "object" && !Array.isArray(t)) {
        return { task: String(t.task || "").trim(), role: t.role || null };
      }
      return { task: String(t || "").trim(), role: null };
    })
    .filter((t) => t.task)
    .slice(0, 5);
  if (!tasks.length) return { ok: false, error: "No sub-tasks given.", results: [], items: [] };
  const roles = normalizeSpecialists(opts.specialists);
  const shared = { model: opts.model, context: opts.context, webSearch: opts.webSearch, maxTokens: opts.maxTokens, runTool: opts.runTool };
  const results = await Promise.all(
    tasks.map((t, i) => {
      const role = t.role && typeof t.role === "object" ? t.role : roles.find((r) => r.id === (t.role || "researcher")) || null;
      return runSubAgent(provider, {
        ...shared,
        task: t.task,
        role,
        onCheckpoint: typeof opts.onCheckpoint === "function" ? (note) => opts.onCheckpoint(i, note) : null,
      });
    }),
  );
  const items = results.map(({ task, roleName, report, error, ok }) => ({ task, roleName, report, error, ok }));
  return {
    ok: results.some((r) => r.ok),
    results: results.map(({ task, report, error, roleName, ok }) =>
      `## ${roleName && roleName !== "Researcher" ? `[${roleName}] ` : ""}${task}\n${ok && report ? report : `FAILED: ${error}`}`,
    ),
    items,
  };
}
