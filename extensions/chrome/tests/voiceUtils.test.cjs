const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeSpeechSettings } = require("../src/services/voice/voiceUtils.cjs");

test("voice settings honor the names saved by the Options screen", () => {
    assert.deepEqual(normalizeSpeechSettings({ enabled: true, voiceRate: 1.35, voiceVolume: 0.4 }), {
        enabled: true, voiceName: "", rate: 1.35, volume: 0.4,
    });
});
test("voice settings retain legacy aliases and clamp unsupported values", () => {
    assert.deepEqual(normalizeSpeechSettings({ enabled: true, rate: 9, volume: -2 }), {
        enabled: true, voiceName: "", rate: 2, volume: 0,
    });
    assert.equal(normalizeSpeechSettings({ voiceRate: 0, voiceVolume: 2 }).rate, 1);
    assert.equal(normalizeSpeechSettings({ voiceRate: 0, voiceVolume: 2 }).volume, 1);
});
