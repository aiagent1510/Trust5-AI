const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const babel = require("@babel/core");

function loadVoiceManager(keys = {}) {
    const source = fs.readFileSync(path.join(__dirname, "../src/services/voice/voiceManager.js"), "utf8");
    const compiled = babel.transformSync(source, { presets: [[require.resolve("@babel/preset-env"), { targets: { node: "current" }, modules: "commonjs" }]] }).code;
    const mod = new Module(path.join(__dirname, "voiceManager.generated.cjs"), module);
    mod.filename = path.join(__dirname, "voiceManager.generated.cjs");
    mod.paths = module.paths;
    mod.require = (id) => {
        if (id === "../storage/storageManager") return { getValue: async (_category, key) => keys[key] || "" };
        if (id === "../storage/enums") return { StorageCategoryEnum: { ApiKeys: "api-keys" } };
        if (id === "../ai/providerUtils.cjs") return require("../src/services/ai/providerUtils.cjs");
        if (id === "./voiceUtils.cjs") return require("../src/services/voice/voiceUtils.cjs");
        return require(id);
    };
    mod._compile(compiled, mod.filename);
    return mod.exports;
}

class FakeAudio {
    constructor(url) { this.url = url; this.volume = 1; this.playbackRate = 1; this.onended = null; this.onerror = null; }
    play() { setImmediate(() => this.onended?.()); return Promise.resolve(); }
    pause() {}
}

test("ElevenLabs speech uses its API key header and voice ID path without real network access", async () => {
    const originalFetch = global.fetch, originalAudio = global.Audio;
    const requests = [];
    global.Audio = FakeAudio;
    global.fetch = async (url, options) => { requests.push({ url: String(url), headers: options.headers, body: JSON.parse(options.body) }); return new Response("fake-audio", { status: 200 }); };
    try {
        const voice = loadVoiceManager({ elevenlabs: "test-elevenlabs-key" });
        assert.equal(await voice.speak("Hello from Trust5.", { enabled: true, voiceProvider: "elevenlabs", elevenLabsVoiceId: "voice/123", rate: 1, volume: 1 }), true);
        assert.equal(requests.length, 1);
        assert.equal(requests[0].url, "https://api.elevenlabs.io/v1/text-to-speech/voice%2F123");
        assert.equal(requests[0].headers["xi-api-key"], "test-elevenlabs-key");
        assert.equal(requests[0].url.includes("test-elevenlabs-key"), false);
        assert.equal(requests[0].body.model_id, "eleven_multilingual_v2");
    } finally { global.fetch = originalFetch; global.Audio = originalAudio; }
});

test("OpenAI speech uses the saved OpenAI key and configured voice", async () => {
    const originalFetch = global.fetch, originalAudio = global.Audio;
    let request;
    global.Audio = FakeAudio;
    global.fetch = async (url, options) => { request = { url: String(url), headers: options.headers, body: JSON.parse(options.body) }; return new Response("fake-audio", { status: 200 }); };
    try {
        const voice = loadVoiceManager({ openai: "test-openai-key" });
        assert.equal(await voice.speak("Testing one two three.", { enabled: true, voiceProvider: "openai", openAiVoice: "nova" }), true);
        assert.equal(request.url, "https://api.openai.com/v1/audio/speech");
        assert.equal(request.headers.Authorization, "Bearer test-openai-key");
        assert.equal(request.body.voice, "nova");
    } finally { global.fetch = originalFetch; global.Audio = originalAudio; }
});

test("remote speech fails clearly when its API key is not configured", async () => {
    const voice = loadVoiceManager();
    await assert.rejects(voice.speak("test", { enabled: true, voiceProvider: "elevenlabs", elevenLabsVoiceId: "voice-id" }), /ElevenLabs API key/);
});
