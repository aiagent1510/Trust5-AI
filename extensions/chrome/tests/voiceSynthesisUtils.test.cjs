const test = require("node:test");
const assert = require("node:assert/strict");
const {
    CLOUD_SPEECH_PROVIDERS,
    OPENAI_TTS_MODEL,
    ELEVENLABS_MODEL,
    buildCloudSpeechRequest,
    getCloudSpeechKeyName,
} = require("../src/services/voice/voiceSynthesisUtils.cjs");

test("cloud speech catalog lists the wired providers", () => {
    assert.deepEqual([...CLOUD_SPEECH_PROVIDERS], ["openai", "elevenlabs"]);
    assert.equal(getCloudSpeechKeyName("openai"), "openai");
    assert.equal(getCloudSpeechKeyName("elevenlabs"), "elevenlabs");
    assert.equal(getCloudSpeechKeyName("browser"), "");
});

test("OpenAI speech request uses the official host and selected voice", () => {
    const request = buildCloudSpeechRequest({
        provider: "openai",
        text: "Hello there",
        settings: { openAiVoice: "nova", rate: 1.2, openaiBaseUrl: "https://api.meta.ai/v1" },
        apiKey: "test-key",
    });
    assert.equal(request.url, "https://api.openai.com/v1/audio/speech");
    assert.equal(request.headers.Authorization, "Bearer test-key");
    assert.equal(request.body.model, OPENAI_TTS_MODEL);
    assert.equal(request.body.voice, "nova");
    assert.equal(request.body.input, "Hello there");
    assert.equal(request.body.speed, 1.2);
    assert.equal(request.body.response_format, "mp3");
});

test("ElevenLabs speech request validates the voice id and key", () => {
    const request = buildCloudSpeechRequest({
        provider: "elevenlabs",
        text: "Hi",
        settings: { elevenLabsVoiceId: "21m00Tcm4TlvDq8ikWAM" },
        apiKey: "test-key",
    });
    assert.equal(request.url, "https://api.elevenlabs.io/v1/text-to-speech/21m00Tcm4TlvDq8ikWAM?output_format=mp3_44100_128");
    assert.equal(request.headers["xi-api-key"], "test-key");
    assert.equal(request.body.model_id, ELEVENLABS_MODEL);
    assert.throws(() => buildCloudSpeechRequest({ provider: "elevenlabs", text: "Hi", settings: { elevenLabsVoiceId: "../bad" }, apiKey: "k" }), /voice ID/);
    assert.throws(() => buildCloudSpeechRequest({ provider: "elevenlabs", text: "Hi", settings: { elevenLabsVoiceId: "abc" }, apiKey: "" }), /API key/);
    assert.throws(() => buildCloudSpeechRequest({ provider: "openai", text: "Hi", apiKey: "" }), /API key/);
    assert.throws(() => buildCloudSpeechRequest({ provider: "openai", text: "   ", apiKey: "k" }), /no text/);
    assert.throws(() => buildCloudSpeechRequest({ provider: "bogus", text: "Hi", apiKey: "k" }), /Unsupported/);
});
