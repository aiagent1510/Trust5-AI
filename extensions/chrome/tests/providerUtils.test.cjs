const test = require("node:test");
const assert = require("node:assert/strict");
const { classifyFailoverError, cosineSimilarity, splitSpeechText } = require("../src/services/ai/providerUtils.cjs");

test("provider failover retries rate limits and quota responses", () => {
    assert.equal(classifyFailoverError(new Error("Provider returned 429: rate limit")).retry, true);
    assert.equal(classifyFailoverError(new Error("Provider returned 402: quota reached")).retry, true);
});

test("provider failover retries temporary server failures", () => {
    assert.equal(classifyFailoverError(new Error("Provider returned 503: unavailable")).retry, true);
    assert.equal(classifyFailoverError(new Error("Failed to fetch")).retry, true);
    assert.equal(classifyFailoverError(new Error("Connection timed out")).retry, true);
});

test("provider failover does not retry credential or request errors", () => {
    assert.equal(classifyFailoverError(new Error("Provider returned 401: invalid API key")).retry, false);
    assert.equal(classifyFailoverError(new Error("Provider returned 400: invalid model")).retry, false);
});

test("cosine similarity handles matching vectors", () => {
    assert.equal(cosineSimilarity([1, 0], [1, 0]), 1);
    assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
    assert.ok(Math.abs(cosineSimilarity([1, 1], [1, 0]) - Math.SQRT1_2) < 1e-12);
});

test("cosine similarity rejects incompatible or invalid vectors", () => {
    assert.equal(cosineSimilarity([], []), null);
    assert.equal(cosineSimilarity([1, 2], [1]), null);
    assert.equal(cosineSimilarity([1, NaN], [1, 2]), null);
    assert.equal(cosineSimilarity([0, 0], [1, 2]), null);
});

test("speech text is cleaned and split into readable chunks without losing words", () => {
    const input = "## Overview\n\nThis is the first sentence. This is the second sentence with [a link](https://example.com) and several additional words to make the spoken answer long enough to split into separate chunks.";
    const chunks = splitSpeechText(input, 80);
    assert.ok(chunks.length > 1);
    assert.ok(chunks.every((chunk) => chunk.length <= 80));
    assert.ok(chunks.join(" ").includes("first sentence."));
    assert.ok(chunks.join(" ").includes("second sentence"));
    assert.ok(!chunks.join(" ").includes("https://"));
    assert.ok(!chunks.join(" ").includes("##"));
});

test("speech text handles empty and short responses", () => {
    assert.deepEqual(splitSpeechText(""), []);
    assert.deepEqual(splitSpeechText("A short answer."), ["A short answer."]);
});
