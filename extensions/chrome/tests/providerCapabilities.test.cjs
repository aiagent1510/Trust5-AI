"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { getProviderCapabilities } = require("../src/services/ai/providerCapabilities.cjs");

test("capability catalogue describes supported local and hosted OpenAI-compatible providers", () => {
    assert.equal(getProviderCapabilities("lm-studio").family, "openai-compatible");
    assert.equal(getProviderCapabilities("ovhcloud").auth, "optional");
});

test("capability catalogue does not advertise unsupported legacy providers", () => {
    assert.equal(getProviderCapabilities("perplexity"), null);
    assert.equal(getProviderCapabilities("arena"), null);
});
