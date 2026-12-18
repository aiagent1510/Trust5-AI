"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const ranking = require("../src/services/ai/freeApiRanking.cjs");

test("healthy coding model ranks above an unchecked generic provider for coding", () => {
    const providers = [
        { id: "generic", name: "Generic API", bestFor: "general chat", models: ["basic-chat"] },
        { id: "coder", name: "Code provider", bestFor: "coding and developer tools", models: ["deepseek-coder"] },
    ];
    const ranked = ranking.rankFreeApiProviders(providers, { coder: { status: "online", latencyMs: 180 } }, "coding");
    assert.equal(ranked[0].id, "coder");
    assert.ok(ranked[0].ranking.score > ranked[1].ranking.score);
});

test("vision and browser-agent capability matches are visible as estimates", () => {
    const vision = ranking.scoreFreeApiProvider({ name: "Vision model", models: ["qwen-vl"], bestFor: "multimodal image understanding" }, {}, "vision");
    const browser = ranking.scoreFreeApiProvider({ name: "Tool model", bestFor: "function calling agent" }, {}, "browser");
    assert.ok(vision.matches.length > 0);
    assert.ok(browser.matches.length > 0);
    assert.equal(vision.confidence, "metadata match");
});

test("unavailable endpoints rank below online endpoints for otherwise equal providers", () => {
    const provider = { id: "same", name: "General chat model", bestFor: "chat", models: ["assistant"] };
    const online = ranking.scoreFreeApiProvider(provider, { status: "online", latencyMs: 200 });
    const offline = ranking.scoreFreeApiProvider(provider, { status: "unavailable" });
    assert.ok(online.score > offline.score);
});

test("unknown task falls back safely to chat ranking", () => {
    const result = ranking.scoreFreeApiProvider({ name: "Chat model" }, {}, "not-a-task");
    assert.equal(result.task, "General chat");
    assert.ok(result.score >= 0 && result.score <= 100);
});
