const test = require("node:test");
const assert = require("node:assert/strict");
const { DEFAULT_FREE_API_SOURCE, normalizeFreeApiDirectory, fetchFreeApiDirectory } = require("../src/services/ai/freeApiDirectory.cjs");

const item = (patch = {}) => ({ slug: "sample-provider", name: "Sample", is_text_llm: true, openai_compatible: true, openai_base_url: "https://api.sample.test/v1", signup_url: "https://sample.test/signup", models_free: ["sample-free"], free_tier: "Limited tier", ...patch });

test("free API directory keeps only unique, compatible active HTTPS provider metadata", () => {
    const result = normalizeFreeApiDirectory({ version: "1", generated: "2026-12-14", providers: [
        item({ verified: true, commercial_ok: false, models_free: ["free", "free", "paid"] }),
        item(), item({ slug: "retired", retired: true }), item({ slug: "bad-url", openai_base_url: "http://api.sample.test/v1" }),
        item({ slug: "credential-url", openai_base_url: "https://user:secret@api.sample.test/v1" }),
        item({ slug: "query-url", openai_base_url: "https://api.sample.test/v1?key=secret" }),
        item({ slug: "not-compatible", openai_compatible: false }),
    ] });
    assert.equal(result.providers.length, 1);
    assert.equal(result.providers[0].id, "sample-provider");
    assert.equal(result.providers[0].commercialOk, false);
    assert.deepEqual(result.providers[0].models, ["free", "paid"]);
    assert.equal(normalizeFreeApiDirectory({ providers: [item()] }, { limit: 1 }).providers.length, 1);
    assert.deepEqual(normalizeFreeApiDirectory({ providers: [{}] }).providers, []);
    assert.throws(() => normalizeFreeApiDirectory({ items: [] }), /providers list/);
});

test("directory fetch is pinned to reviewed GitHub source, bounded, and sends no credentials", async () => {
    let request;
    const dataset = JSON.stringify({ providers: [item()] });
    const result = await fetchFreeApiDirectory(async (url, options) => {
        request = { url, options };
        return new Response(dataset, { status: 200, headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(dataset)) } });
    });
    assert.equal(request.url, DEFAULT_FREE_API_SOURCE);
    assert.equal(request.options.method, "GET");
    assert.equal(request.options.credentials, "omit");
    assert.equal(request.options.redirect, "error");
    assert.equal("Authorization" in request.options.headers, false);
    assert.equal(result.providers[0].id, "sample-provider");
    await assert.rejects(fetchFreeApiDirectory(async () => new Response("{}"), { sourceUrl: "https://evil.example/providers.json" }), /approved HTTPS GitHub/);
    await assert.rejects(fetchFreeApiDirectory(async () => new Response("{}", { status: 200, headers: { "content-length": "2000001" } })), /2 MB safety limit/);
});
