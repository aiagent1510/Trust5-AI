const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeVoiceTranscript, shouldAutoSend, describeVoiceError, voicePhaseLabel } = require("../src/services/voice/voiceConversationUtils.cjs");

test("voice transcripts are trimmed and collapse extra spaces", () => {
    assert.equal(normalizeVoiceTranscript("  hello   there \n"), "hello there");
    assert.equal(normalizeVoiceTranscript(null), "");
    assert.equal(normalizeVoiceTranscript(undefined), "");
});

test("voice chat sends a final transcript only while idle", () => {
    assert.equal(shouldAutoSend({ text: "what is the weather", isOperating: false }), true);
    assert.equal(shouldAutoSend({ text: "   ", isOperating: false }), false);
    assert.equal(shouldAutoSend({ text: "what is the weather", isOperating: true }), false);
    assert.equal(shouldAutoSend({}), false);
});

test("voice recognition errors become plain messages", () => {
    assert.match(describeVoiceError("not-allowed"), /Microphone access is blocked/);
    assert.match(describeVoiceError("audio-capture"), /No microphone/);
    assert.match(describeVoiceError("weird-code"), /weird-code/);
    assert.match(describeVoiceError(), /unknown error/);
});

test("voice chat phases have short status labels", () => {
    assert.match(voicePhaseLabel("listening"), /Listening/);
    assert.match(voicePhaseLabel("thinking"), /thinking/);
    assert.match(voicePhaseLabel("speaking"), /speaking/);
    assert.equal(voicePhaseLabel("idle"), "Voice chat");
    assert.equal(voicePhaseLabel(), "Voice chat");
});
