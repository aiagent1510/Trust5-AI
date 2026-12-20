import { splitSpeechText } from "../ai/providerUtils.cjs";
import voiceUtils from "./voiceUtils.cjs";

const { selectPreferredVoice, normalizeSpeechSettings, extractTranscript } = voiceUtils;

let recognitionInstance = null;
let speechGeneration = 0;
let speechWaiters = [];

function settleSpeech(value) {
    const waiters = speechWaiters;
    speechWaiters = [];
    waiters.forEach((resolve) => resolve(value));
}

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
        const transcript = extractTranscript(event.results, event.resultIndex);
        if (transcript.finalText || transcript.interimText) onTranscript?.(transcript);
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
    settleSpeech(false);

    const voices = await loadVoices(synthesis);
    if (generation !== speechGeneration) return false;
    const speechSettings = normalizeSpeechSettings(settings);
    const preferred = selectPreferredVoice(voices, speechSettings.voiceName);
    const chunks = splitSpeechText(text);
    if (!chunks.length) return false;
    return new Promise((resolve) => {
        let settled = false;
        const finish = (value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(value);
        };
        // Chrome can drop the end event for a cancelled or very long utterance.
        // Resolve on a safe limit so voice chat can listen again.
        const timer = setTimeout(() => {
            const index = speechWaiters.indexOf(finish);
            if (index >= 0) speechWaiters.splice(index, 1);
            finish(false);
        }, Math.min(120000, Math.max(15000, chunks.join(" ").length * 90)));
        speechWaiters.push(finish);
        chunks.forEach((chunk, index) => {
            if (generation !== speechGeneration) return;
            const utterance = new window.SpeechSynthesisUtterance(chunk);
            if (preferred) utterance.voice = preferred;
            utterance.rate = speechSettings.rate;
            utterance.volume = speechSettings.volume;
            if (index === chunks.length - 1) {
                utterance.onend = () => { if (generation === speechGeneration) settleSpeech(true); };
                utterance.onerror = () => { if (generation === speechGeneration) settleSpeech(true); };
            }
            synthesis.speak(utterance);
        });
    });
}

export function cancelSpeech() {
    speechGeneration += 1;
    settleSpeech(false);
    if (typeof window !== "undefined" && window.speechSynthesis) window.speechSynthesis.cancel();
}
