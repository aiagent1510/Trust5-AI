// Trust5 Team runner: one task, a real team workspace. The Orchestrator looks
// at the user's models, decides how many agents the task needs (1 to 100),
// hires each agent with the best model for its skill, hands out jobs, and asks
// a Judge to check the work. After a failed check it can hire or remove agents
// before the next round. The base Thinker, Coder and Maker plan still works as
// a fallback team. Every message is kept in one chat. Runs in the service
// worker with the user's existing Trust5 models and keys; no new service.
//
// Kept free of chrome.* calls so tests can drive it with a fake model.

import {
  TEAM_MAX_AGENTS,
  TEAM_MAX_MESSAGE_CHARS,
  TEAM_MAX_PARALLEL,
  TEAM_MAX_ROUNDS,
  TEAM_ROLES,
  buildTranscript,
  clipText,
  createTeamState,
  formatAgentEvent,
  formatPlanMessage,
  formatReviewMessage,
  formatTeamModels,
  isLocalRouterProvider,
  makeTeamAgent,
  newTeamMessage,
  normalizeSkill,
  parsePlan,
  parseVerdict,
  pickRouteForSkill,
  pickTeamRoute,
  skillLabel,
  slugify,
  teamActiveRoute,
  teamRole,
} from "../common/team-chat.js";
import { callWithFallback, fallbackPool } from "../common/free-pool.js";

const PLAN_SYSTEM = `You are the Orchestrator (team leader) of a company of AI agents inside Trust5.
Split the user's task by building the right team for it. Decide how many agents the work needs: from 1 up to 100 agents. Use only as many agents as the task needs. Do not add filler agents.
Each agent gets one clear job that stands alone and the best model for its skill from the model list below. Use the exact providerId and model strings from the list. Prefer the provider marked active unless another model is clearly better for the job.
Hire any roles the work needs: planners, researchers, coders, writers, designers, testers, reviewers, analysts, and so on.
A Judge will check all the work against the task after every round.
The models the user has set up:
{MODELS}
Return ONLY one JSON object and nothing else:
{"plan":"one short paragraph for the team","hire":[{"id":"short-id","name":"Name","title":"Job title","skill":"coding","providerId":"provider-id","model":"model-id","job":"what this agent must do"}]}
For a greeting, thanks, small talk, or a simple question you can answer fully in 2 or 3 sentences, return {"plan":"Answer directly","answer":"your full reply to the user"} instead, with no hire list. A direct answer is much faster for the user.
Rules:
- Use 1 to 100 agents. A small task needs only 1 or 2.
- Agent ids are short lowercase words with dashes and must be unique.
- skill is one of: thinking, research, coding, creative, design, writing, review, data, general.
- Use "answer" for greetings, thanks, small talk and simple questions you can answer in 2 or 3 sentences. Any real task that needs research, code, files or many steps needs agents.`;

const REGROUP_SYSTEM = `You are the Orchestrator leading the team. Reorganize the team for the next round.
A Judge checked the work and sent it back with changes. You can hire new agents for missing skills, remove agents who are not needed, and give clear jobs to the agents who work this round.
Use the best model for each new agent from the user's model list. Use the exact providerId and model strings. Prefer the provider marked active unless another model is clearly better.
The user's models:
{MODELS}
Current team:
{TEAM}
Return ONLY one JSON object and nothing else:
{"plan":"short team update","hire":[{"id":"short-id","name":"Name","title":"Job title","skill":"coding","providerId":"provider-id","model":"model-id","job":"what this agent must do"}],"fire":["agent-id"],"jobs":[{"agent":"agent-id","job":"what to do this round"}]}
Rules:
- "fire" holds the ids of agents to remove from the current team.
- "jobs" holds the work for this round. Each agent id must be on the current team or in "hire".
- skill is one of: thinking, research, coding, creative, design, writing, review, data, general.`;

const JUDGE_SYSTEM = `You are the Judge (quality control) of a team of AI agents inside Trust5.
Check the team's work against the user's task. Be strict but fair. Check that every part of the task is done, that facts and code are correct, and that nothing important is missing.
Return ONLY one JSON object and nothing else:
{"verdict":"pass","score":8,"summary":"one or two sentences","issues":[],"sendBackTo":[]}
Use "pass" only when the work fully answers the task. For changes use "verdict":"revise", set "score" from 0 to 10, list concrete fixes in "issues", and put the agents who must fix them in "sendBackTo" (use the agent ids from the team list, or thinker, coder, maker).`;

const FINAL_SYSTEM = `You are the Orchestrator of the team. Write the final answer for the user from the team's finished work.
Be clear, complete and direct. Use only what the team found. Do not mention JSON, scores, rounds or internal rules.`;

function workerSystem(agent) {
  const id = typeof agent === "string" ? agent : String(agent?.id || "");
  if (id === "coder") {
    return "You are the Coder on a team of AI agents inside Trust5. Your skill is writing and checking code. Read the team chat. Do your job. Build on what other agents said. Write real, ready-to-use code and say briefly what it does and how to run it. Do not ask the user questions. Reply with your finished work in plain text, under 300 words.";
  }
  if (id === "maker") {
    return "You are the Maker on a team of AI agents inside Trust5. Your skill is clear writing, names, designs and detailed image prompts. Read the team chat. Do your job. Build on what other agents said. Do not ask the user questions. Reply with your finished work in plain text, under 250 words.";
  }
  if (id === "thinker") {
    return "You are the Thinker on a team of AI agents inside Trust5. Your skill is careful thinking, planning and checking facts. Read the team chat. Do your job. Build on what other agents said. Do not ask the user questions. Reply with your finished work in plain text, under 250 words.";
  }
  const name = agent?.name || "Agent";
  const title = agent?.title || "Agent";
  const skill = normalizeSkill(agent?.skill || title);
  const words = skill === "coding" ? 400 : 250;
  return `You are ${name}, the ${title} on a team of AI agents inside Trust5. Your skill is ${skillLabel(skill)}. Read the team chat. Do your job. Build on what other agents said. Do not ask the user questions. Reply with your finished work in plain text, under ${words} words.`;
}

function resolveRoute(roleId, config) {
  const pick = pickTeamRoute(roleId, config);
  if (!pick) return null;
  const providers = Array.isArray(config?.providers) ? config.providers : [];
  const provider = providers.find((p) => p && p.id === pick.providerId) || null;
  if (!provider) return null;
  return { ...pick, provider };
}

function titleCase(value) {
  return slugify(value)
    .split("-")
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(" ") || "Agent";
}

async function runPool(items, limit, fn) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return [];
  const out = new Array(list.length);
  let next = 0;
  const size = Math.max(1, Math.min(limit, list.length));
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (true) {
        const i = next++;
        if (i >= list.length) return;
        out[i] = await fn(list[i], i);
      }
    }),
  );
  return out;
}

function abortError() {
  const e = new Error("stopped");
  e.name = "AbortError";
  return e;
}

function isAbort(e) {
  return !!(e && (e.name === "AbortError" || /abort|stopped/i.test(String(e.message || e))));
}

async function ask(callModel, route, system, prompt, maxTokens, signal, onDelta = null, options = {}) {
  if (signal?.aborted) throw abortError();
  // Use the same key pool and provider failover as chat, so a busy or broken
  // model switches to another configured model. Once another provider answers,
  // the route is updated so the chat shows the model that really answered.
  const res = await callWithFallback(
    callModel,
    route.provider,
    {
      model: route.model,
      system,
      messages: [{ role: "user", content: prompt }],
      maxTokens,
      temperature: 0.3,
      signal,
      ...(typeof onDelta === "function" ? { onDelta } : {}),
      failoverOn: ["quota", "auth", "timeout", "server"],
    },
    options.fallback ? fallbackPool(options.fallback, route.provider.id) : [],
    (alt) => {
      route.providerId = alt.id;
      route.providerName = alt.name || alt.id;
      route.model = alt.model || route.model;
      route.provider = alt;
      route.reason = "failover";
      if (typeof options.onFallback === "function") options.onFallback(alt);
    },
  );
  if (signal?.aborted) throw abortError();
  const text = String(res?.content ?? res?.text ?? "").trim();
  if (!text) throw new Error("The model returned an empty reply.");
  return text;
}

function routeTag(route) {
  return clipText(`${route.providerName} · ${route.model}`, 160);
}

// Run one team task to the end. `onUpdate(state)` is called after every
// change so the caller can save the transcript. Returns the final state.
export async function runTeam({
  task,
  config,
  callModel,
  onUpdate,
  signal,
  now = () => Date.now(),
  maxRounds = TEAM_MAX_ROUNDS,
  maxAgents = TEAM_MAX_AGENTS,
  parallel = TEAM_MAX_PARALLEL,
} = {}) {
  const state = createTeamState(task, { now: now() });
  state.maxRounds = Math.max(1, Math.min(5, Math.floor(Number(maxRounds) || TEAM_MAX_ROUNDS)));
  const agentLimit = Math.max(1, Math.min(TEAM_MAX_AGENTS, Math.floor(Number(maxAgents) || TEAM_MAX_AGENTS)));
  const poolSize = Math.max(1, Math.min(12, Math.floor(Number(parallel) || TEAM_MAX_PARALLEL)));
  let saveChain = Promise.resolve();
  const save = () => {
    if (typeof onUpdate !== "function") return Promise.resolve();
    saveChain = saveChain.then(async () => {
      try {
        await onUpdate(state);
      } catch {
        /* saving is best effort; the run still finishes */
      }
    });
    return saveChain;
  };
  const post = async (roleId, kind, text, { round = state.round, model = "", name = "" } = {}) => {
    state.messages.push(newTeamMessage({ from: roleId, kind, text, round, model, name, at: now() }));
    await save();
  };
  // A message that grows while the model streams, so the team page shows the
  // text as it arrives. Deltas are saved at most four times a second.
  // finish() writes the final text; discard() removes it on an error or Stop.
  const streamPost = (roleId, kind, { round = state.round, model = "", name = "" } = {}) => {
    const message = newTeamMessage({ from: roleId, kind, text: "", round, model, name, at: now() });
    message.live = true;
    state.messages.push(message);
    save(); // show the empty bubble at once, so the user sees who is writing
    let timer = null;
    const stopTimer = () => {
      if (timer != null) {
        clearTimeout(timer);
        timer = null;
      }
    };
    return {
      message,
      push(delta) {
        const piece = String(delta == null ? "" : delta).replace(/\r/g, "");
        if (!piece || !message.live) return;
        // Keep spaces between streamed chunks; finish() trims the final text.
        const next = message.text + piece;
        message.text = next.length > TEAM_MAX_MESSAGE_CHARS ? next.slice(0, TEAM_MAX_MESSAGE_CHARS) : next;
        if (timer != null) return;
        timer = setTimeout(() => {
          timer = null;
          if (message.live) save();
        }, 250);
      },
      async finish(text) {
        stopTimer();
        delete message.live;
        if (text != null) message.text = clipText(text, TEAM_MAX_MESSAGE_CHARS);
        await save();
        return message;
      },
      discard() {
        stopTimer();
        const i = state.messages.indexOf(message);
        if (i >= 0) state.messages.splice(i, 1);
      },
    };
  };
  const stopped = () => !!signal?.aborted;
  const settleAgents = () => {
    for (const a of state.agents) if (a.status === "working") a.status = "active";
  };
  const markStopped = async () => {
    settleAgents();
    state.status = "stopped";
    state.finishedAt = now();
    await post("system", "system", "Team stopped. The chat above is kept.", { round: state.round });
    return state;
  };
  const fail = async (message) => {
    settleAgents();
    state.status = "error";
    state.finishedAt = now();
    state.error = clipText(message, 500);
    await post("system", "system", `Team error: ${state.error}`, { round: state.round });
    return state;
  };

  if (!String(task || "").trim()) return await fail("No task was given to the team.");
  const routes = {};
  for (const role of TEAM_ROLES) routes[role.id] = resolveRoute(role.id, config);
  const baseRoute = routes.orchestrator || routes.thinker || Object.values(routes).find(Boolean) || null;
  if (!baseRoute) return await fail("Add a model provider in Settings first.");
  for (const id of Object.keys(routes)) if (!routes[id]) routes[id] = baseRoute;

  // Dynamic team helpers. A hired agent keeps its chosen model while that
  // provider is still set up; otherwise it falls back by skill.
  const providers = Array.isArray(config?.providers) ? config.providers.filter(Boolean) : [];
  const providerById = new Map(providers.map((p) => [p.id, p]));
  // The user's active provider is not the router: use it for any hired agent
  // that a plan sends to the local router (any router model, not only "auto"),
  // so the team stays as fast as the chat instead of waiting for an unknown
  // free model. The Orchestrator prompt does not list the router in that case.
  const active = teamActiveRoute(config);
  const activeNonRouter = active && !isLocalRouterProvider(active.provider) ? active : null;
  const routeForSpec = (spec) => {
    if (spec && spec.providerId && spec.model) {
      const p = providerById.get(spec.providerId);
      if (p && isLocalRouterProvider(p) && activeNonRouter && activeNonRouter.providerId !== p.id) {
        return { providerId: activeNonRouter.providerId, providerName: activeNonRouter.providerName, model: activeNonRouter.model, reason: "active", provider: activeNonRouter.provider };
      }
      if (p && p.enabled !== false && (String(p.baseUrl || "").trim() || p.type === "builtin")) {
        return { providerId: p.id, providerName: p.name || p.id, model: String(spec.model), reason: "team-model", provider: p };
      }
    }
    const pick = pickRouteForSkill(spec?.skill, config) || pickTeamRoute("maker", config) || baseRoute;
    const p = pick && providerById.get(pick.providerId);
    if (!p) return baseRoute;
    return { ...pick, provider: p };
  };
  const findAgent = (ref, { activeOnly = true } = {}) => {
    const key = slugify(ref);
    if (!key) return null;
    return (
      state.agents.find((a) => (activeOnly ? a.status !== "removed" : true) && (a.id === key || slugify(a.name) === key)) || null
    );
  };
  const activeAgents = () => state.agents.filter((a) => a.status !== "removed");
  let limitNoted = false;

  const hireOne = async (spec, round) => {
    if (!spec || typeof spec !== "object") return null;
    const baseId = slugify(spec.id || spec.name || spec.title) || `agent-${state.agents.length + 1}`;
    const existing = state.agents.find((a) => a.id === baseId && a.status !== "removed");
    if (existing) {
      if (spec.job) existing.job = clipText(spec.job, 1200);
      if (spec.title) existing.title = clipText(spec.title, 48);
      if (spec.skill) {
        existing.skill = normalizeSkill(spec.skill);
        existing.tag = skillLabel(existing.skill);
      }
      const route = routeForSpec({ ...existing, ...spec });
      existing.providerId = route.providerId;
      existing.providerName = route.providerName;
      existing.model = route.model;
      await save();
      return existing;
    }
    if (activeAgents().length >= agentLimit) {
      if (!limitNoted) {
        limitNoted = true;
        await post("system", "system", `The team is capped at ${agentLimit} agents. Extra agents were not hired.`, { round });
      }
      return null;
    }
    let id = baseId;
    let n = 2;
    while (state.agents.some((a) => a.id === id)) id = `${baseId.slice(0, 28)}-${n++}`;
    const agent = makeTeamAgent({ ...spec, id, job: spec.job }, { at: now() });
    const route = routeForSpec(agent);
    agent.providerId = route.providerId;
    agent.providerName = route.providerName;
    agent.model = route.model;
    state.agents.push(agent);
    await post("orchestrator", "hire", formatAgentEvent("hire", agent), { round, model: routeTag(route) });
    return agent;
  };

  const fireOne = async (ref, round) => {
    const key = slugify(ref);
    if (!key) return false;
    const agent = state.agents.find((a) => a.status !== "removed" && (a.id === key || slugify(a.name) === key));
    if (!agent) return false;
    agent.status = "removed";
    agent.removedAt = now();
    await post("orchestrator", "fire", formatAgentEvent("fire", agent), { round });
    return true;
  };

  // The user's task is the first message in the shared chat.
  state.messages.push(newTeamMessage({ from: "user", kind: "user", text: state.task, round: 0, at: now() }));
  await save();

  try {
    // 1. The Orchestrator looks at the models and builds the team / splits the task.
    let plan;
    const modelInfo = formatTeamModels(config);
    try {
      const text = await ask(
        callModel,
        routes.orchestrator,
        PLAN_SYSTEM.replace("{MODELS}", () => modelInfo.text),
        `User task:\n${state.task}`,
        1400,
        signal,
        null,
        { fallback: config },
      );
      plan = parsePlan(text);
    } catch (e) {
      if (stopped() || isAbort(e)) return await markStopped();
      plan = parsePlan("");
      await post("system", "system", `The Orchestrator could not plan (${clipText(e.message || e, 200)}). The team will split the task by role.`, { round: 1 });
    }
    state.round = 1;
    const dynamic = !!plan.dynamic;
    let verdict = null;

    if (plan.direct) {
      // The Orchestrator answered on its own (a greeting or a short reply):
      // one model call, no workers, no Judge and no final rewrite.
      await post("orchestrator", "summary", plan.answer, { round: 1, model: routeTag(routes.orchestrator) });
      settleAgents();
      state.status = "done";
      state.finishedAt = now();
      await save();
      return state;
    }

    if (!dynamic) {
      // Base team path: the Thinker, Coder and Maker plan (kept as fallback).
      const jobs = plan.jobs;
      await post("orchestrator", "plan", formatPlanMessage(plan.plan, jobs), { round: 1, model: routeTag(routes.orchestrator) });
      for (let round = 1; round <= state.maxRounds; round++) {
        if (stopped()) return await markStopped();
        state.round = round;
        const feedback =
          round === 1 || !verdict
            ? ""
            : [verdict.summary, ...(verdict.issues || []).map((x, i) => `${i + 1}. ${x}`)].filter(Boolean).join("\n");
        const roundJobs =
          round === 1
            ? jobs
            : verdict?.sendBackTo?.length
              ? verdict.sendBackTo.map((agent) => ({
                  agent,
                  job: jobs.find((j) => j.agent === agent)?.job || "Fix the points the Judge raised in your area.",
                }))
              : jobs;

        // 2. The workers do their parts in parallel. Each sees the shared chat.
        const transcript = buildTranscript(state.messages) || "(no messages yet)";
        const results = await Promise.all(
          roundJobs.map(async (job) => {
            const route = routes[job.agent] || baseRoute;
            const role = teamRole(job.agent);
            const stream = streamPost(job.agent, "work", { round, model: routeTag(route), name: role?.name || job.agent });
            const prompt = [
              `User task:\n${state.task}`,
              `Team chat so far:\n${transcript}`,
              `Your job from the Orchestrator:\n${job.job}`,
              feedback ? `The Judge sent work back with this feedback:\n${feedback}\nFix these points in your work.` : "",
              `Round ${round}. Write your finished work now.`,
            ]
              .filter(Boolean)
              .join("\n\n");
            try {
              const text = await ask(callModel, route, workerSystem(job.agent), prompt, 1200, signal, stream.push, {
                fallback: config,
                onFallback: () => {
                  stream.message.model = routeTag(route);
                },
              });
              return { agent: job.agent, ok: true, text, stream };
            } catch (e) {
              stream.discard();
              if (stopped() || isAbort(e)) return { agent: job.agent, ok: false, aborted: true, error: "stopped" };
              return { agent: job.agent, ok: false, error: String(e.message || e) };
            }
          }),
        );
        if (stopped() || results.some((r) => r.aborted)) return await markStopped();

        for (const r of results) {
          const role = teamRole(r.agent);
          if (r.ok) {
            await r.stream.finish(r.text);
          } else {
            await post("system", "system", `${role?.name || r.agent} could not answer: ${clipText(r.error, 300)}`, { round });
          }
        }
        const okAgents = results.filter((r) => r.ok).map((r) => r.agent);
        if (!okAgents.length) return await fail("No agent could answer. Check the model, the key and your connection.");

        // 3. The Judge checks the work against the task.
        let judgeText = "";
        try {
          const judgePrompt = [
            `User task:\n${state.task}`,
            `Team chat:\n${buildTranscript(state.messages, { limit: 24, maxChars: 12000 })}`,
            "Check the team's work against the user's task. Give your verdict now.",
          ].join("\n\n");
          judgeText = await ask(callModel, routes.judge, JUDGE_SYSTEM, judgePrompt, 900, signal, null, { fallback: config });
        } catch (e) {
          if (stopped() || isAbort(e)) return await markStopped();
          await post("system", "system", `The Judge could not check the work (${clipText(e.message || e, 200)}). The team result is below.`, { round });
          verdict = null;
          break;
        }
        verdict = parseVerdict(judgeText);
        await post("judge", "review", formatReviewMessage(verdict), { round, model: routeTag(routes.judge) });
        if (verdict.verdict === "pass") break;
        if (round >= state.maxRounds) break;
        // A revise with no named agent goes back to the agents who worked.
        if (!verdict.sendBackTo?.length) verdict = { ...verdict, sendBackTo: okAgents };
      }
    } else {
      // Dynamic team path: the Orchestrator hires agents from the model list,
      // the Judge checks the work, and the Orchestrator can hire or remove
      // agents before each next round.
      let roundJobs = (plan.jobs || []).filter((j) => j && j.agent && j.job).map((j) => ({ agent: j.agent, job: j.job }));
      for (const spec of plan.hire || []) await hireOne(spec, 1);
      for (const j of roundJobs) {
        if (findAgent(j.agent)) continue;
        const role = teamRole(j.agent);
        const spec = role
          ? {
              id: role.id,
              name: role.name,
              title: role.tag,
              skill: role.id === "coder" ? "coding" : role.id === "maker" ? "creative" : "thinking",
              job: j.job,
            }
          : { id: j.agent, name: titleCase(j.agent), title: `${skillLabel("general")} agent`, skill: "general", job: j.job };
        await hireOne(spec, 1);
      }
      if (!activeAgents().length) {
        for (const roleId of ["thinker", "coder", "maker"]) {
          const role = teamRole(roleId);
          const job = (plan.jobs || []).find((j) => j.agent === roleId)?.job || "Do the part of this task that fits your role.";
          await hireOne(
            {
              id: roleId,
              name: role.name,
              title: role.tag,
              skill: roleId === "coder" ? "coding" : roleId === "maker" ? "creative" : "thinking",
              job,
            },
            1,
          );
        }
      }
      roundJobs = roundJobs.filter((j) => findAgent(j.agent));
      if (!roundJobs.length) roundJobs = activeAgents().filter((a) => a.job).map((a) => ({ agent: a.id, job: a.job }));
      if (!roundJobs.length) roundJobs = activeAgents().map((a) => ({ agent: a.id, job: "Do the part of this task that fits your role." }));
      for (const j of roundJobs) {
        const ag = findAgent(j.agent);
        if (ag && !ag.job) ag.job = j.job;
      }
      const teamLine = activeAgents()
        .map((a) => `@${a.name} (${a.title})`)
        .join(", ");
      const planText = [
        clipText(plan.plan, 1200) || "The Orchestrator built the team.",
        `Team (${activeAgents().length}): ${teamLine || "(no agents)"}`,
      ].join("\n\n");
      await post("orchestrator", "plan", planText, { round: 1, model: routeTag(routes.orchestrator) });

      for (let round = 1; round <= state.maxRounds; round++) {
        if (stopped()) return await markStopped();
        state.round = round;
        const feedback =
          round === 1 || !verdict
            ? ""
            : [verdict.summary, ...(verdict.issues || []).map((x, i) => `${i + 1}. ${x}`)].filter(Boolean).join("\n");

        if (round > 1) {
          // Ask the Orchestrator to reorganize the team for this round.
          const teamLines = activeAgents()
            .map((a) => `- ${a.id}: ${a.name} (${a.title}), skill ${a.skill}, model ${a.providerName || a.providerId} / ${a.model}, job: ${clipText(a.job, 200)}`)
            .join("\n");
          let updated = null;
          try {
            const regroupSystem = REGROUP_SYSTEM.replace("{MODELS}", () => modelInfo.text).replace("{TEAM}", () => teamLines || "(no agents)");
            const regroupPrompt = [
              `User task:\n${state.task}`,
              `Judge feedback:\n${feedback}`,
              `Team chat so far:\n${buildTranscript(state.messages, { limit: 24, maxChars: 12000 })}`,
              "Hire, remove or reassign agents for the next round. Return the JSON now.",
            ].join("\n\n");
            const text = await ask(callModel, routes.orchestrator, regroupSystem, regroupPrompt, 1400, signal, null, { fallback: config });
            updated = parsePlan(text);
          } catch (e) {
            if (stopped() || isAbort(e)) return await markStopped();
            updated = null;
            await post(
              "system",
              "system",
              `The Orchestrator could not update the team (${clipText(e.message || e, 200)}). The same team will fix the work.`,
              { round },
            );
          }
          if (updated && updated.dynamic) {
            for (const fireRef of updated.fire || []) await fireOne(fireRef, round);
            for (const spec of updated.hire || []) await hireOne(spec, round);
            const nextJobs = (updated.jobs || []).filter((j) => j.agent && j.job).map((j) => ({ agent: j.agent, job: j.job }));
            for (const j of nextJobs) {
              if (findAgent(j.agent)) continue;
              const role = teamRole(j.agent);
              await hireOne(
                role
                  ? {
                      id: role.id,
                      name: role.name,
                      title: role.tag,
                      skill: role.id === "coder" ? "coding" : role.id === "maker" ? "creative" : "thinking",
                      job: j.job,
                    }
                  : { id: j.agent, name: titleCase(j.agent), title: "Agent", skill: "general", job: j.job },
                round,
              );
            }
            const lines = [clipText(updated.plan || "The team changed for the next round.", 1200)];
            for (const j of nextJobs) {
              const ag = findAgent(j.agent);
              lines.push(`@${ag ? ag.name : j.agent}: ${clipText(j.job, 600)}`);
            }
            await post("orchestrator", "plan", lines.join("\n\n"), { round, model: routeTag(routes.orchestrator) });
            if (nextJobs.length) {
              roundJobs = nextJobs.filter((j) => findAgent(j.agent));
            } else {
              const sendBack = (verdict?.sendBackTo || []).filter((id) => findAgent(id));
              const targets = sendBack.length ? sendBack.map((id) => findAgent(id)).filter(Boolean) : activeAgents();
              roundJobs = targets.map((a) => ({
                agent: a.id,
                job: `Fix the points the Judge raised in your area.${feedback ? `\n\n${feedback}` : ""}`,
              }));
            }
          } else {
            const sendBack = (verdict?.sendBackTo || []).filter((id) => findAgent(id));
            const targets = sendBack.length ? sendBack.map((id) => findAgent(id)).filter(Boolean) : activeAgents();
            roundJobs = targets.map((a) => ({
              agent: a.id,
              job: `Fix the points the Judge raised in your area.${feedback ? `\n\n${feedback}` : ""}`,
            }));
          }
          if (!roundJobs.length) {
            const ag = await hireOne(
              { id: "finisher", name: "Finisher", title: "General agent", skill: "general", job: "Finish the task and fix the Judge's points." },
              round,
            );
            if (ag) roundJobs = [{ agent: ag.id, job: ag.job }];
          }
        }
        if (stopped()) return await markStopped();

        // 2. The agents do their own jobs with a small pool, so 100 agents do
        // not flood the API at once. Each sees the shared chat.
        const transcript = buildTranscript(state.messages) || "(no messages yet)";
        const results = await runPool(roundJobs, poolSize, async (job) => {
          const agent = findAgent(job.agent);
          const route = agent ? routeForSpec(agent) : baseRoute;
          const stream = streamPost(job.agent, "work", { round, model: routeTag(route), name: agent?.name || job.agent });
          if (agent) {
            agent.status = "working";
            agent.providerId = route.providerId;
            agent.providerName = route.providerName;
            agent.model = route.model;
            await save();
          }
          const prompt = [
            `User task:\n${state.task}`,
            `Team chat so far:\n${transcript}`,
            `Your job from the Orchestrator:\n${job.job}`,
            feedback ? `The Judge sent work back with this feedback:\n${feedback}\nFix these points in your work.` : "",
            `Round ${round}. Write your finished work now.`,
          ]
            .filter(Boolean)
            .join("\n\n");
          try {
            const text = await ask(callModel, route, workerSystem(agent || { id: job.agent, title: "Agent", skill: "general" }), prompt, 1200, signal, stream.push, {
              fallback: config,
              onFallback: () => {
                stream.message.model = routeTag(route);
                if (agent) {
                  agent.providerId = route.providerId;
                  agent.providerName = route.providerName;
                  agent.model = route.model;
                }
              },
            });
            return { agentId: job.agent, ok: true, text, route, stream };
          } catch (e) {
            stream.discard();
            if (stopped() || isAbort(e)) return { agentId: job.agent, ok: false, aborted: true, error: "stopped" };
            return { agentId: job.agent, ok: false, error: String(e.message || e), route };
          }
        });
        if (stopped() || results.some((r) => r.aborted)) return await markStopped();

        for (const r of results) {
          const agent = state.agents.find((a) => a.id === r.agentId) || null;
          if (agent && agent.status === "working") agent.status = "active";
          if (r.ok) {
            await r.stream.finish(r.text);
          } else {
            await post("system", "system", `${agent?.name || r.agentId} could not answer: ${clipText(r.error, 300)}`, { round });
          }
        }
        await save();
        const okAgents = results.filter((r) => r.ok).map((r) => r.agentId);
        if (!okAgents.length) return await fail("No agent could answer. Check the model, the key and your connection.");

        // 3. The Judge checks the work against the task.
        let judgeText = "";
        const judgeIds = activeAgents().map((a) => a.id);
        try {
          const judgePrompt = [
            `User task:\n${state.task}`,
            `Team chat:\n${buildTranscript(state.messages, { limit: 30, maxChars: 14000 })}`,
            `Active agent ids: ${judgeIds.join(", ") || "(none)"}`,
            "Check the team's work against the user's task. Give your verdict now.",
          ].join("\n\n");
          judgeText = await ask(callModel, routes.judge, JUDGE_SYSTEM, judgePrompt, 900, signal, null, { fallback: config });
        } catch (e) {
          if (stopped() || isAbort(e)) return await markStopped();
          await post("system", "system", `The Judge could not check the work (${clipText(e.message || e, 200)}). The team result is below.`, { round });
          verdict = null;
          break;
        }
        verdict = parseVerdict(judgeText, { agentIds: judgeIds });
        await post("judge", "review", formatReviewMessage(verdict), { round, model: routeTag(routes.judge) });
        if (verdict.verdict === "pass") break;
        if (round >= state.maxRounds) break;
        // A revise with no named agent goes back to the agents who worked.
        if (!verdict.sendBackTo?.length) verdict = { ...verdict, sendBackTo: okAgents };
      }
    }

    if (stopped()) return await markStopped();

    // 4. The Orchestrator writes the final answer for the user. When one agent
    // did all the work and the Judge passed it, that answer is already final:
    // skip the extra model call so small tasks finish sooner.
    const allWork = state.messages.filter((m) => m.kind === "work" && String(m.text || "").trim());
    if (allWork.length === 1 && verdict && verdict.verdict === "pass") {
      const work = allWork[0];
      await post("orchestrator", "summary", work.text, {
        round: state.round,
        model: work.model || routeTag(routes.orchestrator),
      });
      settleAgents();
      state.status = "done";
      state.finishedAt = now();
      await save();
      return state;
    }
    try {
      const finalPrompt = [
        `User task:\n${state.task}`,
        `Team chat:\n${buildTranscript(state.messages, { limit: 30, maxChars: 14000 })}`,
        verdict
          ? `The Judge's verdict: ${verdict.verdict} (${verdict.score}/10). ${verdict.summary}`
          : "",
        "Write the final answer for the user now.",
      ]
        .filter(Boolean)
        .join("\n\n");
      const stream = streamPost("orchestrator", "summary", { round: state.round, model: routeTag(routes.orchestrator) });
      try {
        const finalText = await ask(callModel, routes.orchestrator, FINAL_SYSTEM, finalPrompt, 1400, signal, stream.push, {
          fallback: config,
          onFallback: () => {
            stream.message.model = routeTag(routes.orchestrator);
          },
        });
        await stream.finish(finalText);
      } catch (e) {
        stream.discard();
        throw e;
      }
    } catch (e) {
      if (stopped() || isAbort(e)) return await markStopped();
      await post(
        "system",
        "system",
        `The Orchestrator could not write a final summary (${clipText(e.message || e, 200)}). See the team chat above.`,
        { round: state.round },
      );
    }
    settleAgents();
    state.status = "done";
    state.finishedAt = now();
    await save();
    return state;
  } catch (e) {
    if (stopped() || isAbort(e)) return await markStopped();
    return await fail(String(e.message || e));
  }
}
