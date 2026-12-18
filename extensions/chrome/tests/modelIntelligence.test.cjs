const test = require("node:test");
const assert = require("node:assert/strict");
const { classifyTaskIntent, scoreModelCandidate, rankModelCandidates, selectBestModelCandidate, recordModelObservation } = require("../src/services/ai/modelIntelligence.cjs");

test("task classification identifies coding, vision, research and general requests", () => {
    assert.equal(classifyTaskIntent("Debug this TypeScript bug").type, "coding");
    assert.deepEqual(classifyTaskIntent("Look at this screenshot", { hasImages: true }).requiredCapabilities, ["text", "vision"]);
    assert.equal(classifyTaskIntent("Research the latest CCTV cameras").type, "research");
    assert.equal(classifyTaskIntent("Tell me a joke").type, "general");
});

test("model ranking excludes candidates missing required capabilities", () => {
    const ranked = rankModelCandidates([
        { name: "text-only", capabilities: { text: true }, health: { successRate: 1, sampleCount: 20, latencyMs: 100 } },
        { name: "vision-ready", capabilities: { text: true, vision: true }, health: { successRate: 0.9, sampleCount: 20, latencyMs: 800 } },
    ], { requiredCapabilities: ["text", "vision"], now: 1000 });
    assert.equal(ranked[0].name, "vision-ready");
    assert.equal(ranked[1].eligible, false);
    assert.equal(ranked[1].score, 0);
});

test("ranking rewards measured reliability and latency, with deterministic ties", () => {
    const ranked = rankModelCandidates([
        { name: "slow", capabilities: { text: true }, health: { successRate: 0.8, sampleCount: 20, latencyMs: 9000, lastCheckedAt: 1000 } },
        { name: "fast", capabilities: { text: true }, health: { successRate: 0.99, sampleCount: 20, latencyMs: 300, lastCheckedAt: 1000 } },
    ], { requiredCapabilities: ["text"], now: 1000 });
    assert.equal(ranked[0].name, "fast");
    assert.ok(ranked[0].score > ranked[1].score);
});

test("health observations update reliability and smoothed latency without unbounded counters", () => {
    const first = recordModelObservation({}, { success: true, latencyMs: 100, at: 1000 });
    assert.equal(first.successRate, 1);
    assert.equal(first.sampleCount, 1);
    const second = recordModelObservation(first, { success: false, latencyMs: 500, error: "offline", at: 2000 });
    assert.equal(second.successRate, 0.5);
    assert.equal(second.latencyMs, 220);
    assert.equal(second.lastError, "offline");
});

test("automatic routing rejects stale results and protects local-only mode", () => {
    const candidates = [
        { id: "stale", name: "stale", local: true, capabilities: { text: true }, health: { successRate: 1, sampleCount: 10, latencyMs: 10, lastCheckedAt: 1 } },
        { id: "cloud", name: "cloud", local: false, capabilities: { text: true }, health: { successRate: 1, sampleCount: 10, latencyMs: 10, lastCheckedAt: 900 } },
        { id: "local", name: "local", local: true, capabilities: { text: true }, health: { successRate: 0.8, sampleCount: 10, latencyMs: 500, lastCheckedAt: 950 } },
    ];
    assert.equal(selectBestModelCandidate(candidates, { now: 1000, maxAgeMs: 100, localOnly: true }).id, "local");
    assert.equal(selectBestModelCandidate(candidates, { now: 1000, maxAgeMs: 1000 }).id, "cloud");
    assert.equal(selectBestModelCandidate(candidates, { now: 1000, maxAgeMs: 10 }), null);
});

test("local endpoint detection recognises loopback and private LAN hosts only", () => {
    const { isLocalModelEndpoint } = require("../src/services/ai/modelIntelligence.cjs");
    assert.equal(isLocalModelEndpoint("openai-compatible", "http://127.0.0.1:1234/v1"), true);
    assert.equal(isLocalModelEndpoint("openai-compatible", "http://192.168.1.20:1234/v1"), true);
    assert.equal(isLocalModelEndpoint("openai-compatible", "http://10.0.0.5:11434/v1"), true);
    assert.equal(isLocalModelEndpoint("openai-compatible", "http://172.20.0.4:1234/v1"), true);
    assert.equal(isLocalModelEndpoint("ollama", "http://ollama:11434"), true);
    assert.equal(isLocalModelEndpoint("openai-compatible", "https://models.internal/v1"), true);
    assert.equal(isLocalModelEndpoint("openai-compatible", "https://api.example.com/v1"), false);
    assert.equal(isLocalModelEndpoint("openai-compatible", "http://8.8.8.8:1234/v1"), false);
    assert.equal(isLocalModelEndpoint("ollama", "https://api.example.com"), false);
});
