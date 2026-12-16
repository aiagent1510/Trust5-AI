const test = require("node:test");
const assert = require("node:assert/strict");
const { describeOllamaEndpoint, isPrivateIPv4 } = require("../src/services/ai/ollamaEndpoint.cjs");

test("identifies loopback Ollama as this computer", () => {
    assert.equal(describeOllamaEndpoint("http://127.0.0.1:11434").kind, "local");
    assert.equal(describeOllamaEndpoint("http://localhost:11434").label, "This computer");
});

test("identifies RFC1918 and local hostnames as network computers", () => {
    assert.equal(describeOllamaEndpoint("http://192.168.1.50:11434").kind, "network");
    assert.equal(describeOllamaEndpoint("http://10.0.0.8:11434").kind, "network");
    assert.equal(describeOllamaEndpoint("http://ollama-pc.local:11434").kind, "network");
});

test("does not label public hosts as private LAN hosts", () => {
    assert.equal(describeOllamaEndpoint("https://models.example.com").kind, "remote");
});

test("rejects malformed or credential-bearing endpoints", () => {
    assert.equal(describeOllamaEndpoint("not a url").kind, "invalid");
    assert.equal(describeOllamaEndpoint("http://user:pass@192.168.1.50:11434").kind, "invalid");
});

test("recognises private IPv4 ranges", () => {
    assert.equal(isPrivateIPv4("10.2.3.4"), true);
    assert.equal(isPrivateIPv4("172.20.1.2"), true);
    assert.equal(isPrivateIPv4("192.168.1.2"), true);
    assert.equal(isPrivateIPv4("8.8.8.8"), false);
});
