import { splitSpeechText } from "../ai/providerUtils.cjs";

let recognitionInstance = null;
let speechGeneration = 0;

export function getVoiceCapabilities() {
    if (typeof window === "undefined") return { speechInput: false, speechOutput: false };
    return {
        speechInput: !!(window.SpeechRecognition || window.webkitSpeechRecognition),
        speechOutput: !!window.speechSynthesis && typeof window.SpeechSynthesisUtterance !== "undefined",
    };
}

export function stopListening() {
    const recognition = recognitionInstance;
    recognitionInstance = null;
    if (!recognition) return false;
    recognition.onresult = null;
    recognition.onerror = null;
    recognition.onend = null;
    try { recognition.stop(); } catch (_) { /* already stopped */ }
    return true;
}

/**
 * Start browser speech recognition. The caller owns permission prompts and UI
 * state; this service only normalises browser events into transcript callbacks.
 */
export function startListening({ language, continuous = false, onTranscript, onError, onEnd } = {}) {
    const SpeechRecognition = typeof window !== "undefined"
        ? (window.SpeechRecognition || window.webkitSpeechRecognition)
        : null;
    if (!SpeechRecognition) throw new Error("Speech recognition is not available in this version of Chrome.");
    stopListening();

    const recognition = new SpeechRecognition();
    recognition.lang = language || "en-GB";
    recognition.interimResults = true;
    recognition.continuous = !!continuous;
    recognition.onresult = (event) => {
        let finalText = "";
        let interimText = "";
        for (let i = event.resultIndex; i < event.results.length; i++) {
            const result = event.results[i];
            if (!result || !result[0]) continue;
            if (result.isFinal) finalText += result[0].transcript || "";
            else interimText += result[0].transcript || "";
        }
        if (finalText.trim() || interimText.trim()) {
            onTranscript?.({ finalText: finalText.trim(), interimText: interimText.trim() });
        }
    };
    recognition.onerror = (event) => {
        if (event.error !== "no-speech" && event.error !== "aborted") onError?.(event.error || "unknown");
    };
    recognition.onend = () => {
        // Chrome may end a continuous session after a silence window. Restart
        // only while this recognition instance is still the active one.
        if (recognitionInstance === recognition && continuous) {
            setTimeout(() => {
                if (recognitionInstance === recognition) {
                    try { recognition.start(); } catch (_) {
                        recognitionInstance = null;
                        onEnd?.();
                    }
                }
            }, 180);
            return;
        }
        if (recognitionInstance === recognition) recognitionInstance = null;
        onEnd?.();
    };
    recognitionInstance = recognition;
    try {
        recognition.start();
    } catch (error) {
        recognitionInstance = null;
        throw error;
    }
    return recognition;
}

function loadVoices(synthesis, timeoutMs = 700) {
    const voices = synthesis.getVoices();
    if (voices.length) return Promise.resolve(voices);
    return new Promise((resolve) => {
        let settled = false;
        const finish = () => {
            if (settled) return;
            settled = true;
            synthesis.removeEventListener?.("voiceschanged", finish);
            clearTimeout(timer);
            resolve(synthesis.getVoices());
        };
        const timer = setTimeout(finish, timeoutMs);
        synthesis.addEventListener?.("voiceschanged", finish, { once: true });
    });
}

export async function speak(text, settings = {}) {
    if (typeof window === "undefined" || !window.speechSynthesis ||
        typeof window.SpeechSynthesisUtterance === "undefined" || !settings.enabled) return false;

    const synthesis = window.speechSynthesis;
    const generation = ++speechGeneration;
    synthesis.cancel();

    const voices = await loadVoices(synthesis);
    if (generation !== speechGeneration) return false;
    const selected = voices.find((voice) => voice.name === settings.voiceName);
    const preferred = selected || voices.find((voice) => voice.lang === "en-GB") ||
        voices.find((voice) => String(voice.lang || "").startsWith("en-"));
    const chunks = splitSpeechText(text);
    for (const chunk of chunks) {
        if (generation !== speechGeneration) return false;
        const utterance = new window.SpeechSynthesisUtterance(chunk);
        if (preferred) utterance.voice = preferred;
        utterance.rate = Math.min(2, Math.max(0.5, Number(settings.rate) || 1));
        utterance.volume = Math.min(1, Math.max(0, settings.volume ?? 1));
        synthesis.speak(utterance);
    }
    return chunks.length > 0;
}

export function cancelSpeech() {
    speechGeneration += 1;
    if (typeof window !== "undefined" && window.speechSynthesis) window.speechSynthesis.cancel();
}
