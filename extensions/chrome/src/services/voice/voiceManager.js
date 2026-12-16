import { splitSpeechText } from "../ai/providerUtils.cjs";
import voiceUtils from "./voiceUtils.cjs";
import storageManager from "../storage/storageManager";
import { StorageCategoryEnum } from "../storage/enums";

const { selectPreferredVoice, normalizeSpeechSettings, extractTranscript } = voiceUtils;

let recognitionInstance = null;
let speechGeneration = 0;
let speechAbortController = null;
let currentAudio = null;
let currentAudioUrl = null;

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

async function playRemoteSpeech(text, settings, generation) {
    const provider = settings.voiceProvider;
    const keyName = provider === "elevenlabs" ? "elevenlabs" : "openai";
    const key = settings[keyName] || await storageManager.getValue(StorageCategoryEnum.ApiKeys, keyName);
    if (!key) throw new Error("Add the " + (provider === "elevenlabs" ? "ElevenLabs" : "OpenAI") + " API key in Trust5 settings to use this voice.");
    if (provider === "elevenlabs" && !String(settings.elevenLabsVoiceId || "").trim()) throw new Error("Add an ElevenLabs Voice ID in Trust5 voice settings.");
    const controller = new AbortController();
    speechAbortController = controller;
    const isElevenLabs = provider === "elevenlabs";
    const url = isElevenLabs
        ? "https://api.elevenlabs.io/v1/text-to-speech/" + encodeURIComponent(settings.elevenLabsVoiceId.trim())
        : "https://api.openai.com/v1/audio/speech";
    const response = await fetch(url, {
        method: "POST", signal: controller.signal,
        headers: { "Content-Type": "application/json", ...(isElevenLabs ? { "xi-api-key": key } : { Authorization: "Bearer " + key }) },
        body: JSON.stringify(isElevenLabs
            ? { text, model_id: "eleven_multilingual_v2", voice_settings: { stability: 0.5, similarity_boost: 0.75 } }
            : { model: "tts-1", voice: settings.openAiVoice || "alloy", input: text, response_format: "mp3" }),
    });
    if (!response.ok) {
        const detail = (await response.text()).slice(0, 300);
        throw new Error((isElevenLabs ? "ElevenLabs" : "OpenAI TTS") + " returned HTTP " + response.status + (detail ? ": " + detail : ""));
    }
    if (generation !== speechGeneration) return false;
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    currentAudioUrl = objectUrl;
    const audio = new Audio(objectUrl);
    currentAudio = audio;
    const normalized = normalizeSpeechSettings(settings);
    audio.playbackRate = normalized.rate;
    audio.volume = normalized.volume;
    try {
        await new Promise((resolve, reject) => {
            const cleanup = () => controller.signal.removeEventListener("abort", onAbort);
            const onAbort = () => { cleanup(); reject(new DOMException("Speech cancelled.", "AbortError")); };
            audio.onended = () => { cleanup(); resolve(); };
            audio.onerror = () => { cleanup(); reject(new Error("The generated voice audio could not be played.")); };
            controller.signal.addEventListener("abort", onAbort, { once: true });
            audio.play().catch((error) => { cleanup(); reject(error); });
        });
    } finally {
        if (currentAudio === audio) currentAudio = null;
        if (currentAudioUrl === objectUrl) { URL.revokeObjectURL(objectUrl); currentAudioUrl = null; }
        if (speechAbortController === controller) speechAbortController = null;
    }
    return true;
}

export async function speak(text, settings = {}) {
    if (!settings.enabled) return false;
    if (settings.voiceProvider === "elevenlabs" || settings.voiceProvider === "openai") {
        const generation = ++speechGeneration;
        speechAbortController?.abort();
        speechAbortController = null;
        if (currentAudio) { currentAudio.pause(); currentAudio = null; }
        if (currentAudioUrl) { URL.revokeObjectURL(currentAudioUrl); currentAudioUrl = null; }
        const chunks = splitSpeechText(text);
        if (chunks.length > 10) throw new Error("This voice provider supports up to ten speech chunks per reply; shorten the text to avoid silent truncation.");
        if (!chunks.length) return false;
        for (const chunk of chunks) {
            if (generation !== speechGeneration) return false;
            await playRemoteSpeech(chunk, settings, generation);
        }
        return true;
    }
    if (typeof window === "undefined" || !window.speechSynthesis ||
        typeof window.SpeechSynthesisUtterance === "undefined") return false;

    const synthesis = window.speechSynthesis;
    const generation = ++speechGeneration;
    synthesis.cancel();

    const voices = await loadVoices(synthesis);
    if (generation !== speechGeneration) return false;
    const speechSettings = normalizeSpeechSettings(settings);
    const preferred = selectPreferredVoice(voices, speechSettings.voiceName);
    const chunks = splitSpeechText(text);
    for (const chunk of chunks) {
        if (generation !== speechGeneration) return false;
        const utterance = new window.SpeechSynthesisUtterance(chunk);
        if (preferred) utterance.voice = preferred;
        utterance.rate = speechSettings.rate;
        utterance.volume = speechSettings.volume;
        synthesis.speak(utterance);
    }
    return chunks.length > 0;
}

export function cancelSpeech() {
    speechGeneration += 1;
    speechAbortController?.abort();
    speechAbortController = null;
    if (currentAudio) { currentAudio.pause(); currentAudio = null; }
    if (currentAudioUrl) { URL.revokeObjectURL(currentAudioUrl); currentAudioUrl = null; }
    if (typeof window !== "undefined" && window.speechSynthesis) window.speechSynthesis.cancel();
}
