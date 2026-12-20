function normalizeVoiceTranscript(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
}

function shouldAutoSend({ text, isOperating } = {}) {
    return normalizeVoiceTranscript(text).length > 0 && !isOperating;
}

function describeVoiceError(code) {
    const messages = {
        "not-allowed": "Microphone access is blocked. Allow the microphone for Trust5 in Chrome, then try again.",
        "service-not-allowed": "Chrome speech recognition is blocked in this browser.",
        "audio-capture": "No microphone was found. Connect a microphone and try again.",
        "network": "Speech recognition needs a network connection. Check your connection and try again.",
        "language-not-supported": "Speech recognition does not support your browser language.",
    };
    return messages[code] || "Voice chat stopped: " + (code || "unknown error") + ".";
}

function voicePhaseLabel(phase) {
    if (phase === "listening") return "Listening… speak now";
    if (phase === "thinking") return "Trust5 is thinking…";
    if (phase === "speaking") return "Trust5 is speaking…";
    return "Voice chat";
}

module.exports = { normalizeVoiceTranscript, shouldAutoSend, describeVoiceError, voicePhaseLabel };
