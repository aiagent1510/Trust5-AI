// Trust5 Team chat: pure rules and the full team loop with a fake model.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  TEAM_CHAT_KEY,
  TEAM_MAX_AGENTS,
  TEAM_MAX_PARALLEL,
  TEAM_ROLES,
  buildTranscript,
  createTeamState,
  extractJsonObject,
  formatPlanMessage,
  formatReviewMessage,
  formatTeamModels,
  newTeamMessage,
  normalizeTeamState,
  parsePlan,
  parseVerdict,
  pickTeamRoute,
  teamModelCatalog,
  teamRosterFor,
} from "../src/common/team-chat.js";
import { runTeam } from "../src/background/team-chat.js";

const providers = [
  { id: "active", name: "ActiveAI", type: "openai", baseUrl: "https://a.test/v1", apiKey: "k", model: "active-1" },
  { id: "think", name: "ThinkCo", type: "openai", baseUrl: "https://t.test/v1", apiKey: "k", model: "think-1" },
  { id: "code", name: "CodeCo", type: "openai", baseUrl: "https://c.test/v1", apiKey: "k", model: "code-1" },
];
const config = {
  activeProviderId: "active",
  activeModel: "active-1",
  providers,
  agentProfiles: {
    research: { providerId: "think", model: "think-1" },
    coding: { providerId: "code", model: "code-1" },
    vision: { providerId: "", model: "" },
  },
};

test("roles cover lead, workers and the judge, with a model chosen per skill", () => {
  assert.deepEqual(TEAM_ROLES.map((r) => r.id), ["orchestrator", "thinker", "coder", "maker", "judge"]);
  assert.equal(pickTeamRoute("coder", config).model, "code-1");
  assert.equal(pickTeamRoute("coder", config).providerId, "code");
  assert.equal(pickTeamRoute("thinker", config).model, "think-1");
  assert.equal(pickTeamRoute("judge", config).model, "think-1", "the judge uses the strongest thinking model");
  assert.equal(pickTeamRoute("maker", config).model, "active-1", "creative falls back to the active model");
  const roster = teamRosterFor(config);
  assert.equal(roster.length, 5);
  assert.equal(roster.find((r) => r.id === "coder").route.model, "code-1");
  assert.equal(pickTeamRoute("orchestrator", { providers: [], activeProviderId: null }), null);
  // An active model still works when the provider's own model field is empty.
  assert.equal(pickTeamRoute("thinker", { providers: [{ id: "p", name: "P", model: "" }], activeProviderId: "p", activeModel: "m-2" }).model, "m-2");
});

test("team state and messages are tidy and safe", () => {
  const state = createTeamState("  Build a page  ", { now: 1000 });
  assert.equal(state.task, "Build a page");
  assert.equal(state.status, "running");
  assert.equal(state.maxRounds, 3);
  assert.equal(state.messages.length, 0);
  const msg = newTeamMessage({ from: "coder", kind: "work", text: "  code here  ", round: 2, model: "m", at: 5, id: "x" });
  assert.deepEqual(msg, { id: "x", from: "coder", name: "Coder", kind: "work", text: "code here", round: 2, model: "m", at: 5 });
  const sys = newTeamMessage({ from: "user", kind: "user", text: "hi", at: 1, id: "u" });
  assert.equal(sys.name, "You");
  assert.equal(normalizeTeamState(null), null);
  assert.equal(normalizeTeamState({}), null);
  const back = normalizeTeamState({ task: "t", status: "weird", messages: [{ from: "judge", kind: "review", text: "ok" }, null, "junk"], maxRounds: 99 });
  assert.equal(back.status, "idle");
  assert.equal(back.maxRounds, 6);
  assert.equal(back.messages.length, 1);
  assert.equal(back.messages[0].name, "Judge");
  assert.equal(TEAM_CHAT_KEY, "trust5.teamChat.v1");
});

test("transcript shows the chat and drops system notes", () => {
  const messages = [
    { name: "You", from: "user", kind: "user", text: "Make a plan" },
    { name: "System", from: "system", kind: "system", text: "note" },
    { name: "Orchestrator", from: "orchestrator", kind: "plan", text: "Split it" },
    { name: "Judge", from: "judge", kind: "review", text: "PASS" },
  ];
  const out = buildTranscript(messages);
  assert.match(out, /You: Make a plan/);
  assert.match(out, /Orchestrator: Split it/);
  assert.match(out, /Judge \(QC\): PASS/);
  assert.doesNotMatch(out, /note/);
  assert.ok(buildTranscript(messages, { maxChars: 60 }).length <= 60);
});

test("JSON reading works with fences and surrounding words", () => {
  assert.deepEqual(extractJsonObject('Here:\n```json\n{"a":1}\n```\nDone'), { a: 1 });
  assert.deepEqual(extractJsonObject('Plan: {"verdict":"pass","score":9} trailing'), { verdict: "pass", score: 9 });
  assert.equal(extractJsonObject("no json here"), null);
  assert.equal(extractJsonObject("{broken"), null);
});

test("plan parsing keeps valid jobs and falls back to all workers", () => {
  const good = parsePlan('{"plan":"Split work","jobs":[{"agent":"coder","job":"Write HTML"},{"agent":"thinker","job":"Plan copy"},{"agent":"coder","job":"Duplicate"},{"agent":"unknown","job":"x"}]}');
  assert.equal(good.ok, true);
  assert.equal(good.plan, "Split work");
  assert.deepEqual(good.jobs, [{ agent: "coder", job: "Write HTML" }, { agent: "thinker", job: "Plan copy" }]);
  const bad = parsePlan("I am not sure how to split this.");
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.jobs.map((j) => j.agent), ["thinker", "coder", "maker"]);
  assert.equal(parsePlan("").jobs.length, 3);
});

test("plan parsing reads a direct answer for a greeting", () => {
  const direct = parsePlan('{"plan":"Answer directly","answer":"Hello team! What should we build?"}');
  assert.equal(direct.ok, true);
  assert.equal(direct.direct, true);
  assert.equal(direct.dynamic, false);
  assert.equal(direct.answer, "Hello team! What should we build?");
  assert.deepEqual(direct.jobs, []);
  assert.equal(parsePlan('{"plan":"x","answer":"   "}').direct, undefined, "a blank answer is not a direct reply");
});

test("verdict parsing: pass, revise, and unclear replies", () => {
  const pass = parseVerdict('```json\n{"verdict":"pass","score":9,"summary":"Good","issues":[]}\n```');
  assert.equal(pass.ok, true);
  assert.equal(pass.verdict, "pass");
  assert.equal(pass.score, 9);
  assert.deepEqual(pass.sendBackTo, []);
  const revise = parseVerdict('{"verdict":"revise","score":12,"summary":"Missing tests","issues":["Add a test"],"sendBackTo":["coder","nobody"]}');
  assert.equal(revise.verdict, "revise");
  assert.equal(revise.score, 10);
  assert.deepEqual(revise.issues, ["Add a test"]);
  assert.deepEqual(revise.sendBackTo, ["coder"]);
  const unclear = parseVerdict("Looks fine I guess");
  assert.equal(unclear.ok, false);
  assert.equal(unclear.verdict, "revise");
  assert.equal(unclear.issues.length, 1);
  const noIssues = parseVerdict('{"verdict":"revise","summary":"Fix it"}');
  assert.deepEqual(noIssues.issues, ["Fix it"]);
  assert.equal(parseVerdict('{"pass":true}').verdict, "pass");
  assert.deepEqual(
    parseVerdict('{"verdict":"revise","summary":"x","sendBackTo":["rita","coder","nobody"]}', { agentIds: ["rita"] }).sendBackTo,
    ["rita", "coder"],
    "the judge can send work back to hired agents by id",
  );
});

test("model catalog lists usable models, active marker and no keys", () => {
  const cfg = {
    activeProviderId: "active",
    activeModel: "active-2",
    providers: [
      { id: "active", name: "ActiveAI", type: "openai", baseUrl: "https://a.test/v1", apiKey: "secret-key", model: "active-1", models: ["active-1", "active-2"], enabled: true },
      { id: "off", name: "Off", type: "openai", baseUrl: "https://o.test/v1", apiKey: "k", model: "off-1", enabled: false },
      { id: "bare", name: "Bare", type: "openai", baseUrl: "", model: "x", enabled: true },
    ],
    agentProfiles: { coding: { providerId: "active", model: "active-2" } },
  };
  const cat = teamModelCatalog(cfg);
  assert.equal(cat.length, 1);
  assert.equal(cat[0].providerId, "active");
  assert.equal(cat[0].active, true);
  assert.deepEqual(cat[0].models, ["active-2", "active-1"]);
  assert.equal(JSON.stringify(cat).includes("secret-key"), false);
  // The active provider is listed first, even when it is not first in config.
  const two = teamModelCatalog({
    activeProviderId: "second",
    activeModel: "s-1",
    providers: [
      { id: "first", name: "First", type: "openai", baseUrl: "https://f.test/v1", model: "f-1", enabled: true },
      { id: "second", name: "Second", type: "openai", baseUrl: "https://s.test/v1", model: "s-1", enabled: true },
    ],
  });
  assert.deepEqual(two.map((p) => p.providerId), ["second", "first"]);
  const text = formatTeamModels(cfg).text;
  assert.match(text, /providerId "active" \(ActiveAI, active\): active-2, active-1/);
  assert.match(text, /coding profile: providerId "active", model "active-2"/);
  assert.match(formatTeamModels({ providers: [] }).text, /no models/);
  assert.equal(TEAM_MAX_AGENTS, 100);
  assert.ok(TEAM_MAX_PARALLEL >= 1);
});

test("dynamic plan parsing reads hired agents, models, jobs and fire list", () => {
  const plan = parsePlan(
    JSON.stringify({
      plan: "Build a small team",
      hire: [
        { id: "Rita", name: "Rita", title: "Researcher", skill: "research", providerId: "think", model: "think-1", job: "Find facts" },
        { name: "Rita", title: "Coder", skill: "developer", providerId: "code", model: "code-1", job: "Write code" },
        { id: "judge", name: "Badge", title: "Helper", skill: "general" },
      ],
      fire: ["old-agent", "Old Agent"],
    }),
  );
  assert.equal(plan.ok, true);
  assert.equal(plan.dynamic, true);
  assert.equal(plan.hire.length, 3);
  assert.equal(plan.hire[0].id, "rita");
  assert.equal(plan.hire[0].skill, "research");
  assert.equal(plan.hire[1].id, "rita-2");
  assert.equal(plan.hire[1].skill, "coding", "skill aliases map to the known skills");
  assert.equal(plan.hire[2].id, "judge-2", "fixed ids are never used for hired agents");
  assert.deepEqual(plan.fire, ["old-agent"]);
  assert.deepEqual(plan.jobs.map((j) => j.agent), ["rita", "rita-2"], "only hired agents with a job get a job entry");
  assert.equal(plan.jobs[0].job, "Find facts");
});

test("plan and review messages read clearly", () => {
  assert.match(formatPlanMessage("The plan", [{ agent: "coder", job: "Write code" }]), /@Coder: Write code/);
  const review = formatReviewMessage({ verdict: "revise", score: 4, summary: "Missing a part", issues: ["Add tests"], sendBackTo: ["coder"] });
  assert.match(review, /NEEDS CHANGES \(4\/10\)/);
  assert.match(review, /1\. Add tests/);
  assert.match(review, /Back to: @Coder/);
  assert.equal(formatReviewMessage({ verdict: "pass", score: 9, summary: "Good", issues: [], sendBackTo: [] }), "PASS (9/10)\nGood");
});

// Fake model: replies by system prompt marker and records every call.
function makeFake({ plan, worker, judge, final, failOn, regroup, agentWorker } = {}) {
  const calls = [];
  const callModel = async (provider, opts) => {
    const sys = opts.system || "";
    let role = "unknown";
    if (sys.includes("Reorganize the team")) role = "regroup";
    else if (sys.includes("Return ONLY one JSON object") && sys.includes("Orchestrator (team leader)")) role = "plan";
    else if (sys.includes('"verdict"')) role = "judge";
    else if (sys.includes("final answer for the user")) role = "final";
    else if (sys.includes("You are the Thinker")) role = "thinker";
    else if (sys.includes("You are the Coder")) role = "coder";
    else if (sys.includes("You are the Maker")) role = "maker";
    else if (/^You are ([^,]+), the /.test(sys)) role = "agent";
    calls.push({ role, providerId: provider.id, model: opts.model, prompt: opts.messages?.[0]?.content || "", system: sys });
    if (typeof failOn === "function" && failOn(role, calls.length)) throw new Error(`boom-${role}`);
    if (role === "plan") return { content: typeof plan === "function" ? plan(calls.length) : plan ?? '{"plan":"Split it","jobs":[{"agent":"thinker","job":"Think"},{"agent":"coder","job":"Code"}]}' };
    if (role === "regroup") return { content: typeof regroup === "function" ? regroup(calls.length) : regroup ?? '{"plan":"Keep going","hire":[],"fire":[],"jobs":[]}' };
    if (role === "judge") return { content: typeof judge === "function" ? judge(calls.length) : judge ?? '{"verdict":"pass","score":9,"summary":"Good work","issues":[],"sendBackTo":[]}' };
    if (role === "final") return { content: typeof final === "function" ? final(calls.length) : final ?? "FINAL ANSWER" };
    if (role === "agent") return { content: typeof agentWorker === "function" ? agentWorker(role, calls.length, sys) : agentWorker ?? "agent work" };
    return { content: typeof worker === "function" ? worker(role, calls.length, sys) : worker ?? `${role} work` };
  };
  return { callModel, calls };
}

test("team loop: plan, parallel work, judge pass, final answer", async () => {
  const { callModel, calls } = makeFake();
  const updates = [];
  const state = await runTeam({ task: "Build a page", config, callModel, onUpdate: (s) => updates.push(JSON.parse(JSON.stringify(s))), now: () => 10 });
  assert.equal(state.status, "done");
  assert.deepEqual(state.messages.map((m) => m.kind), ["user", "plan", "work", "work", "review", "summary"]);
  assert.deepEqual(state.messages.slice(2, 4).map((m) => m.from), ["thinker", "coder"]);
  assert.equal(state.messages[5].text, "FINAL ANSWER");
  assert.equal(state.messages[0].text, "Build a page");
  assert.match(state.messages[2].model, /ThinkCo · think-1/);
  assert.match(state.messages[3].model, /CodeCo · code-1/);
  assert.equal(state.round, 1);
  assert.equal(calls.filter((c) => c.role === "coder")[0].providerId, "code");
  assert.equal(calls.filter((c) => c.role === "thinker")[0].providerId, "think");
  assert.equal(calls.filter((c) => c.role === "judge")[0].providerId, "think");
  assert.equal(calls.filter((c) => c.role === "maker").length, 0, "maker is not called when the plan gives it no job");
  assert.ok(updates.length >= 5, "state is saved during the run");
  // Worker prompt includes the shared chat so agents see each other.
  const coderPrompt = calls.find((c) => c.role === "coder").prompt;
  assert.match(coderPrompt, /User task:\nBuild a page/);
  assert.match(coderPrompt, /@Coder: Code/);
  assert.match(coderPrompt, /Orchestrator: Split it/);
});

test("team loop: the judge sends work back, the worker fixes it, then it passes", async () => {
  let judgeCalls = 0;
  const { callModel, calls } = makeFake({
    judge: () => {
      judgeCalls++;
      return judgeCalls === 1
        ? '{"verdict":"revise","score":5,"summary":"No code yet","issues":["Write the HTML"],"sendBackTo":["coder"]}'
        : '{"verdict":"pass","score":10,"summary":"Fixed","issues":[],"sendBackTo":[]}';
    },
    worker: (role) => `${role} output`,
  });
  const state = await runTeam({ task: "Build a page", config, callModel, now: () => 20 });
  assert.equal(state.status, "done");
  assert.equal(state.round, 2);
  assert.equal(calls.filter((c) => c.role === "thinker").length, 1, "thinker is not asked again");
  const coderCalls = calls.filter((c) => c.role === "coder");
  assert.equal(coderCalls.length, 2);
  assert.match(coderCalls[1].prompt, /The Judge sent work back with this feedback/);
  assert.match(coderCalls[1].prompt, /Write the HTML/);
  assert.equal(calls.filter((c) => c.role === "judge").length, 2);
  const reviews = state.messages.filter((m) => m.kind === "review");
  assert.equal(reviews.length, 2);
  assert.match(reviews[0].text, /NEEDS CHANGES \(5\/10\)/);
  assert.match(reviews[0].text, /Back to: @Coder/);
  assert.match(reviews[1].text, /PASS \(10\/10\)/);
  assert.equal(state.messages.filter((m) => m.kind === "summary").length, 1);
});

test("team loop: stops at the round limit and still gives a final answer", async () => {
  const { callModel, calls } = makeFake({
    plan: '{"plan":"All hands","jobs":[{"agent":"maker","job":"Write copy"}]}',
    worker: () => "draft copy",
    judge: '{"verdict":"revise","score":3,"summary":"Still wrong","issues":["More detail"],"sendBackTo":[]}',
  });
  const state = await runTeam({ task: "Write copy", config, callModel, now: () => 30, maxRounds: 2 });
  assert.equal(state.status, "done");
  assert.equal(state.round, 2);
  assert.equal(calls.filter((c) => c.role === "maker").length, 2, "empty sendBackTo sends it back to the working agents");
  assert.equal(calls.filter((c) => c.role === "judge").length, 2);
  assert.equal(state.maxRounds, 2);
  assert.equal(state.messages.at(-1).kind, "summary");
});

test("team loop: a bad plan still starts all three workers", async () => {
  const { callModel, calls } = makeFake({ plan: "I cannot plan this", worker: (role) => `${role} done` });
  const state = await runTeam({ task: "Do everything", config, callModel, now: () => 40 });
  assert.equal(state.status, "done");
  assert.deepEqual(calls.filter((c) => ["thinker", "coder", "maker"].includes(c.role)).map((c) => c.role).sort(), ["coder", "maker", "thinker"]);
  assert.equal(state.messages.filter((m) => m.kind === "work").length, 3);
});

test("team loop: an unclear judge verdict sends the work back, not straight to pass", async () => {
  const { callModel, calls } = makeFake({ plan: '{"plan":"p","jobs":[{"agent":"thinker","job":"t"}]}', worker: () => "answer", judge: "It is probably okay?" });
  const state = await runTeam({ task: "T", config, callModel, now: () => 50, maxRounds: 2 });
  assert.equal(state.status, "done");
  assert.equal(calls.filter((c) => c.role === "judge").length, 2);
  assert.match(state.messages.find((m) => m.kind === "review").text, /NEEDS CHANGES/);
});

test("team loop: worker errors are shown and failures end with a clear error", async () => {
  const partial = makeFake({ failOn: (role) => role === "coder" });
  const s1 = await runTeam({ task: "T", config, callModel: partial.callModel, now: () => 60 });
  assert.equal(s1.status, "done");
  assert.ok(s1.messages.some((m) => m.from === "system" && /Coder could not answer: boom-coder/.test(m.text)));
  assert.equal(s1.messages.filter((m) => m.kind === "work").length, 1, "the failed worker leaves no empty placeholder");
  assert.deepEqual(s1.messages.filter((m) => m.kind === "work").map((m) => m.text), ["thinker work"]);
  const allFail = makeFake({ failOn: (role) => ["thinker", "coder", "maker"].includes(role) });
  const s2 = await runTeam({ task: "T", config, callModel: allFail.callModel, now: () => 70 });
  assert.equal(s2.status, "error");
  assert.match(s2.error, /No agent could answer/);
  assert.equal(s2.messages.filter((m) => m.kind === "work").length, 0, "failed workers leave no work messages behind");
  const noModel = makeFake();
  const s3 = await runTeam({ task: "T", config: { providers: [] }, callModel: noModel.callModel, now: () => 80 });
  assert.equal(s3.status, "error");
  assert.match(s3.error, /Add a model provider/);
});

test("team loop: Stop ends the run and keeps the chat", async () => {
  const controller = new AbortController();
  const { callModel, calls } = makeFake({
    plan: () => {
      controller.abort();
      return '{"plan":"p","jobs":[{"agent":"thinker","job":"t"}]}';
    },
  });
  const state = await runTeam({ task: "T", config, callModel, signal: controller.signal, now: () => 90 });
  assert.equal(state.status, "stopped");
  assert.equal(calls.filter((c) => ["thinker", "coder", "maker", "judge"].includes(c.role)).length, 0);
  assert.ok(state.messages.some((m) => m.kind === "system" && /Team stopped/.test(m.text)));
  assert.equal(state.finishedAt, 90);
});

test("team loop: a greeting gets one direct answer with no workers or Judge", async () => {
  const { callModel, calls } = makeFake({ plan: '{"plan":"Answer directly","answer":"Hello team! What should we build?"}' });
  const state = await runTeam({ task: "hello team", config, callModel, now: () => 10 });
  assert.equal(state.status, "done");
  assert.equal(calls.length, 1, "one model call answers the greeting");
  assert.equal(calls[0].role, "plan");
  assert.deepEqual(state.messages.map((m) => m.kind), ["user", "summary"]);
  assert.equal(state.messages[1].text, "Hello team! What should we build?");
  assert.equal(state.agents.length, 0, "no agents are hired for a greeting");
});

test("team loop: worker and final text stream into the chat while the model writes", async () => {
  const base = makeFake({
    plan: '{"plan":"p","jobs":[{"agent":"thinker","job":"t"},{"agent":"coder","job":"c"}]}',
    worker: () => "Thinker final reply",
    judge: '{"verdict":"pass","score":9,"summary":"Good"}',
    final: () => "Final answer text",
  });
  const updates = [];
  const streamed = [];
  const callModel = async (provider, opts) => {
    const sys = opts.system || "";
    const isWorker = sys.includes("You are the Thinker");
    const isFinal = sys.includes("final answer for the user");
    if ((isWorker || isFinal) && typeof opts.onDelta === "function") {
      streamed.push(isWorker ? "worker" : "final");
      await new Promise((r) => setTimeout(r, 20)); // first-token wait: the empty bubble is saved first
      opts.onDelta("part one ");
      await new Promise((r) => setTimeout(r, 350));
      opts.onDelta("part two");
    }
    return base.callModel(provider, opts);
  };
  const state = await runTeam({ task: "T", config, callModel, onUpdate: (s) => updates.push(JSON.parse(JSON.stringify(s))), now: () => 25 });
  assert.equal(state.status, "done");
  assert.deepEqual(streamed, ["worker", "final"]);
  assert.ok(
    updates.some((s) => s.messages.some((m) => m.kind === "work" && m.text.trim() === "part one")),
    "partial worker text is saved while the model writes",
  );
  assert.ok(
    updates.some((s) => s.messages.some((m) => m.kind === "work" && m.live === true && m.text === "")),
    "an empty bubble is saved first so the page shows who is writing",
  );
  assert.equal(state.messages.find((m) => m.kind === "work").text, "Thinker final reply");
  assert.equal(state.messages.find((m) => m.kind === "summary").text, "Final answer text");
  assert.equal(state.messages.some((m) => m.live), false, "finished messages are not marked live");
});

test("team roles use the active model first, then the local free router", () => {
  const router = {
    id: "builtin-free-router",
    name: "Trust5 Built-in AI (Free-LLM Router)",
    catalogId: "free-llm-router",
    type: "openai",
    baseUrl: "http://127.0.0.1:4000/v1",
    model: "auto",
    enabled: true,
  };
  const withRouter = { ...config, providers: [...providers, router] };
  // A set Research or Coding profile still wins.
  assert.equal(pickTeamRoute("orchestrator", withRouter).providerId, "think");
  assert.equal(pickTeamRoute("judge", withRouter).providerId, "think");
  assert.equal(pickTeamRoute("coder", withRouter).providerId, "code", "a Coding profile still wins");
  assert.equal(pickTeamRoute("thinker", withRouter).providerId, "think", "a Research profile still wins");
  assert.equal(pickTeamRoute("maker", withRouter).providerId, "active", "Maker has no profile, so it uses the active model");
  assert.equal(pickTeamRoute("maker", withRouter).model, "active-1", "the active model is faster than always auto");
  // With no profiles set, every role uses the active provider first.
  const noProfiles = { ...withRouter, agentProfiles: {} };
  for (const id of ["orchestrator", "thinker", "coder", "maker", "judge"]) {
    assert.equal(pickTeamRoute(id, noProfiles).providerId, "active", `${id} uses the active provider`);
    assert.equal(pickTeamRoute(id, noProfiles).model, "active-1");
  }
  // The router is used when it is the active provider.
  const activeRouter = {
    providers: [router],
    activeProviderId: "builtin-free-router",
    activeModel: "auto:coding",
    agentProfiles: {},
  };
  assert.equal(pickTeamRoute("maker", activeRouter).providerId, "builtin-free-router");
  assert.equal(pickTeamRoute("maker", activeRouter).model, "auto:coding");
  // Without an active provider the free router serves every role.
  const routerOnly = { providers: [router], agentProfiles: {} };
  for (const id of ["orchestrator", "thinker", "coder", "maker", "judge"]) {
    assert.equal(pickTeamRoute(id, routerOnly).providerId, "builtin-free-router", `${id} uses the free router`);
    assert.equal(pickTeamRoute(id, routerOnly).model, "auto");
  }
  const off = { ...withRouter, providers: withRouter.providers.map((p) => (p.id === "builtin-free-router" ? { ...p, enabled: false } : p)) };
  assert.equal(pickTeamRoute("maker", off).providerId, "active");
});

test("dynamic team: the Orchestrator hires agents on different models, they work, judge passes", async () => {
  const plan = JSON.stringify({
    plan: "Small team for a page.",
    hire: [
      { id: "researcher", name: "Rita", title: "Researcher", skill: "research", providerId: "think", model: "think-1", job: "Find the facts" },
      { id: "codey", name: "Codey", title: "Coder", skill: "coding", providerId: "code", model: "code-1", job: "Write the HTML" },
    ],
  });
  const { callModel, calls } = makeFake({
    plan,
    agentWorker: (role, n, sys) => (/You are Rita/i.test(sys) ? "RITA: facts" : "CODEY: html"),
  });
  const state = await runTeam({ task: "Build a page", config, callModel, now: () => 100 });
  assert.equal(state.status, "done");
  assert.deepEqual(
    state.agents.map((a) => ({ id: a.id, provider: a.providerId, model: a.model, status: a.status })),
    [
      { id: "researcher", provider: "think", model: "think-1", status: "active" },
      { id: "codey", provider: "code", model: "code-1", status: "active" },
    ],
  );
  const kinds = state.messages.map((m) => m.kind);
  assert.equal(kinds[0], "user");
  assert.equal(kinds.filter((k) => k === "hire").length, 2);
  assert.equal(kinds.filter((k) => k === "plan").length, 1);
  assert.equal(kinds.filter((k) => k === "work").length, 2);
  assert.equal(kinds.filter((k) => k === "review").length, 1);
  assert.equal(kinds.at(-1), "summary");
  const ritaCall = calls.find((c) => /You are Rita/i.test(c.system));
  const codeyCall = calls.find((c) => /You are Codey/i.test(c.system));
  assert.equal(ritaCall.providerId, "think");
  assert.equal(ritaCall.model, "think-1");
  assert.equal(codeyCall.providerId, "code");
  assert.equal(codeyCall.model, "code-1");
  assert.equal(state.messages.find((m) => m.from === "researcher").name, "Rita");
  assert.match(state.messages.find((m) => m.kind === "hire").text, /Hired Rita — Researcher/);
  // The Orchestrator prompt shows the models the user set up and no keys.
  const planCall = calls.find((c) => c.role === "plan");
  assert.match(planCall.system, /providerId "active" \(ActiveAI, active\): active-1/);
  assert.match(planCall.system, /providerId "think" \(ThinkCo\): think-1/);
  assert.match(planCall.system, /providerId "code" \(CodeCo\): code-1/);
  assert.doesNotMatch(planCall.system, /apiKey/);
});

test("dynamic team: the Orchestrator removes an agent and hires another after a failed check", async () => {
  let judgeCalls = 0;
  const plan = JSON.stringify({
    plan: "One writer.",
    hire: [{ id: "wren", name: "Wren", title: "Writer", skill: "writing", providerId: "think", model: "think-1", job: "Write copy" }],
  });
  const regroup = JSON.stringify({
    plan: "Swap Wren for an editor.",
    hire: [{ id: "ed", name: "Ed", title: "Editor", skill: "writing", providerId: "code", model: "code-1", job: "Polish the copy" }],
    fire: ["wren"],
    jobs: [{ agent: "ed", job: "Polish the copy" }],
  });
  const { callModel, calls } = makeFake({
    plan,
    regroup,
    agentWorker: (role, n, sys) => (/You are Ed/i.test(sys) ? "ED: polished" : "WREN: draft"),
    judge: () => {
      judgeCalls++;
      return judgeCalls === 1
        ? '{"verdict":"revise","score":4,"summary":"Rough copy","issues":["Polish it"],"sendBackTo":["wren"]}'
        : '{"verdict":"pass","score":9,"summary":"Good","issues":[],"sendBackTo":[]}';
    },
  });
  const state = await runTeam({ task: "Write copy", config, callModel, now: () => 200, maxRounds: 3 });
  assert.equal(state.status, "done");
  assert.equal(state.round, 2);
  assert.equal(state.agents.length, 2);
  const wren = state.agents.find((a) => a.id === "wren");
  const ed = state.agents.find((a) => a.id === "ed");
  assert.equal(wren.status, "removed");
  assert.equal(wren.removedAt, 200);
  assert.equal(ed.status, "active");
  assert.equal(ed.providerId, "code");
  assert.equal(ed.model, "code-1");
  assert.equal(calls.filter((c) => c.role === "regroup").length, 1);
  const regroupCall = calls.find((c) => c.role === "regroup");
  assert.match(regroupCall.prompt, /Rough copy/);
  assert.match(regroupCall.system, /wren: Wren \(Writer\)/);
  assert.equal(calls.filter((c) => /You are Wren/i.test(c.system)).length, 1, "Wren works only in round 1");
  assert.equal(calls.filter((c) => /You are Ed/i.test(c.system)).length, 1, "Ed works in round 2");
  const kinds = state.messages.map((m) => m.kind);
  assert.equal(kinds.filter((k) => k === "fire").length, 1);
  assert.equal(kinds.filter((k) => k === "hire").length, 2);
  assert.equal(kinds.filter((k) => k === "review").length, 2);
  assert.match(state.messages.find((m) => m.kind === "fire").text, /Removed Wren/);
  assert.equal(state.messages.at(-1).kind, "summary");
});

test("dynamic team: the team size is capped and a missing model falls back by skill", async () => {
  const hires = Array.from({ length: 5 }, (_, i) => ({
    id: `a${i + 1}`,
    name: `Agent ${i + 1}`,
    title: "Worker",
    skill: "coding",
    providerId: "missing",
    model: "bad",
    job: `Job ${i + 1}`,
  }));
  const { callModel, calls } = makeFake({ plan: JSON.stringify({ plan: "Big team", hire: hires }), agentWorker: "work done" });
  const state = await runTeam({ task: "Big work", config, callModel, now: () => 300, maxAgents: 3 });
  assert.equal(state.status, "done");
  assert.equal(state.agents.length, 3);
  assert.equal(
    state.agents.every((a) => a.providerId === "code" && a.model === "code-1"),
    true,
    "missing model falls back to the coding profile",
  );
  assert.equal(calls.filter((c) => c.role === "agent").length, 3);
  assert.ok(state.messages.some((m) => m.kind === "system" && /capped at 3 agents/.test(m.text)));
});

test("dynamic team: a generic router auto pick uses the active model instead", async () => {
  const router = {
    id: "builtin-free-router",
    name: "Trust5 Built-in AI (Free-LLM Router)",
    catalogId: "free-llm-router",
    type: "openai",
    baseUrl: "http://127.0.0.1:4000/v1",
    model: "auto",
    enabled: true,
  };
  const withRouter = { ...config, providers: [...providers, router] };
  const plan = JSON.stringify({
    plan: "One helper.",
    hire: [{ id: "alex", name: "Alex", title: "Helper", skill: "general", providerId: "builtin-free-router", model: "auto", job: "Say hi" }],
  });
  const { callModel, calls } = makeFake({ plan, agentWorker: "Hello!", judge: '{"verdict":"pass","score":9,"summary":"ok"}', final: "Final" });
  const state = await runTeam({ task: "Build a page", config: withRouter, callModel, now: () => 310 });
  assert.equal(state.status, "done");
  const alex = state.agents.find((a) => a.id === "alex");
  assert.equal(alex.providerId, "active", "generic router auto is replaced by the active provider");
  assert.equal(alex.model, "active-1");
  assert.equal(calls.find((c) => /You are Alex/i.test(c.system)).providerId, "active");
  // When the router is the active provider, its auto model stays.
  const activeRouter = { ...withRouter, activeProviderId: "builtin-free-router", activeModel: "auto", agentProfiles: {} };
  const second = makeFake({ plan, agentWorker: "Hello!", judge: '{"verdict":"pass","score":9,"summary":"ok"}', final: "Final" });
  const s2 = await runTeam({ task: "Build a page", config: activeRouter, callModel: second.callModel, now: () => 320 });
  assert.equal(s2.agents.find((a) => a.id === "alex").providerId, "builtin-free-router");
});

test("dynamic team: any router pick uses the active model and the router is not in the plan prompt", async () => {
  const rawRouterModels = Array.from({ length: 60 }, (_, i) => `vendor/model-${i + 1}`);
  const router = {
    id: "builtin-free-router",
    name: "Trust5 Built-in AI (Free-LLM Router)",
    catalogId: "free-llm-router",
    type: "openai",
    baseUrl: "http://127.0.0.1:4000/v1",
    apiKey: "router-secret",
    model: "auto",
    models: ["auto", "auto:fast", "auto:coding", "auto:smart", ...rawRouterModels],
    enabled: true,
  };
  const withRouter = { ...config, providers: [...providers, router] };
  // A non-router active provider: the Orchestrator does not see the router at all.
  const prompt = formatTeamModels(withRouter).text;
  assert.match(prompt, /providerId "active" \(ActiveAI, active\)/);
  assert.doesNotMatch(prompt, /builtin-free-router/, "the slow router is left out while another provider is active");
  assert.doesNotMatch(prompt, /vendor\/model-1/);
  assert.equal(JSON.stringify(formatTeamModels(withRouter).catalog).includes("router-secret"), false);
  // Even an old or creative plan that names the router with another model
  // (auto:smart, auto:fast or a raw model) uses the active model instead.
  for (const model of ["auto", "auto:smart", "auto:fast", "vendor/model-1"]) {
    const plan = JSON.stringify({
      plan: "One helper.",
      hire: [{ id: "alex", name: "Alex", title: "Helper", skill: "general", providerId: "builtin-free-router", model, job: "Say hi" }],
    });
    const { callModel, calls } = makeFake({ plan, agentWorker: "Hello!", judge: '{"verdict":"pass","score":9,"summary":"ok"}', final: "Final" });
    const state = await runTeam({ task: "Say hi", config: withRouter, callModel, now: () => 311 });
    assert.equal(state.status, "done");
    const alex = state.agents.find((a) => a.id === "alex");
    assert.equal(alex.providerId, "active", `router model ${model} is replaced by the active provider`);
    assert.equal(alex.model, "active-1");
    assert.equal(calls.find((c) => /You are Alex/i.test(c.system)).providerId, "active");
  }
  // When the router is the active provider, only its auto modes are listed so
  // the plan prompt is short and the Orchestrator does not pick a raw model.
  const activeRouter = { ...withRouter, activeProviderId: "builtin-free-router", activeModel: "auto:fast", agentProfiles: {} };
  const routerPrompt = formatTeamModels(activeRouter).text;
  assert.match(routerPrompt, /providerId "builtin-free-router" \(Trust5 Built-in AI \(Free-LLM Router\), active\): auto:fast, auto, auto:coding, auto:smart/);
  assert.doesNotMatch(routerPrompt, /vendor\/model-1/, "raw router backends are not listed in the plan prompt");
});

test("dynamic team: one agent and a pass skip the final rewrite", async () => {
  const plan = JSON.stringify({
    plan: "One helper.",
    hire: [{ id: "alex", name: "Alex", title: "Helper", skill: "general", providerId: "active", model: "active-1", job: "Answer" }],
  });
  const { callModel, calls } = makeFake({ plan, agentWorker: "Alex finished answer.", judge: '{"verdict":"pass","score":9,"summary":"ok"}', final: "Final rewrite" });
  const state = await runTeam({ task: "Simple task", config, callModel, now: () => 330 });
  assert.equal(state.status, "done");
  assert.equal(calls.filter((c) => c.role === "final").length, 0, "no extra final model call for one passed agent");
  const summary = state.messages.filter((m) => m.kind === "summary");
  assert.equal(summary.length, 1);
  assert.equal(summary[0].text, "Alex finished answer.");
  assert.match(summary[0].model, /ActiveAI · active-1/);
  // More than one agent still gets the Orchestrator's final answer.
  const two = makeFake({
    plan: JSON.stringify({
      plan: "Two agents.",
      hire: [
        { id: "a1", name: "A1", title: "Writer", skill: "writing", providerId: "active", model: "active-1", job: "One" },
        { id: "a2", name: "A2", title: "Checker", skill: "review", providerId: "active", model: "active-1", job: "Two" },
      ],
    }),
    agentWorker: "part",
    judge: '{"verdict":"pass","score":9,"summary":"ok"}',
    final: "Combined final",
  });
  const s2 = await runTeam({ task: "Two parts", config, callModel: two.callModel, now: () => 331 });
  assert.equal(two.calls.filter((c) => c.role === "final").length, 1);
  assert.equal(s2.messages.filter((m) => m.kind === "summary").at(-1).text, "Combined final");
  // A revise verdict still gets a final answer even with one agent.
  const three = makeFake({
    plan,
    agentWorker: "draft",
    judge: '{"verdict":"revise","score":5,"summary":"Needs work","issues":["Fix"],"sendBackTo":["alex"]}',
    final: "Final after revise",
  });
  const s3 = await runTeam({ task: "Simple task", config, callModel: three.callModel, now: () => 332, maxRounds: 1 });
  assert.equal(three.calls.filter((c) => c.role === "final").length, 1);
  assert.equal(s3.messages.filter((m) => m.kind === "summary").at(-1).text, "Final after revise");
});

test("dynamic team: saved state keeps hired agents and removed agents", () => {
  const state = normalizeTeamState({
    task: "T",
    status: "done",
    agents: [
      { id: "rita", name: "Rita", title: "Researcher", skill: "research", providerId: "think", model: "think-1", status: "working" },
      { id: "wren", name: "Wren", title: "Writer", skill: "writing", status: "removed", removedAt: 9 },
      "junk",
    ],
    messages: [{ from: "rita", kind: "work", text: "done" }],
  });
  assert.equal(state.agents.length, 2);
  assert.equal(state.agents[0].status, "active");
  assert.equal(state.agents[1].status, "removed");
  assert.equal(state.agents[1].removedAt, 9);
  assert.equal(state.messages[0].name, "Rita", "a message from a hired agent shows the agent name");
  assert.equal(state.messages[0].kind, "work");
});

test("team loop: a busy provider fails over to another configured model", async () => {
  const base = makeFake({
    plan: '{"plan":"p","jobs":[{"agent":"thinker","job":"t"},{"agent":"maker","job":"m"}]}',
    worker: () => "answer",
    judge: '{"verdict":"pass","score":9,"summary":"Good"}',
    final: () => "FINAL",
  });
  const seen = [];
  const callModel = async (provider, opts) => {
    seen.push(provider.id);
    if (provider.id === "think") {
      const err = new Error("quota exceeded");
      err.status = 429;
      throw err;
    }
    return base.callModel(provider, opts);
  };
  const state = await runTeam({ task: "T", config, callModel, now: () => 35 });
  assert.equal(state.status, "done");
  assert.ok(seen.includes("think"), "the configured profile model is tried first");
  assert.ok(seen.some((id) => id !== "think"), "another configured provider answers after the quota error");
  assert.equal(state.messages.at(-1).text, "FINAL");
});

test("team messages reach the worker and the scanner keeps the chat open", () => {
  const worker = readFileSync("src/background/service-worker.js", "utf8");
  const start = worker.indexOf("case MSG.STANDING_RULES_LIST:");
  const end = worker.indexOf("handleFeatureMessage(msg)", start);
  assert.ok(start > 0 && end > start);
  const block = worker.slice(start, end);
  for (const name of ["TEAM_GET_STATE", "TEAM_START", "TEAM_STOP", "TEAM_CLEAR", "TEAM_OPENBOT_CONNECT"]) {
    assert.match(block, new RegExp(`case MSG\\.${name}:`), `${name} is in the worker message switch`);
  }
  assert.match(worker, /import \{[^}]*\bcallModel\b[^}]*\} from "\.\/providers\.js";/, "the worker imports callModel for the team runner");
  const startFn = worker.slice(worker.indexOf("async function startTeamTask("), worker.indexOf("function stopTeamTask("));
  assert.match(startFn, /\bcallModel,/, "startTeamTask passes callModel to runTeam");
  const js = readFileSync("src/sidepanel/sidepanel.js", "utf8");
  assert.match(js, /els\.railScan\?\.addEventListener\("click", \(\) => openScanPage\(\)/);
  assert.match(js, /els\.railTeam\?\.addEventListener\("click", \(\) => toggleTeamWorkspace\(\)/);
  assert.match(js, /els\.railSettings\?\.addEventListener\("click", \(\) => toggleSettingsTab\(\)/);
  assert.match(js, /els\.railRouter\?\.addEventListener\("click", \(\) => toggleRouterDashboard\(\)/);
  const scanFn = js.slice(js.indexOf("async function openScanPage()"), js.indexOf("function openScannerSettings()"));
  assert.match(scanFn, /options\.html/);
  assert.match(scanFn, /#sec-scanner/);
  assert.match(scanFn, /chrome\.tabs\.create/);
  assert.match(scanFn, /closeRailTool\("scan", scanner\)/, "a second click closes the scanner tab");
  assert.match(scanFn, /tabHashOf\(t\) === "#sec-scanner"/, "only the scanner tab closes on a second scanner click");
  assert.match(scanFn, /chrome\.tabs\.update/, "a Settings tab on another section moves to the scanner");
  assert.doesNotMatch(scanFn, /els\.scanPage\.hidden = false/, "the scanner never covers the chat");
  const closeFn = js.slice(js.indexOf("async function closeRailTool("), js.indexOf("function hideOverlayPages()"));
  assert.match(closeFn, /chrome\.tabs\.remove\(hit\.id\)/, "closing a rail tool removes that tool tab");
  assert.match(closeFn, /returnToRailOrigin\(tool, windowId\)/, "closing a rail tool returns to the web page the user was on");
  const originFn = js.slice(js.indexOf("async function returnToRailOrigin("), js.indexOf("async function landOnUserPage("));
  assert.match(originFn, /chrome\.tabs\.update\(tab\.id, \{ active: true \}\)/, "the web page tab becomes active again");
  const removedFn = js.slice(js.indexOf("function railOnRemoved("), js.indexOf("async function seedRailTracking("));
  assert.match(removedFn, /returnToRailOrigin\(tool, windowId\)/, "a tool tab closed by the user also returns to the page");
  const css = readFileSync("src/team/team.css", "utf8");
  assert.match(css, /--t5-paper: #f5faf7;/);
});
