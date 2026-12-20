"use strict";

// Pure request builders for cloud text-to-speech providers. The official
// provider hosts are fixed here so a user's speech key never goes to another
// chat provider's base URL (the active model profile rewrites openaiBaseUrl).

const CLOUD_SPEECH_PROVIDERS = Object.freeze(["openai", "elevenlabs"]);
const OPENAI_TTS_URL = "https://api.openai.com/v1/audio/speech";
const OPENAI_TTS_MODEL = "gpt-4o-mini-tts";
const ELEVENLABS_TTS_BASE = "https://api.elevenlabs.io/v1/text-to-speech/";
const ELEVENLABS_MODEL = "eleven_multilingual_v2";

function buildCloudSpeechRequest({ provider, text, settings = {}, apiKey = "" } = {}) {
    const cleanText = String(text || "").trim();
    if (!cleanText) throw new Error("There is no text to speak.");
    const key = String(apiKey || "").trim();

    if (provider === "openai") {
        if (!key) throw new Error("Add your OpenAI API key in Trust5 settings to use OpenAI TTS.");
        const voice = String(settings.openAiVoice || "alloy").trim() || "alloy";
        const rate = Number(settings.rate);
        const body = {
            model: OPENAI_TTS_MODEL,
            voice,
            input: cleanText,
            response_format: "mp3",
        };
        if (Number.isFinite(rate) && rate !== 1) body.speed = Math.min(4, Math.max(0.25, rate));
        return {
            url: OPENAI_TTS_URL,
            headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
            body,
        };
    }

    if (provider === "elevenlabs") {
        if (!key) throw new Error("Add your ElevenLabs API key in Trust5 settings to use ElevenLabs voices.");
        const voiceId = String(settings.elevenLabsVoiceId || "").trim();
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(voiceId)) {
            throw new Error("Add an ElevenLabs voice ID in Trust5 settings to use ElevenLabs voices.");
        }
        return {
            url: ELEVENLABS_TTS_BASE + encodeURIComponent(voiceId) + "?output_format=mp3_44100_128",
            headers: { "Content-Type": "application/json", "xi-api-key": key },
            body: { text: cleanText, model_id: ELEVENLABS_MODEL },
        };
    }

    throw new Error("Unsupported cloud speech provider: " + provider);
}

function getCloudSpeechKeyName(provider) {
    if (provider === "elevenlabs") return "elevenlabs";
    if (provider === "openai") return "openai";
    return "";
}

module.exports = {
    CLOUD_SPEECH_PROVIDERS,
    OPENAI_TTS_MODEL,
    ELEVENLABS_MODEL,
    buildCloudSpeechRequest,
    getCloudSpeechKeyName,
};
