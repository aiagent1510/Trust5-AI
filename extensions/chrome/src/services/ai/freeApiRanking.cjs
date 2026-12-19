"use strict";

// Capability rankings are estimates from public provider metadata and Trust5's
// own endpoint checks. They are not claims that a model supports a feature.
const TASKS = Object.freeze({
    chat: { label: "General chat", terms: ["chat", "conversation", "general", "assistant", "instruction", "reasoning"] },
    coding: { label: "Coding", terms: ["code", "coding", "coder", "developer", "programming", "qwen", "deepseek", "codestral", "devstral"] },
    vision: { label: "Vision", terms: ["vision", "image", "multimodal", "vl", "visual", "llava", "pixtral", "gemini"] },
    browser: { label: "Browser agent", terms: ["tool", "function", "agent", "browser", "computer", "calling", "reasoning"] },
});

function scoreFreeApiProvider(provider, check = {}, task = "chat", options = {}) {
    const selected = TASKS[task] || TASKS.chat;
    const corpus = [provider?.name, provider?.bestFor, provider?.freeTier, provider?.notes, ...(provider?.models || [])].join(" ").toLowerCase();
    let capability = 35;
    const matches = selected.terms.filter((term) => corpus.includes(term));
    capability += Math.min(45, matches.length * 12);
    if (task === "vision" && !/(vision|image|multimodal|\bvl\b|pixtral|llava)/i.test(corpus)) capability -= 20;
    if (task === "browser" && !/(tool|function|agent|reasoning)/i.test(corpus)) capability -= 12;

    let health = 18;
    if (check.status === "online") health = 100;
    else if (check.status === "needs-key") health = 55;
    else if (check.status === "rate-limited") health = 25;
    else if (["unavailable", "timeout", "network-error", "error"].includes(check.status)) health = 0;
    const latency = Number(check.latencyMs);
    const speed = Number.isFinite(latency) && latency > 0 ? Math.max(10, 100 - Math.min(90, latency / 20)) : 45;
    const keyReady = options.hasKey === true ? 100 : check.status === "needs-key" ? 35 : 60;
    const benchmark = options.benchmark;
    const benchmarkScore = benchmark?.passed === true ? 100 : benchmark?.passed === false ? 0 : null;
    const score = Math.round(capability * (benchmarkScore === null ? 0.45 : 0.30) + health * (benchmarkScore === null ? 0.35 : 0.25) + speed * 0.10 + keyReady * 0.10 + (benchmarkScore === null ? 0 : benchmarkScore * 0.25));
    return {
        score: Math.max(0, Math.min(100, score)),
        capabilityScore: Math.max(0, Math.min(100, capability)),
        healthScore: health,
        latencyMs: Number.isFinite(latency) && latency > 0 ? latency : null,
        matches,
        task: selected.label,
        benchmarkPassed: benchmarkScore === 100,
        benchmarkScore,
        confidence: benchmarkScore !== null ? "live task benchmark" : matches.length ? "metadata match" : "unverified capability",
    };
}

function rankFreeApiProviders(providers, checks = {}, task = "chat", options = {}) {
    return (Array.isArray(providers) ? providers : []).map((provider) => ({
        ...provider,
        ranking: scoreFreeApiProvider(provider, checks[provider.id] || {}, task, {
            hasKey: options.keys?.[provider.id] === true,
            benchmark: options.benchmarks?.[provider.id]?.[task],
        }),
    })).sort((a, b) => b.ranking.score - a.ranking.score || a.name.localeCompare(b.name));
}

module.exports = { TASKS, scoreFreeApiProvider, rankFreeApiProviders };
