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

const { selectPreferredVoice, normalizeSpeechSettings, extractTranscript, parseLiveTranscriptEvent } = require("../src/services/voice/voiceUtils.cjs");

test("voice selection prefers the saved voice then British English", () => {
    const voices = [
        { name: "US Voice", lang: "en-US" },
        { name: "British Voice", lang: "en-GB" },
    ];
    assert.equal(selectPreferredVoice(voices, "US Voice").name, "US Voice");
    assert.equal(selectPreferredVoice(voices, "missing").name, "British Voice");
    assert.equal(selectPreferredVoice([], "missing"), null);
});

test("voice settings are safely clamped to browser-supported ranges", () => {
    assert.deepEqual(normalizeSpeechSettings({ enabled: true, rate: 9, volume: -2 }), {
        enabled: true, voiceName: "", rate: 2, volume: 0,
    });
    assert.deepEqual(normalizeSpeechSettings({ rate: 0, volume: 4 }), {
        enabled: false, voiceName: "", rate: 1, volume: 1,
    });
});

test("speech recognition results keep final and interim text separate", () => {
    const results = [
        { isFinal: true, 0: { transcript: " hello " } },
        { isFinal: false, 0: { transcript: "world" } },
    ];
    assert.deepEqual(extractTranscript(results, 0), { finalText: "hello", interimText: "world" });
    assert.deepEqual(extractTranscript(results, 1), { finalText: "", interimText: "world" });
});

const { tokenizeMemoryText, scoreMemoryMatch } = require("../src/services/memory/memoryUtils.cjs");

test("local memory matching ignores common words and scores relevant overlap", () => {
    assert.deepEqual(tokenizeMemoryText("Remember the CCTV project in West Yorkshire"), ["remember", "cctv", "project", "west", "yorkshire"]);
    assert.equal(scoreMemoryMatch("CCTV project Yorkshire", "The user's CCTV project covers West Yorkshire"), 1);
    assert.equal(scoreMemoryMatch("starlink installation", "CCTV installation notes"), 0.5);
    assert.equal(scoreMemoryMatch("the and is", "ordinary words"), 0);
});

test("GPT-Live transcript events identify caller and assistant captions", () => {
    assert.deepEqual(parseLiveTranscriptEvent({ type: "session.input_transcript.delta", delta: "Hello", start_ms: 100, end_ms: 300 }), {
        role: "user", delta: "Hello", startMs: 100, endMs: 300,
    });
    assert.deepEqual(parseLiveTranscriptEvent({ type: "session.output_transcript.delta", delta: "Hi there", start_ms: 400, end_ms: 800 }), {
        role: "assistant", delta: "Hi there", startMs: 400, endMs: 800,
    });
    assert.equal(parseLiveTranscriptEvent({ type: "session.closed" }), null);
});


const { validateLiveSessionUrl } = require("../src/services/voice/voiceUtils.cjs");

test("live voice session URLs require HTTPS or loopback HTTP", () => {
    assert.equal(validateLiveSessionUrl("https://voice.example.com/api/session"), "https://voice.example.com/api/session");
    assert.equal(validateLiveSessionUrl("http://127.0.0.1:3215/api/session"), "http://127.0.0.1:3215/api/session");
    assert.equal(validateLiveSessionUrl("http://localhost:3215/api/session"), "http://localhost:3215/api/session");
    assert.throws(() => validateLiveSessionUrl("http://192.168.1.10:3215/api/session"), /HTTPS/);
    assert.throws(() => validateLiveSessionUrl("javascript:alert(1)"), /HTTPS/);
    assert.throws(() => validateLiveSessionUrl("https://user:pass@voice.example.com/session"), /HTTPS/);
    assert.throws(() => validateLiveSessionUrl("https://voice.example.com/session#token"), /HTTPS/);
});


const { MAX_AGENT_ITERATIONS, hasReachedAgentIterationLimit, requiresUserApproval, isSiteAllowed, normalizeSiteRule } = require("../src/background/agent/agentSafety.cjs");

test("browser agent gates page-interacting actions behind explicit approval", () => {
    for (const action of ["type", "key", "left_click", "double_click", "left_click_drag", "right_click"]) assert.equal(requiresUserApproval(action), true, action);
    for (const action of ["screenshot", "wait", "scroll", "mouse_move", "cursor_position"]) assert.equal(requiresUserApproval(action), false, action);
});

test("site permission allowlist matches exact domains and subdomains only", () => {
    assert.equal(isSiteAllowed("https://example.com/path", "allowlist", ["example.com"]), true);
    assert.equal(isSiteAllowed("https://shop.example.com", "allowlist", ["example.com"]), true);
    assert.equal(isSiteAllowed("https://notexample.com", "allowlist", ["example.com"]), false);
    assert.equal(isSiteAllowed("https://example.com.evil.test", "allowlist", ["example.com"]), false);
    assert.equal(isSiteAllowed("chrome://settings", "any", []), false);
    assert.equal(isSiteAllowed("https://example.com", "any", []), true);
    assert.equal(normalizeSiteRule("https://www.Example.com/"), "example.com");
    assert.equal(normalizeSiteRule("https://example.com/path"), null);
});

test("browser agent iteration limit stops runaway action loops", () => {
    assert.equal(MAX_AGENT_ITERATIONS, 30);
    assert.equal(hasReachedAgentIterationLimit(0), false);
    assert.equal(hasReachedAgentIterationLimit(29), false);
    assert.equal(hasReachedAgentIterationLimit(30), true);
    assert.equal(hasReachedAgentIterationLimit(31), true);
    assert.equal(hasReachedAgentIterationLimit(29, 10), true);
    assert.equal(hasReachedAgentIterationLimit(-1), false);
    assert.equal(hasReachedAgentIterationLimit(1.5), false);
    assert.equal(hasReachedAgentIterationLimit(30, 0), false);
});
