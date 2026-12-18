/**
 * Trust5 model intelligence: task classification and evidence-based routing.
 * Pure functions only; health observations are supplied by the caller so this
 * module never stores credentials or silently sends prompts to providers.
 */
const TASK_RULES = Object.freeze([
    { type: "coding", pattern: /\b(code|coding|program|debug|bug|refactor|compile|typescript|javascript|python|sql|git|github|pull request|repository)\b/i, capabilities: ["tools"] },
    { type: "vision", pattern: /\b(image|photo|picture|screenshot|screen|visual|diagram|camera|look at)\b/i, capabilities: ["vision"] },
    { type: "research", pattern: /\b(research|latest|sources|compare|investigate|competitor|analyse|analyze|report|find out)\b/i, capabilities: ["tools"] },
    { type: "long-context", pattern: /\b(entire|whole|large document|long document|many files|full codebase|transcript)\b/i, capabilities: ["longContext"] },
    { type: "fast", pattern: /\b(quick|brief|short|one sentence|summari[sz]e|translate)\b/i, capabilities: ["text"] },
]);

function classifyTaskIntent(instruction, context = {}) {
    const text = String(instruction || "");
    if (context.hasImages || context.requiresVision) return { type: "vision", requiredCapabilities: ["text", "vision"] };
    if (context.requiresTools) return { type: "coding", requiredCapabilities: ["text", "tools"] };
    for (const rule of TASK_RULES) {
        if (rule.pattern.test(text)) return { type: rule.type, requiredCapabilities: ["text", ...rule.capabilities] };
    }
    return { type: "general", requiredCapabilities: ["text"] };
}

function finite(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
}
function clamp(value, min = 0, max = 100) {
    return Math.max(min, Math.min(max, value));
}
function capabilityPass(candidate, capability) {
    const caps = candidate.capabilities || {};
    return caps[capability] === true || (Array.isArray(caps) && caps.includes(capability));
}
function scoreModelCandidate(candidate, options = {}) {
    const required = Array.isArray(options.requiredCapabilities) ? options.requiredCapabilities : ["text"];
    const missing = required.filter((capability) => !capabilityPass(candidate, capability));
    const health = candidate.health || {};
    const successRate = clamp(finite(health.successRate, 0.75) * 100);
    const latency = Math.max(0, finite(health.latencyMs, 5000));
    const latencyScore = clamp(100 * Math.exp(-latency / 12000));
    const sampleCount = Math.max(0, finite(health.sampleCount, 0));
    const confidence = clamp(sampleCount / 10 * 100);
    const freshnessMs = Math.max(0, finite(options.now, Date.now()) - finite(health.lastCheckedAt, 0));
    const freshness = health.lastCheckedAt ? clamp(100 - freshnessMs / (24 * 60 * 60 * 1000) * 100) : 35;
    const reliability = (successRate * 0.7) + (confidence * 0.2) + (freshness * 0.1);
    const taskType = options.taskType || "general";
    const taskFit = candidate.taskTypes && candidate.taskTypes.includes(taskType) ? 100 : 65;
    const localPreference = options.preferLocal && candidate.local === true ? 8 : 0;
    const costPenalty = options.costSensitive ? clamp(finite(candidate.costScore, 50) - 50) * 0.15 : 0;
    const score = missing.length ? 0 : clamp(reliability * 0.55 + latencyScore * 0.25 + taskFit * 0.2 + localPreference - costPenalty);
    const reasons = [];
    if (missing.length) reasons.push("Missing required: " + missing.join(", "));
    else {
        reasons.push("Reliability " + Math.round(reliability) + "/100");
        reasons.push("Latency " + Math.round(latency) + " ms");
        if (taskFit === 100) reasons.push("Task-specialist match: " + taskType);
        if (localPreference) reasons.push("Local model preference");
    }
    return { ...candidate, score: Math.round(score * 100) / 100, eligible: missing.length === 0, missingCapabilities: missing, reasons };
}
function rankModelCandidates(candidates, options = {}) {
    return (Array.isArray(candidates) ? candidates : [])
        .filter((candidate) => candidate && typeof candidate === "object")
        .map((candidate) => scoreModelCandidate(candidate, options))
        .sort((a, b) => Number(b.eligible) - Number(a.eligible) || b.score - a.score || String(a.name || "").localeCompare(String(b.name || "")));
}
function isLocalModelEndpoint(provider, baseUrl) {
    try {
        const url = new URL(String(baseUrl || ""));
        const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
        if (host === "localhost" || host === "::1" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".lan") || host.endsWith(".home.arpa") || !host.includes(".")) return true;
        const parts = host.split(".").map(Number);
        if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
        return parts[0] === 10 || parts[0] === 127 || (parts[0] === 192 && parts[1] === 168) ||
            (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
            (parts[0] === 169 && parts[1] === 254);
    } catch (_) { return false; }
}
function selectBestModelCandidate(candidates, options = {}) {
    const now = finite(options.now, Date.now());
    const maxAgeMs = Math.max(0, finite(options.maxAgeMs, 7 * 24 * 60 * 60 * 1000));
    const ranked = rankModelCandidates(candidates, options);
    return ranked.find((candidate) => {
        if (!candidate.eligible) return false;
        if (options.localOnly && candidate.local !== true) return false;
        const checkedAt = finite(candidate.health?.lastCheckedAt, 0);
        if (!checkedAt || now - checkedAt > maxAgeMs) return false;
        return true;
    }) || null;
}
function recordModelObservation(previous = {}, observation = {}) {
    const oldCount = Math.max(0, finite(previous.sampleCount, 0));
    const oldRate = clamp(finite(previous.successRate, 0.75));
    const success = observation.success === true;
    const count = Math.min(1000000, oldCount + 1);
    const successRate = oldCount === 0 ? (success ? 1 : 0) : ((oldRate * oldCount) + (success ? 1 : 0)) / count;
    const latency = Math.max(0, finite(observation.latencyMs, finite(previous.latencyMs, 5000)));
    const previousLatency = Math.max(0, finite(previous.latencyMs, latency));
    return {
        sampleCount: count,
        successRate: Math.round(successRate * 10000) / 10000,
        latencyMs: oldCount === 0 ? latency : Math.round(previousLatency * 0.7 + latency * 0.3),
        lastCheckedAt: finite(observation.at, Date.now()),
        lastError: success ? "" : String(observation.error || "Provider check failed").slice(0, 300),
    };
}
module.exports = { classifyTaskIntent, scoreModelCandidate, rankModelCandidates, selectBestModelCandidate, recordModelObservation, isLocalModelEndpoint };
