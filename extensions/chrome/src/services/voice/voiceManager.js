import { splitSpeechText } from "../ai/providerUtils.cjs";
import voiceUtils from "./voiceUtils.cjs";
import speechUtils from "./voiceSynthesisUtils.cjs";
import storageManager from "../storage/storageManager";
import { StorageCategoryEnum } from "../storage/enums";

const { selectPreferredVoice, normalizeSpeechSettings, extractTranscript } = voiceUtils;
const { buildCloudSpeechRequest, getCloudSpeechKeyName } = speechUtils;

let recognitionInstance = null;
let speechGeneration = 0;
let speechWaiters = [];
let activeAudio = null;
let stopActiveAudioPlayback = null;

function settleSpeech(value) {
    const waiters = speechWaiters;
    speechWaiters = [];
    waiters.forEach((resolve) => resolve(value));
}

function stopActiveAudio() {
    if (activeAudio) {
        try { activeAudio.pause(); activeAudio.currentTime = 0; } catch (_) { /* already stopped */ }
        activeAudio = null;
    }
    const stop = stopActiveAudioPlayback;
    stopActiveAudioPlayback = null;
    if (stop) stop();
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

function mergeVoiceOptions(prefs, settings) {
    const options = { ...prefs };
    for (const key of ["voiceProvider", "voiceModelId", "openAiVoice", "elevenLabsVoiceId", "voiceName", "rate", "volume", "openai", "elevenlabs", "enabled"]) {
        const value = settings[key];
        if (value === undefined || value === null) continue;
        if ((key === "rate" || key === "volume") && !Number.isFinite(Number(value))) continue;
        if (typeof value === "string" && !value.trim()) continue;
        options[key] = value;
    }
    return options;
}

async function readVoicePreferences() {
    try {
        const prefs = await storageManager.getCategoryValues(StorageCategoryEnum.Preferences);
        return prefs && typeof prefs === "object" ? prefs : {};
    } catch (_) {
        return {};
    }
}

async function getSpeechKey(provider, settings) {
    const keyName = getCloudSpeechKeyName(provider);
    if (!keyName) return "";
    const override = String(settings[keyName] || "").trim();
    if (override) return override;
    try {
        return String(await storageManager.getValue(StorageCategoryEnum.ApiKeys, keyName) || "").trim();
    } catch (_) {
        return "";
    }
}

async function playAudioBlob(blob, volume) {
    const url = URL.createObjectURL(blob);
    const audio = new window.Audio(url);
    activeAudio = audio;
    let playbackError = null;
    try {
        audio.volume = Math.min(1, Math.max(0, Number.isFinite(Number(volume)) ? Number(volume) : 1));
        await new Promise((resolve) => {
            let done = false;
            const finish = () => {
                if (done) return;
                done = true;
                if (stopActiveAudioPlayback === finish) stopActiveAudioPlayback = null;
                resolve();
            };
            stopActiveAudioPlayback = finish;
            audio.onended = finish;
            audio.onerror = () => { playbackError = new Error("Chrome could not play the generated speech audio."); finish(); };
            audio.play().catch((error) => {
                playbackError = new Error(error?.name === "NotAllowedError"
                    ? "Chrome blocked audio playback. Click the Trust5 panel and try the voice again."
                    : "Chrome could not play the generated speech audio.");
                finish();
            });
        });
    } finally {
        if (activeAudio === audio) activeAudio = null;
        URL.revokeObjectURL(url);
    }
    if (playbackError) throw playbackError;
}

/**
 * Speak words and sentences with a user-selected cloud voice: OpenAI TTS or
 * ElevenLabs. The API key is read from local extension storage and sent only
 * to the official provider host.
 */
async function speakCloud(text, settings, provider) {
    if (typeof window === "undefined" || typeof window.Audio === "undefined") return false;
    const chunks = splitSpeechText(text);
    if (!chunks.length) return false;
    const label = provider === "elevenlabs" ? "ElevenLabs" : "OpenAI TTS";
    const apiKey = await getSpeechKey(provider, settings);
    const speechSettings = normalizeSpeechSettings({ ...settings, enabled: true });
    const generation = ++speechGeneration;
    stopActiveAudio();
    settleSpeech(false);

    for (const chunk of chunks) {
        if (generation !== speechGeneration) return false;
        const request = buildCloudSpeechRequest({ provider, text: chunk, settings, apiKey });
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 60000);
        let response;
        try {
            response = await fetch(request.url, {
                method: "POST",
                headers: request.headers,
                body: JSON.stringify(request.body),
                signal: controller.signal,
            });
        } catch (error) {
            clearTimeout(timeout);
            if (error?.name === "AbortError") throw new Error(label + " took too long to answer. Check your connection and try again.");
            if (generation !== speechGeneration) return false;
            throw new Error("Could not reach " + label + ": " + (error?.message || "network error"));
        }
        clearTimeout(timeout);
        if (generation !== speechGeneration) return false;
        if (!response.ok) {
            let detail = "";
            try {
                const raw = await response.text();
                try {
                    const data = JSON.parse(raw);
                    detail = data?.error?.message || data?.error || data?.detail?.message || data?.detail || raw;
                } catch (_) { detail = raw; }
            } catch (_) { /* keep status text */ }
            throw new Error(label + " returned " + response.status + ": " + String(detail || response.statusText || "request failed").slice(0, 300));
        }
        const blob = await response.blob();
        if (generation !== speechGeneration) return false;
        await playAudioBlob(blob, speechSettings.volume);
        if (generation !== speechGeneration) return false;
    }
    return true;
}

export async function speak(text, settings = {}) {
    if (!settings.enabled) return false;
    // Voice provider, voice choice and speed come from saved settings. Callers
    // such as chat only pass the text and output options.
    const prefs = await readVoicePreferences();
    const options = mergeVoiceOptions(prefs, settings);
    const provider = String(options.voiceProvider || "browser").trim().toLowerCase();
    if (speechUtils.CLOUD_SPEECH_PROVIDERS.includes(provider)) {
        return speakCloud(text, options, provider);
    }
    settings = options;

    if (typeof window === "undefined" || !window.speechSynthesis ||
        typeof window.SpeechSynthesisUtterance === "undefined") return false;

    const synthesis = window.speechSynthesis;
    const generation = ++speechGeneration;
    stopActiveAudio();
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
    stopActiveAudio();
    settleSpeech(false);
    if (typeof window !== "undefined" && window.speechSynthesis) window.speechSynthesis.cancel();
}
