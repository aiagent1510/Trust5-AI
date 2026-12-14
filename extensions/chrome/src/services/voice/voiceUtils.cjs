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

module.exports = { selectPreferredVoice, normalizeSpeechSettings, extractTranscript, parseLiveTranscriptEvent };
