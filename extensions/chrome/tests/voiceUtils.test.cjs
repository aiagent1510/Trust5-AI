const test = require("node:test");
const assert = require("node:assert/strict");
const { createVoiceTranscriptMessages } = require("../src/services/voice/voiceUtils.cjs");

test("live voice transcript becomes ordinary user and assistant chat history", () => {
    assert.deepEqual(createVoiceTranscriptMessages("  Hello Trust5  ", "  Hello. How can I help?  "), [
        { type: "user", content: "[Live voice transcript] Hello Trust5" },
        { type: "sidekick", content: "Hello. How can I help?" },
    ]);
});

test("empty voice transcript creates no chat history", () => {
    assert.deepEqual(createVoiceTranscriptMessages("", "  "), []);
});

test("voice transcript entries are bounded", () => {
    const messages = createVoiceTranscriptMessages("u".repeat(7000), "a".repeat(7000));
    assert.equal(messages[0].content.length, 6000 + "[Live voice transcript] ".length);
    assert.equal(messages[1].content.length, 6000);
});
