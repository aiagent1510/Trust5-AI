"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const directory = require("../src/services/ai/freeApiDirectory.cjs");

const fixture = {
    version: "2.0.0",
    generated: "2026-12-11",
    providers: [
        { slug: "groq", name: "Groq", is_text_llm: true, openai_compatible: true, openai_base_url: "https://api.groq.com/openai/v1/", signup_url: "https://console.groq.com/keys", docs_url: "https://console.groq.com/docs", category: "ongoing", verified: true, last_verified: "2026-12-10", models_free: ["llama-3.3-70b"] },
        { slug: "retired", name: "Retired", is_text_llm: true, openai_compatible: true, openai_base_url: "https://retired.example/v1", signup_url: "https://retired.example", verified: true, status: "retired" },
        { slug: "native-only", name: "Native", is_text_llm: true, openai_compatible: false, openai_base_url: "https://native.example/v1", signup_url: "https://native.example" },
        { slug: "bad-url", name: "Bad", is_text_llm: true, openai_compatible: true, openai_base_url: "http://127.0.0.1:1234/v1", signup_url: "https://bad.example" },
        { slug: "github-models", name: "Retired GitHub Models", is_text_llm: true, openai_compatible: true, openai_base_url: "https://models.github.ai/inference", signup_url: "https://github.com", verified: true },
    ],
};

test("normalizes only HTTPS OpenAI-compatible text providers and filters retired IDs", () => {
    const result = directory.normalizeFreeApiDirectory(fixture);
    assert.equal(result.generated, "2026-12-11");
    assert.equal(result.providers.length, 1);
    assert.equal(result.providers[0].id, "groq");
    assert.equal(result.providers[0].baseUrl, "https://api.groq.com/openai/v1");
    assert.deepEqual(result.providers[0].models, ["llama-3.3-70b"]);
});

test("rejects malformed directory data", () => {
    assert.throws(() => directory.normalizeFreeApiDirectory({ providers: "no" }), /providers list/);
});

test("directory fetch is restricted to approved GitHub raw source", async () => {
    await assert.rejects(
        directory.fetchFreeApiDirectory(async () => { throw new Error("should not fetch"); }, { sourceUrl: "https://evil.example/data.json" }),
        /approved HTTPS GitHub dataset URL/,
    );
});

test("directory fetch parses bounded public data without credentials", async () => {
    let request;
    const fakeFetch = async (url, options) => {
        request = { url, options };
        return { ok: true, status: 200, headers: { get: () => "100" }, text: async () => JSON.stringify(fixture) };
    };
    const result = await directory.fetchFreeApiDirectory(fakeFetch);
    assert.equal(result.providers[0].id, "groq");
    assert.equal(request.options.credentials, "omit");
    assert.equal(request.options.method, "GET");
    assert.equal(request.options.headers.Authorization, undefined);
});

test("endpoint probe reports auth required without exposing or inventing a key", async () => {
    let request;
    const result = await directory.probeFreeApiEndpoint({ baseUrl: "https://api.groq.com/openai/v1" }, "", async (url, options) => {
        request = { url, options };
        return { status: 401, ok: false };
    });
    assert.equal(result.status, "needs-key");
    assert.equal(request.options.headers.Authorization, undefined);
});

test("endpoint probe classifies online models and rate limits", async () => {
    const online = await directory.probeFreeApiEndpoint({ baseUrl: "https://api.groq.com/openai/v1" }, "user-key", async (_url, options) => {
        assert.equal(options.headers.Authorization, "Bearer user-key");
        return { status: 200, ok: true, json: async () => ({ data: [{ id: "model-a" }, { id: "model-b" }] }) };
    });
    assert.equal(online.status, "online");
    assert.deepEqual(online.models, ["model-a", "model-b"]);
    const limited = await directory.probeFreeApiEndpoint({ baseUrl: "https://api.groq.com/openai/v1" }, "", async () => ({ status: 429, ok: false }));
    assert.equal(limited.status, "rate-limited");
});

test("endpoint probe refuses non-HTTPS endpoints", async () => {
    await assert.rejects(directory.probeFreeApiEndpoint({ baseUrl: "http://example.com/v1" }), /Only HTTPS/);
});
