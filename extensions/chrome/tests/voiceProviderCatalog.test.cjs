const test = require("node:test");
const assert = require("node:assert/strict");
const {
    VOICE_PROVIDERS,
    searchVoiceCatalog,
    getVoiceProvider,
    getVoiceModel,
    defaultVoiceModelId,
} = require("../src/services/voice/voiceProviderCatalog.cjs");

test("voice catalog has unique provider ids and at least one model per provider", () => {
    assert.ok(VOICE_PROVIDERS.length >= 25);
    const ids = VOICE_PROVIDERS.map((provider) => provider.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const provider of VOICE_PROVIDERS) {
        assert.ok(provider.label, provider.id + " needs a label");
        assert.ok(provider.free, provider.id + " needs free tier text");
        assert.ok(Array.isArray(provider.models) && provider.models.length > 0, provider.id + " needs models");
        for (const model of provider.models) {
            assert.ok(model.id && model.label, provider.id + " has an invalid model");
        }
    }
});

test("EasyVoice catalog entry matches the MCP connection file", () => {
    const easy = getVoiceProvider("easyvoice");
    assert.equal(easy.baseUrl, "https://easyvoice.ae/api/mcp");
    assert.match(easy.protocol, /MCP Streamable HTTP/);
    assert.equal(easy.keyName, "voice_api_key");
    assert.match(easy.keyHeader, /Authorization: Bearer/);
    assert.match(easy.free, /14 of 76 voices/);
    assert.match(easy.free, /5,000 chars\/day/);
    assert.match(easy.notes, /Kokoro/);
    assert.equal(getVoiceModel("easyvoice", "af_aoede").free, true);
    assert.equal(defaultVoiceModelId("easyvoice"), "af_aoede");
});

test("voice catalog search matches provider names, free tiers, APIs and models", () => {
    assert.equal(searchVoiceCatalog("").length, VOICE_PROVIDERS.length);
    const easy = searchVoiceCatalog("easyvoice");
    assert.ok(easy.some((provider) => provider.id === "easyvoice"));
    const kokoro = searchVoiceCatalog("kokoro");
    assert.ok(kokoro.some((provider) => provider.id === "easyvoice"));
    assert.ok(kokoro.some((provider) => provider.id === "kokoro-local"));
    const edge = searchVoiceCatalog("read aloud");
    assert.deepEqual(edge.map((provider) => provider.id), ["edge-tts"]);
    const arabic = searchVoiceCatalog("arabic");
    assert.ok(arabic.some((provider) => provider.id === "easyvoice"));
    assert.ok(arabic.some((provider) => provider.id === "groq"));
    const piperModel = searchVoiceCatalog("en_GB-alan-medium");
    assert.deepEqual(piperModel.map((provider) => provider.id), ["piper"]);
    assert.equal(piperModel[0].models.length, 1);
    assert.equal(searchVoiceCatalog("no-such-provider-xyz").length, 0);
    assert.equal(getVoiceProvider("elevenlabs").keyName, "elevenlabs");
    assert.equal(getVoiceProvider("openai").keyName, "openai");
    assert.equal(getVoiceProvider("browser").keyRequired, false);
});
