function validateLiveSessionUrl(value) {
    let url;
    try {
        url = new URL(String(value || "").trim());
    } catch (_) {
        throw new Error("Enter a valid HTTPS live voice server URL, or use localhost for a local server.");
    }
    const isLoopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
    if (url.username || url.password || url.hash ||
        (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback))) {
        throw new Error("For safety, live voice URLs must use HTTPS. Plain HTTP is allowed only for localhost or 127.0.0.1.");
    }
    return url.toString();
}

function selectPreferredVoice(voices, voiceName) {
    const available = Array.isArray(voices) ? voices : [];
    return available.find((voice) => voice.name === voiceName) ||
        available.find((voice) => voice.lang === "en-GB") ||
        available.find((voice) => String(voice.lang || "").startsWith("en-")) || null;
}

function normalizeSpeechSettings(settings = {}) {
    const rate = Number(settings.rate);
    const volume = Number(settings.volume);
    return {
        enabled: settings.enabled === true,
        voiceName: String(settings.voiceName || ""),
        rate: Math.min(2, Math.max(0.5, Number.isFinite(rate) && rate !== 0 ? rate : 1)),
        volume: Math.min(1, Math.max(0, Number.isFinite(volume) ? volume : 1)),
    };
}

function extractTranscript(results, startIndex = 0) {
    let finalText = "";
    let interimText = "";
    const start = Math.max(0, Number(startIndex) || 0);
    for (let i = start; i < (results?.length || 0); i++) {
        const result = results[i];
        if (!result || !result[0]) continue;
        if (result.isFinal) finalText += (result[0].transcript || "");
        else interimText += (result[0].transcript || "");
    }
    return { finalText: finalText.trim(), interimText: interimText.trim() };
}

function parseLiveTranscriptEvent(event) {
    if (!event || typeof event.delta !== "string" || !event.delta) return null;
    if (event.type === "session.input_transcript.delta") {
        return { role: "user", delta: event.delta, startMs: Number(event.start_ms) || 0, endMs: Number(event.end_ms) || 0 };
    }
    if (event.type === "session.output_transcript.delta") {
        return { role: "assistant", delta: event.delta, startMs: Number(event.start_ms) || 0, endMs: Number(event.end_ms) || 0 };
    }
    return null;
}

function createVoiceTranscriptMessages(user, assistant) {
    const userText = String(user || "").trim().slice(0, 6000);
    const assistantText = String(assistant || "").trim().slice(0, 6000);
    const messages = [];
    if (userText) messages.push({ type: "user", content: "[Live voice transcript] " + userText });
    if (assistantText) messages.push({ type: "sidekick", content: assistantText });
    return messages;
}

module.exports = { validateLiveSessionUrl, selectPreferredVoice, normalizeSpeechSettings, extractTranscript, parseLiveTranscriptEvent, createVoiceTranscriptMessages };
