/**
 * Trust5 Swarm engine - genuine multi-agent orchestration.
 *
 * Flow:
 *   1. Manager plans the work (or a deterministic fallback plan is used).
 *   2. Specialists run in parallel (bounded concurrency) with a shared context.
 *   3. Agent-to-agent communication: each specialist sees the outputs produced
 *      so far through a shared workspace digest.
 *   4. A reviewer critiques the work; flagged specialists revise (bounded rounds).
 *   5. Results are consolidated into a single final answer.
 *
 * The engine is dependency-light and testable: `complete` is injectable and
 * `dryRun` uses built-in deterministic mock completions, so the orchestration
 * can be exercised without any network or API keys.
 */

import {
    normalizeSpecialistIds,
    buildSharedContext,
    buildSwarmPlan,
    parseManagerPlan,
    buildAgentPrompt,
    digestAgentOutputs,
    consolidateResults,
    resolveConflicts,
    estimateTokens,
    getSpecialist,
} from "./swarmUtils.cjs";

const MANAGER_PLAN_INSTRUCTION =
    "Plan this goal for the swarm. Return only lines, one per subtask, formatted as " +
    "`specialistId: subtask description`. Allowed specialist ids: manager, research, coding, planning, review, testing, seo. " +
    "Cover the key needed work. Do not include commentary.";

async function runWithConcurrency(items, limit, worker) {
    const results = new Array(items.length);
    let index = 0;
    const runners = [];
    const nthreads = Math.max(1, Math.min(limit, items.length));
    for (let n = 0; n < nthreads; n += 1) {
        runners.push((async () => {
            while (true) {
                const i = index;
                index += 1;
                if (i >= items.length) return;
                results[i] = await worker(items[i], i);
            }
        })());
    }
    await Promise.all(runners);
    return results;
}

function createMockComplete() {
    // Deterministic completions for dry-run/tests. Content is derived from the
    // specialist id so tests can prove each agent actually ran and saw context.
    return async ({ specialistId, subtask, round = 1 }) => {
        const base = {
            manager: "Coordination complete.",
            research: "Research findings for: " + (subtask?.prompt || "") + " Key points, evidence and uncertainties are summarized here.",
            coding: "Implementation for: " + (subtask?.prompt || "") + " (file paths, code and run instructions).",
            planning: "Plan for: " + (subtask?.prompt || "") + " with milestones, dependencies and risks.",
            review: "Review of the swarm work. No material issues." + (round > 1 ? " Revisions addressed." : ""),
            testing: "Verification plan for: " + (subtask?.prompt || "") + " with tests, commands and acceptance criteria.",
            seo: "SEO/context notes for: " + (subtask?.prompt || ""),
        }[specialistId] || ("Output from " + specialistId + ": " + (subtask?.prompt || ""));
        return round > 1 ? base + " (revised)" : base;
    };
}

/**
 * Run a swarm.
 * @param {Object} opts
 * @param {string} opts.goal
 * @param {string[]} [opts.specialistIds]
 * @param {string} [opts.projectContext]
 * @param {string} [opts.systemPrompt]
 * @param {boolean} [opts.dryRun] - use mock completions, no network
 * @param {number} [opts.concurrency] - max parallel specialists (default 3)
 * @param {number} [opts.maxRevisions] - max revision rounds after review (default 1)
 * @param {Function} opts.complete - async ({messages, specialistId, subtask, round, sharedContext}) => string
 * @param {Function} [opts.onProgress] - (event) => void
 * @param {Object} [opts.usageTracker] - optional {record(entry)}
 * @returns {Promise<{final, agents, reviewOutput, resolution, usage, durationMs, dryRun}>}
 */
export async function runSwarm(options = {}) {
    const {
        goal,
        specialistIds,
        projectContext = "",
        systemPrompt = "",
        dryRun = false,
        concurrency = 3,
        maxRevisions = 1,
        complete = null,
        onProgress = () => {},
        usageTracker = null,
    } = options;

    if (!goal || !String(goal).trim()) throw new Error("A swarm needs a goal.");
    const ids = normalizeSpecialistIds(specialistIds);
    const runComplete = complete || (dryRun ? createMockComplete() : null);
    if (!runComplete && !dryRun) {
        throw new Error("No completion function provided and dryRun is false. Wire a model-backed completion or use dryRun.");
    }

    const started = Date.now();
    const sharedContext = buildSharedContext({ goal, projectContext, systemPrompt });
    const agents = []; // shared workspace (agent-to-agent state)
    const usage = { promptTokens: 0, completionTokens: 0, calls: 0, bySpecialist: {} };

    const emit = (event) => { try { onProgress(event); } catch (_) { /* ignore UI errors */ } };

    const recordUsage = (specialistId, promptText, completionText) => {
        if (!usageTracker) return;
        const entry = {
            specialistId,
            promptTokens: estimateTokens(promptText),
            completionTokens: estimateTokens(completionText),
            at: new Date().toISOString(),
        };
        entry.promptTokens = estimateTokens(promptText);
        entry.completionTokens = estimateTokens(completionText);
        usage.promptTokens += entry.promptTokens;
        usage.completionTokens += entry.completionTokens;
        usage.calls += 1;
        usage.bySpecialist[specialistId] = usage.bySpecialist[specialistId] || { promptTokens: 0, completionTokens: 0, calls: 0 };
        usage.bySpecialist[specialistId].promptTokens += entry.promptTokens;
        usage.bySpecialist[specialistId].completionTokens += entry.completionTokens;
        usage.bySpecialist[specialistId].calls += 1;
        try { usageTracker.record(entry); } catch (_) { /* ignore */ }
    };

    const callAgent = async ({ specialistId, subtask, round = 1 }) => {
        const specialist = { id: specialistId, name: specialistId };
        // Resolve display metadata from the utils via a lightweight lookup.
        const meta = getSpecialist(specialistId);
        if (meta) { specialist.name = meta.name; }
        const priorDigest = digestAgentOutputs(agents);
        const prompt = buildAgentPrompt({
            specialist: { instructions: (meta && meta.instructions) || "You are a Trust5 specialist." },
            subtask,
            sharedContext,
            priorDigest,
            round,
        });
        const messages = [
            { role: "system", content: prompt },
            { role: "user", content: "Subtask: " + (subtask?.prompt || "") + "\n\nGoal: " + goal },
        ];
        emit({ type: "agent-start", specialistId, specialistName: specialist.name, round });
        const promptText = prompt + "\n\nSubtask: " + (subtask?.prompt || "") + "\n\nGoal: " + goal;
        let output = "";
        try {
            output = await runComplete({ messages, specialistId, subtask, round, sharedContext });
            output = String(output || "");
        } catch (error) {
            output = "Agent '" + specialistId + "' failed: " + (error && error.message ? error.message : error);
            emit({ type: "agent-error", specialistId, error: output, round });
        }
        const record = {
            specialistId,
            specialistName: specialist.name,
            subtask: subtask?.prompt || "",
            output,
            status: output && !output.startsWith("Agent '") ? "done" : "error",
            round,
        };
        agents.push(record);
        recordUsage(specialistId, promptText, output);
        emit({ type: "agent-done", specialistId, specialistName: specialist.name, status: record.status, round, chars: output.length });
        return record;
    };

    emit({ type: "phase", phase: "plan" });

    // 1) Plan.
    let subtasks = [];
    const wantManager = ids.includes("manager");
    if (wantManager && !dryRun && runComplete) {
        try {
            const planPrompt = buildAgentPrompt({
                specialist: { instructions: MANAGER_PLAN_INSTRUCTION },
                subtask: { prompt: "Produce the execution plan." },
                sharedContext,
                priorDigest: "",
                round: 1,
            });
            const planText = await runComplete({
                messages: [
                    { role: "system", content: planPrompt },
                    { role: "user", content: "Goal: " + goal },
                ],
                specialistId: "manager",
                subtask: { prompt: "Produce the execution plan." },
                round: 1,
                sharedContext,
            });
            const parsed = parseManagerPlan(String(planText || ""), ids);
            if (parsed && parsed.length) subtasks = parsed;
        } catch (error) {
            emit({ type: "plan-warning", error: error && error.message ? error.message : String(error) });
        }
    }
    if (!subtasks.length) {
        subtasks = buildSwarmPlan({ goal, specialistIds: ids }).subtasks;
    }
    // Ensure every requested non-manager specialist has at least one subtask.
    const covered = new Set(subtasks.map((t) => t.specialistId));
    for (const id of ids) {
        if (id === "manager") continue;
        if (!covered.has(id)) {
            const fallback = buildSwarmPlan({ goal, specialistIds: [id] }).subtasks[0];
            if (fallback) subtasks.push(fallback);
        }
    }
    emit({ type: "plan", subtasks: subtasks.map((t) => ({ specialistId: t.specialistId, prompt: t.prompt })) });

    // 2) Execute specialists in parallel (bounded).
    emit({ type: "phase", phase: "execute" });
    await runWithConcurrency(subtasks, Math.max(1, Math.min(8, Number(concurrency) || 3)), async (subtask) => {
        await callAgent({ specialistId: subtask.specialistId, subtask, round: 1 });
    });

    // 3) Review.
    let reviewOutput = "";
    let resolution = { hasIssues: false, issues: [], needsRevision: [], clean: true };
    if (ids.includes("review")) {
        emit({ type: "phase", phase: "review" });
        const done = agents.filter((a) => a.status === "done");
        const reviewDigest = digestAgentOutputs(done);
        const reviewPrompt = buildAgentPrompt({
            specialist: { instructions: (getSpecialist("review") || { instructions: "Critique the work." }).instructions },
            subtask: { prompt: "Review the combined specialist work." },
            sharedContext,
            priorDigest: reviewDigest,
            round: 1,
        });
        try {
            reviewOutput = String((await runComplete({
                messages: [
                    { role: "system", content: reviewPrompt },
                    { role: "user", content: "Goal: " + goal + "\n\nWork to review:\n" + reviewDigest },
                ],
                specialistId: "review",
                subtask: { prompt: "Review the combined specialist work." },
                round: 1,
                sharedContext,
            })) || "");
        } catch (error) {
            reviewOutput = "Review failed: " + (error && error.message ? error.message : String(error));
        }
        recordUsage("review", reviewPrompt, reviewOutput);
        resolution = resolveConflicts({ agentOutputs: done, reviewOutput });
        emit({ type: "review", output: reviewOutput, hasIssues: resolution.hasIssues, needsRevision: resolution.needsRevision });
    }

    // 4) Revisions for flagged specialists (bounded).
    if (resolution.needsRevision && resolution.needsRevision.length && maxRevisions > 0) {
        emit({ type: "phase", phase: "revise" });
        const reviseTasks = subtasks
            .filter((t) => resolution.needsRevision.includes(t.specialistId))
            .map((t) => ({ ...t, revision: true }));
        if (reviseTasks.length) {
            await runWithConcurrency(reviseTasks, Math.max(1, Math.min(8, Number(concurrency) || 3)), async (subtask) => {
                // Append the reviewer critique to the agent-to-agent context.
                const priorDigest = digestAgentOutputs(agents) + "\n\nREVIEWER FEEDBACK:\n" + reviewOutput;
                const meta = getSpecialist(subtask.specialistId);
                const prompt = buildAgentPrompt({
                    specialist: { instructions: (meta && meta.instructions) || "You are a Trust5 specialist." },
                    subtask,
                    sharedContext,
                    priorDigest,
                    round: 2,
                });
                const messages = [
                    { role: "system", content: prompt },
                    { role: "user", content: "Subtask: " + subtask.prompt + "\n\nGoal: " + goal },
                ];
                emit({ type: "agent-start", specialistId: subtask.specialistId, round: 2, revision: true });
                let output = "";
                try { output = String((await runComplete({ messages, specialistId: subtask.specialistId, subtask, round: 2, sharedContext })) || ""); }
                catch (error) { output = "Revision failed: " + (error && error.message ? error.message : String(error)); }
                agents.push({
                    specialistId: subtask.specialistId,
                    specialistName: (meta && meta.name) || subtask.specialistId,
                    subtask: subtask.prompt + " (revised)",
                    output,
                    status: "done",
                    round: 2,
                });
                recordUsage(subtask.specialistId, prompt, output);
                emit({ type: "agent-done", specialistId: subtask.specialistId, round: 2, revision: true, status: "done", chars: output.length });
            });
        }
    }

    // 5) Consolidate.
    emit({ type: "phase", phase: "consolidate" });
    let final = consolidateResults({ goal, agentOutputs: agents, reviewOutput, resolution });
    if (!dryRun && runComplete && (ids.includes("manager") || ids.includes("review"))) {
        try {
            const synthId = ids.includes("manager") ? "manager" : "review";
            const meta = getSpecialist(synthId);
            const synthPrompt = buildAgentPrompt({
                specialist: { instructions: (meta && meta.instructions) || "Synthesize the final answer." },
                subtask: { prompt: "Synthesize the final consolidated answer for the user." },
                sharedContext,
                priorDigest: digestAgentOutputs(agents) + (reviewOutput ? "\n\nREVIEW:\n" + reviewOutput : ""),
                round: 1,
            });
            const synthesized = String((await runComplete({
                messages: [
                    { role: "system", content: synthPrompt },
                    { role: "user", content: "Goal: " + goal + "\n\nWork:\n" + digestAgentOutputs(agents) + (reviewOutput ? "\n\nREVIEW:\n" + reviewOutput : "") },
                ],
                specialistId: synthId,
                subtask: { prompt: "Synthesize the final answer." },
                round: 1,
                sharedContext,
            })) || "");
            if (synthesized && synthesized.trim()) final = synthesized;
        } catch (error) {
            emit({ type: "synth-warning", error: error && error.message ? error.message : String(error) });
        }
    }

    const durationMs = Date.now() - started;
    emit({ type: "done", final, durationMs, dryRun: !!dryRun });
    return { final, agents, reviewOutput, resolution, usage, durationMs, dryRun: !!dryRun };
}

export default runSwarm;