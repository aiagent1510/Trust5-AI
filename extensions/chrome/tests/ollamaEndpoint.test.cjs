"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { describeOllamaEndpoint } = require("../src/services/ai/ollamaEndpoint.cjs");

test("Ollama endpoint classifier distinguishes local, LAN and remote hosts", () => {
    assert.equal(describeOllamaEndpoint("http://localhost:11434").kind, "local");
    assert.equal(describeOllamaEndpoint("http://192.168.1.25:11434").kind, "network");
    assert.equal(describeOllamaEndpoint("https://ollama.example.net").kind, "remote");
});

test("Ollama endpoint classifier rejects unsafe or malformed URLs", () => {
    assert.equal(describeOllamaEndpoint("file:///etc/passwd").kind, "invalid");
    assert.equal(describeOllamaEndpoint("not a URL").kind, "invalid");
});
