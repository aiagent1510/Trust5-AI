"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const profiles = require("../src/services/ai/modelProfiles.cjs");

test("LM Studio is registered as a local OpenAI-compatible provider", () => {
    assert.ok(profiles.SUPPORTED_PROVIDERS.includes("lm-studio"));
    const profile = profiles.getModelProfileDefaults("lm-studio");
    assert.equal(profile.baseUrl, "http://localhost:1234/v1");
    assert.equal(profile.protocol, "openai-compatible");
    assert.equal(profile.apiMode, "chat-completions");
    assert.equal(profiles.isOpenAICompatibleProvider("lm-studio"), true);
    assert.equal(profiles.providerRequiresApiKey("lm-studio"), false);
});

test("OVHcloud Kepler is registered with an optional API key", () => {
    assert.ok(profiles.SUPPORTED_PROVIDERS.includes("ovhcloud"));
    const profile = profiles.getModelProfileDefaults("ovhcloud");
    assert.equal(profile.baseUrl, "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1");
    assert.equal(profile.keyName, "ovhcloud");
    assert.equal(profile.apiMode, "chat-completions");
    assert.equal(profiles.apiKeyNameForProvider("ovhcloud"), "ovhcloud");
    assert.equal(profiles.isOpenAICompatibleProvider("ovhcloud"), true);
});

test("OpenAI defaults to Responses API and profiles can explicitly select Chat Completions", () => {
    const openai = profiles.getModelProfileDefaults("openai");
    assert.equal(openai.apiMode, "responses");
    const normalized = profiles.normalizeModelProfile({
        id: "test-openai", name: "Test OpenAI", provider: "openai", model: openai.model,
        baseUrl: openai.baseUrl, apiMode: "chat-completions"
    });
    assert.equal(normalized.apiMode, "chat-completions");
    assert.equal(profiles.applyModelProfile({}, normalized).apiMode, "chat-completions");
});
