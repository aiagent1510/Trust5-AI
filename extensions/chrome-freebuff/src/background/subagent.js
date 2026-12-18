// Sub-agent delegation: the lead agent can hand research sub-tasks to fresh
// sub-agents with their own context windows, the way a deep-search system
// splits a question into parallel lookups and condenses the findings.
//
// Sub-agents are deliberately narrower than the lead: they may search the web
// (their own queries, several rounds) but never touch the user's tabs or forms,
// so parallel sub-agents can't race each other on the page. Each returns a
// short condensed note to the lead agent's context, not to the user.

import { callModel } from "./providers.js";
import { runWebSearch } from "./websearch.js";
import { clampMaxResults, clampQuery, formatResultsForModel } from "../common/websearch.js";

export const SUB_MAX_STEPS = 6;
export const SUB_MAX_CHARS = 2000;

const SUB_SYSTEM_PROMPT = `You are a research sub-agent inside the Trust5 browser extension. A lead agent gave you ONE research task. Do it with the web_search tool and nothing else.

Rules:
- Call web_search with the queries that answer your task. Refine and search again if the results don't.
- You cannot click, open pages or read the user's tabs — only search. Work with the snippets and URLs the search returns.
- When you have enough, stop calling tools and write your findings as plain text for the LEAD agent (not the user).
- Your reply is the only thing the lead agent sees: keep it under 200 words, concrete, with the key numbers or facts and the source URLs. Say clearly if you could not find the answer.`;

// One sub-agent run. `provider` is the active provider; `model` its model id.
// webSearch is the config.webSearch block (provider/apiKey/maxResults) or null.
export async function runSubAgent(provider, { model, task, context, webSearch, maxTokens = 1024 }) {
  const messages = [
    {
      role: "user",
      content:
        (context ? `Context from the lead agent:\n${String(context).slice(0, 1500)}\n\n` : "") +
        `Your task: ${String(task).slice(0, 1000)}`,
    },
  ];
  const tools = webSearchAvailable(webSearch)
    ? [{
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
      }]
    : [];

  for (let step = 0; step < SUB_MAX_STEPS; step++) {
    let result;
    try {
      result = await callModel(provider, {
        model,
        system: SUB_SYSTEM_PROMPT,
        messages,
        tools,
        maxTokens,
        temperature: 0.2,
      });
    } catch (e) {
      return { ok: false, task, error: String(e.message || e) };
    }
    const calls = result.toolCalls || [];
    if (!calls.length) {
      const text = String(result.content || "").trim();
      return {
        ok: !!text,
        task,
        report: text.slice(0, SUB_MAX_CHARS) || "(sub-agent returned nothing)",
      };
    }
    messages.push({ role: "assistant", content: result.content || "", toolCalls: calls });
    // Run its searches in parallel (rounds are sequential, queries aren't).
    const results = await Promise.all(
      calls.map(async (c) => {
        if (c.name !== "web_search") {
          return { role: "tool", content: "This sub-agent can only use web_search." };
        }
        const args = safeArgs(c.arguments);
        try {
          const raw = await runWebSearch(webSearch, clampQuery(args.query), clampMaxResults(args.max_results));
          return { role: "tool", content: formatResultsForModel(raw) };
        } catch (e) {
          return { role: "tool", content: `Search failed: ${e.message || e}` };
        }
      }),
    );
    for (const r of results) messages.push(r);
  }
  return { ok: false, task, error: `Sub-agent hit its ${SUB_MAX_STEPS}-step limit without a final answer.` };
}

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

// Several sub-tasks at once, capped (a leader spawning 20 sub-agents is a
// runaway, not a plan). Grok-style deep search: split, search in parallel,
// hand the condensed notes back.
export async function runSubAgents(provider, opts) {
  const tasks = (Array.isArray(opts.tasks) && opts.tasks.length ? opts.tasks : [opts.task])
    .map((t) => String(t || "").trim())
    .filter(Boolean)
    .slice(0, 5);
  if (!tasks.length) return { ok: false, error: "No sub-tasks given." };
  const shared = { model: opts.model, context: opts.context, webSearch: opts.webSearch, maxTokens: opts.maxTokens };
  const results = await Promise.all(
    tasks.map((task) => runSubAgent(provider, { ...shared, task })),
  );
  return {
    ok: results.some((r) => r.ok),
    results: results.map(({ task, report, error }) =>
      `## ${task}\n${report || `FAILED: ${error}`}`,
    ),
  };
}
