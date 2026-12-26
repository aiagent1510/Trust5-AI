"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const freeMode = require("../src/services/ai/freeMode.cjs");
const providerCatalog = require("../src/services/ai/providerCatalog.cjs");

test("free mode lists keyless start presets first and ranked catalogue entries after", () => {
    const list = freeMode.freeProviderList(providerCatalog.PROVIDER_CATALOG);
    const presets = list.filter((entry) => entry.preset);
    assert.equal(presets.length, freeMode.KEYLESS_PRESETS.length);
    assert.equal(presets.every((entry) => entry.noKey === true && entry.requiresKey === false), true);
    assert.ok(presets.some((entry) => entry.id === "ollama" && entry.protocol === "ollama"));
    assert.ok(presets.some((entry) => entry.id === "free-llm-router" && entry.baseUrl === "http://localhost:4000/v1"));
    const ranked = list.filter((entry) => !entry.preset);
    assert.ok(ranked.length >= 10);
    for (let i = 1; i < ranked.length; i += 1) assert.ok(ranked[i - 1].rank >= ranked[i].rank);
    const google = list.find((entry) => entry.id === "google");
    assert.equal(google.requiresKey, true);
    assert.match(google.freeWhat, /free/i);
    assert.equal(list.some((entry) => entry.id === "not-a-real-provider"), false);
});

test("free mode search filters by name, feature, endpoint and tags", () => {
    const catalog = providerCatalog.PROVIDER_CATALOG;
    assert.ok(freeMode.searchFreeProviders("local", catalog).every((entry) => entry.tags.includes("local")));
    assert.deepEqual(freeMode.searchFreeProviders("groq", catalog).map((entry) => entry.id), ["groq"]);
    assert.equal(freeMode.searchFreeProviders("no-such-thing-xyz", catalog).length, 0);
    assert.ok(freeMode.searchFreeProviders("", catalog, { limit: 5 }).length === 5);
});

test("free mode entries can be added as model profiles", () => {
    const entry = freeMode.toCatalogEntry(freeMode.freeProviderList(providerCatalog.PROVIDER_CATALOG).find((item) => item.id === "free-llm-router"));
    assert.equal(entry.id, "free-llm-router");
    assert.equal(entry.protocol, "openai-compatible");
    assert.equal(entry.requiresKey, false);
    assert.equal(entry.baseUrl, "http://localhost:4000/v1");
    assert.throws(() => freeMode.toCatalogEntry({ id: "", name: "" }), /needs an id and a name/);
});
