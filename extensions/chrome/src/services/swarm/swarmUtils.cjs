/**
 * Trust5 Swarm - pure orchestration helpers (no chrome/node runtime deps).
 * These are unit-tested with node --test.
 */

const SPECIALISTS = [
    {
        id: "manager",
        name: "Manager",
        title: "Orchestrator",
        icon: "🧠",
        defaultProvider: "",
        instructions: "You coordinate the swarm. Produce an execution plan as plain lines, each formatted as `specialistId: subtask`. Use only these specialist ids: manager, research, coding, planning, review, testing, seo. Keep subtasks small and concrete. Do not answer the user's goal yourself; only plan.",
    },
    {
        id: "research",
        name: "Research",
        title: "Research specialist",
        icon: "🔎",
        defaultProvider: "",
        instructions: "Investigate the goal: gather facts, options, evidence and uncertainties. Return a structured summary with key points, sources/assumptions and open questions.",
    },
    {
        id: "coding",
        name: "Coding",
        title: "Coding specialist",
        icon: "💻",
        defaultProvider: "",
        instructions: "Produce concrete code, diffs, configs or technical steps. Include file paths, language and how to run/test. Flag assumptions.",
    },
    {
        id: "planning",
        name: "Planning",
        title: "Planning specialist",
        icon: "🗺️",
        defaultProvider: "",
        instructions: "Turn the goal into an ordered, practical plan with milestones, dependencies, risks and estimated effort. Prefer verifiable steps.",
    },
    {
        id: "review",
        name: "Review",
        title: "Critical reviewer",
        icon: "🛡️",
        defaultProvider: "",
        instructions: "Critique the submitted work rigorously. Identify errors, gaps, conflicts and security/privacy risks. Return a list of issues, each tagged with the responsible specialist id, or state 'No material issues'.",
    },
    {
        id: "testing",
        name: "Testing",
        title: "Testing specialist",
        icon: "🧪",
        defaultProvider: "",
        instructions: "Define how to verify the work: tests, commands, acceptance criteria and edge cases. Be specific and runnable.",
    },
    {
        id: "seo",
        name: "SEO / Research",
        title: "SEO & research specialist",
        icon: "📈",
        defaultProvider: "",
        instructions: "For content/discovery goals, cover audience, keywords, structure, distribution and measurement. For non-content goals, provide relevant ecosystem/competitor context.",
    },
];

const SPECIALIST_MAP = Object.freeze(Object.fromEntries(SPECIALISTS.map((s) => [s.id, s])));

const DEFAULT_SWARM_SPECIALIST_IDS = ["manager", "research", "coding", "planning", "review", "testing", "seo"];

function getSpecialist(id) {
    return SPECIALIST_MAP[id] || null;
}

function normalizeSpecialistIds(ids) {
    const list = Array.isArray(ids) && ids.length ? ids : DEFAULT_SWARM_SPECIALIST_IDS;
    const seen = new Set();
    const out = [];
    for (const id of list) {
        if (SPECIALIST_MAP[id] && !seen.has(id)) {
            seen.add(id);
            out.push(id);
        }
    }
    // Always keep a manager and a reviewer if present in the requested set.
    return out;
}

function buildSharedContext({ goal, projectContext = "", extraContext = "", systemPrompt = "" }) {
    const parts = [];
    if (systemPrompt) parts.push("SYSTEM INSTRUCTIONS:\n" + systemPrompt);
    parts.push("USER GOAL:\n" + String(goal || "").trim());
    if (projectContext) parts.push("PROJECT CONTEXT:\n" + String(projectContext).trim());
    if (extraContext) parts.push("ADDITIONAL CONTEXT:\n" + String(extraContext).trim());
    return parts.join("\n\n");
}

/**
 * Deterministic fallback plan when the manager does not return a parseable plan.
 */
function buildSwarmPlan({ goal, specialistIds = DEFAULT_SWARM_SPECIALIST_IDS }) {
    const ids = normalizeSpecialistIds(specialistIds);
    const subtasks = [];
    const add = (specialistId, prompt) => {
        if (SPECIALIST_MAP[specialistId]) subtasks.push({ specialistId, prompt });
    };
    if (ids.includes("research")) add("research", "Investigate the goal and gather evidence, options and uncertainties.");
    if (ids.includes("planning")) add("planning", "Create an ordered plan with milestones, dependencies and risks.");
    if (ids.includes("coding")) add("coding", "Produce concrete implementation (code/config/steps) with paths and how to test.");
    if (ids.includes("seo")) add("seo", "Provide audience/keyword/structure/distribution context relevant to the goal.");
    if (ids.includes("review")) add("review", "Review the combined work for errors, gaps, conflicts and risks.");
    if (ids.includes("testing")) add("testing", "Define verification: tests, commands, acceptance criteria, edge cases.");
    if (subtasks.length === 0 && ids.includes("manager")) add("manager", "Coordinate the work and consolidate a final answer.");
    // Guarantee a manager if it was requested but nothing else produced subtasks.
    if (!subtasks.some((t) => t.specialistId === "manager") && ids.includes("manager")) {
        subtasks.unshift({ specialistId: "manager", prompt: "Plan and coordinate the swarm for the goal." });
    }
    return { goal, subtasks };
}

/**
 * Parse a manager plan produced by an LLM. Accepts lines like "research: do X"
 * or "research -> do X" or numbered/bulleted lines. Returns subtasks or null.
 */
function parseManagerPlan(text, specialistIds = DEFAULT_SWARM_SPECIALIST_IDS) {
    if (typeof text !== "string" || !text.trim()) return null;
    const allowed = new Set(normalizeSpecialistIds(specialistIds));
    const subtasks = [];
    const lines = String(text).split(/\r?\n/);
    for (const raw of lines) {
        let line = raw.trim();
        if (!line) continue;
        line = line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, ""); // strip bullets/numbers
        // Strip a leading "plan:" wrapper
        line = line.replace(/^plan:\s*/i, "");
        const m = line.match(/^([a-zA-Z][a-zA-Z0-9_-]*)\s*(?::|[-=>]|→)\s*(.+)$/);
        if (!m) continue;
        const id = m[1].toLowerCase();
        const prompt = m[2].trim();
        if (allowed.has(id) && prompt) subtasks.push({ specialistId: id, prompt });
    }
    return subtasks.length ? subtasks : null;
}

function buildAgentPrompt({ specialist, subtask, sharedContext, priorDigest, round = 1 }) {
    const parts = [specialist.instructions];
    parts.push(sharedContext);
    if (subtask && subtask.prompt) parts.push("YOUR ASSIGNED SUBTASK:\n" + subtask.prompt);
    if (priorDigest) parts.push("WORK FROM OTHER AGENTS SO FAR (agent-to-agent context):\n" + priorDigest);
    if (round > 1) parts.push("This is revision round " + round + ". Address all issues raised by the reviewer.");
    parts.push("Return your contribution directly. Be specific and skimmable.");
    return parts.join("\n\n");
}

function digestAgentOutputs(agentOutputs) {
    return agentOutputs
        .filter((a) => a && a.status === "done" && String(a.output || "").trim())
        .map((a) => "[" + a.specialistName + (" / " + (a.subtask || "") ) + "]\n" + String(a.output).trim())
        .join("\n\n");
}

function summarizeAgentOutputs(agentOutputs) {
    const done = (agentOutputs || []).filter((a) => a && a.status === "done");
    return {
        completed: done.length,
        total: (agentOutputs || []).length,
        bySpecialist: done.map((a) => ({ id: a.specialistId, name: a.specialistName, chars: String(a.output || "").length })),
    };
}

/**
 * Conflict resolution: compare review issues against agent outputs; mark which
 * specialists need revision. Returns a resolution object (pure).
 */
function resolveConflicts({ agentOutputs = [], reviewOutput = "" }) {
    const issues = [];
    const text = String(reviewOutput || "");
    // Recognize "specialist: issue" lines or explicit mentions.
    const lines = text.split(/\r?\n/);
    for (const raw of lines) {
        const line = raw.trim();
        if (!line || /no material issues/i.test(line)) continue;
        const m = line.match(/^(?:[-*•]\s*)?(?:\[([a-zA-Z0-9_-]+)\]|([a-zA-Z][a-zA-Z0-9_-]*))\s*(?::|[-–—)]\s*|-\s*)\s*(.+)$/);
        if (m) {
            const id = (m[1] || m[2] || "").toLowerCase();
            const description = (m[3] || "").trim();
            if (description) issues.push({ specialistId: SPECIALIST_MAP[id] ? id : null, description });
        } else if (text.trim().length < 400) {
            issues.push({ specialistId: null, description: line });
        }
    }
    const needsRevision = new Set(issues.map((i) => i.specialistId).filter(Boolean));
    return {
        hasIssues: issues.length > 0,
        issues,
        needsRevision: Array.from(needsRevision),
        clean: /no material issues/i.test(text) && issues.length === 0,
    };
}

/**
 * Consolidate agent outputs + review into a final result (pure, used in dry-run
 * and as a fallback). In real mode the engine may delegate synthesis to the manager.
 */
function consolidateResults({ goal, agentOutputs = [], reviewOutput = "", resolution = null }) {
    const done = (agentOutputs || []).filter((a) => a && a.status === "done" && String(a.output || "").trim());
    const sections = [];
    sections.push("## Consolidated result\n");
    sections.push("**Goal:** " + String(goal || "").trim() + "\n");
    if (done.length) {
        sections.push("### Specialist contributions\n");
        for (const a of done) {
            sections.push("#### " + (a.specialistName || a.specialistId) + (a.subtask ? " — " + a.subtask : "") + "\n");
            sections.push(String(a.output).trim() + "\n");
        }
    }
    if (reviewOutput && String(reviewOutput).trim() && !/no material issues/i.test(String(reviewOutput))) {
        sections.push("### Reviewer critique\n");
        sections.push(String(reviewOutput).trim() + "\n");
    }
    if (resolution && resolution.needsRevision && resolution.needsRevision.length) {
        sections.push("### Revisions requested for: " + resolution.needsRevision.join(", ") + "\n");
    }
    sections.push("### Notes");
    sections.push("- This consolidation was generated by Trust5's swarm orchestrator.");
    if (!done.length) sections.push("- No specialist produced output; refine the goal or model selection and retry.");
    return sections.join("\n");
}

/**
 * Cost estimation. Prices are per 1M tokens (input/output) and are configurable;
 * providers may not publish pricing, in which case cost is unknown rather than zero.
 */
function estimateCost({ promptTokens = 0, completionTokens = 0, inputPerM = 0, outputPerM = 0, pricingKnown = true }) {
    if (!pricingKnown) return { cost: null, currency: "USD", pricingKnown: false };
    const cost = (promptTokens / 1e6) * (Number(inputPerM) || 0) + (completionTokens / 1e6) * (Number(outputPerM) || 0);
    return { cost: Math.max(0, cost), currency: "USD", pricingKnown: true };
}

function estimateTokens(text) {
    const t = String(text || "");
    // Rough heuristic: ~4 chars per token for English/code, min 1.
    return Math.max(0, Math.ceil(t.length / 4));
}

module.exports = {
    SPECIALISTS,
    SPECIALIST_MAP,
    DEFAULT_SWARM_SPECIALIST_IDS,
    getSpecialist,
    normalizeSpecialistIds,
    buildSharedContext,
    buildSwarmPlan,
    parseManagerPlan,
    buildAgentPrompt,
    digestAgentOutputs,
    summarizeAgentOutputs,
    resolveConflicts,
    consolidateResults,
    estimateCost,
    estimateTokens,
};