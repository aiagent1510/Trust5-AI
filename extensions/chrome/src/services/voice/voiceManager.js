import { splitSpeechText } from "../ai/providerUtils.cjs";
import voiceUtils from "./voiceUtils.cjs";
import storageManager from "../storage/storageManager";
import { StorageCategoryEnum as C } from "../storage/enums";
import { getCompanionSecret } from "../work/companionClient";
import modelProfileUtils from "../ai/modelProfiles.cjs";
const { modelProfileSecretName } = modelProfileUtils;

const { selectPreferredVoice, normalizeSpeechSettings, extractTranscript } = voiceUtils;

let recognitionInstance = null;
let speechGeneration = 0;
let currentSpeechController = null;
let stopCurrentAudio = null;

export function getVoiceCapabilities() {
    if (typeof window === "undefined") return { speechInput: false, speechOutput: false, remoteSpeechOutput: true };
    return {
        speechInput: !!(window.SpeechRecognition || window.webkitSpeechRecognition),
        speechOutput: !!window.speechSynthesis && typeof window.SpeechSynthesisUtterance !== "undefined",
        remoteSpeechOutput: typeof window.Audio === "function" && typeof URL?.createObjectURL === "function",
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

async function readSpeechKey(settings, keyName) {
    if (typeof settings[keyName] === "string" && settings[keyName].trim()) return settings[keyName].trim();
    const localValue = await storageManager.getValue(C.ApiKeys, keyName);
    if (typeof localValue === "string" && localValue.trim()) return localValue.trim();
    const activeProfile = Array.isArray(settings.modelProfiles)
        ? settings.modelProfiles.find((profile) => profile?.id === settings.activeModelProfileId && profile.provider === keyName)
        : null;
    try {
        if (activeProfile?.id) {
            const profileValue = await getCompanionSecret(modelProfileSecretName(keyName, activeProfile.id));
            if (typeof profileValue === "string" && profileValue.trim()) return profileValue.trim();
        }
        const protectedValue = await getCompanionSecret(keyName);
        if (typeof protectedValue === "string" && protectedValue.trim()) return protectedValue.trim();
    } catch (_) {
        // A legacy browser-profile key remains usable if the Companion is offline.
    }
    return "";
}

async function requestSpeechAudio(provider, text, settings, signal) {
    if (provider === "openai") {
        const key = await readSpeechKey(settings, "openai");
        if (!key) throw new Error("Add an OpenAI API key in Trust5 settings to use OpenAI speech.");
        const response = await fetch("https://api.openai.com/v1/audio/speech", {
            method: "POST",
            headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
            body: JSON.stringify({
                model: settings.openAiTtsModel || "gpt-4o-mini-tts",
                voice: settings.openAiVoice || "alloy",
                input: text,
                response_format: "mp3",
                speed: normalizeSpeechSettings(settings).rate,
            }),
            signal,
            cache: "no-store",
        });
        if (!response.ok) {
            const detail = (await response.text()).slice(0, 400);
            throw new Error("OpenAI speech returned HTTP " + response.status + ": " + detail);
        }
        return response.blob();
    }

    if (provider === "elevenlabs") {
        const key = await readSpeechKey(settings, "elevenlabs");
        if (!key) throw new Error("Add an ElevenLabs API key in Trust5 settings to use ElevenLabs speech.");
        const voiceId = String(settings.elevenLabsVoiceId || "").trim();
        if (!voiceId) throw new Error("Enter your ElevenLabs Voice ID in Trust5 settings.");
        const response = await fetch("https://api.elevenlabs.io/v1/text-to-speech/" + encodeURIComponent(voiceId), {
            method: "POST",
            headers: { "xi-api-key": key, "Content-Type": "application/json", Accept: "audio/mpeg" },
            body: JSON.stringify({
                text,
                model_id: settings.elevenLabsModel || "eleven_multilingual_v2",
                voice_settings: { stability: 0.5, similarity_boost: 0.75, style: 0, speed: Math.min(1.2, Math.max(0.7, normalizeSpeechSettings(settings).rate)), use_speaker_boost: true },
            }),
            signal,
            cache: "no-store",
        });
        if (!response.ok) {
            const detail = (await response.text()).slice(0, 400);
            throw new Error("ElevenLabs speech returned HTTP " + response.status + ": " + detail);
        }
        return response.blob();
    }
    throw new Error("Unsupported speech provider: " + provider);
}

function playAudioBlob(blob, generation, settings = {}) {
    return new Promise((resolve, reject) => {
        if (generation !== speechGeneration) return resolve(false);
        const url = URL.createObjectURL(blob);
        const audio = new Audio(url);
        audio.volume = normalizeSpeechSettings(settings).volume;
        let settled = false;
        const finish = (result, error = null) => {
            if (settled) return;
            settled = true;
            audio.onended = null;
            audio.onerror = null;
            if (stopCurrentAudio === cancel) stopCurrentAudio = null;
            try { audio.pause(); } catch (_) {}
            try { audio.removeAttribute("src"); audio.load(); } catch (_) {}
            URL.revokeObjectURL(url);
            if (error) reject(error);
            else resolve(result);
        };
        const cancel = () => finish(false);
        stopCurrentAudio = cancel;
        audio.onended = () => finish(true);
        audio.onerror = () => finish(false, new Error("Trust5 could not play the generated speech audio."));
        audio.play().catch((error) => finish(false, new Error("Speech playback failed: " + error.message)));
    });
}

async function speakWithProvider(text, settings, provider, generation) {
    const chunks = splitSpeechText(text);
    if (!chunks.length) return false;
    for (const chunk of chunks) {
        if (generation !== speechGeneration) return false;
        const controller = new AbortController();
        currentSpeechController = controller;
        const timeout = setTimeout(() => controller.abort(), 45000);
        try {
            const blob = await requestSpeechAudio(provider, chunk, settings, controller.signal);
            if (generation !== speechGeneration) return false;
            if (!blob || !blob.size) throw new Error("The speech provider returned an empty audio file.");
            const played = await playAudioBlob(blob, generation, settings);
            if (!played) return false;
        } catch (error) {
            if (generation !== speechGeneration || error?.name === "AbortError") return false;
            throw error;
        } finally {
            clearTimeout(timeout);
            if (currentSpeechController === controller) currentSpeechController = null;
        }
    }
    return true;
}

export async function speak(text, settings = {}) {
    if (!settings.enabled) return false;
    const provider = settings.voiceProvider || "browser";
    const generation = ++speechGeneration;
    currentSpeechController?.abort();
    stopCurrentAudio?.();

    if (provider === "openai" || provider === "elevenlabs") {
        if (typeof Audio === "undefined" || typeof URL?.createObjectURL !== "function") {
            throw new Error("This Chrome environment cannot play generated speech audio.");
        }
        return speakWithProvider(text, settings, provider, generation);
    }

    if (typeof window === "undefined" || !window.speechSynthesis ||
        typeof window.SpeechSynthesisUtterance === "undefined") return false;
    const synthesis = window.speechSynthesis;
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
    currentSpeechController?.abort();
    currentSpeechController = null;
    stopCurrentAudio?.();
    stopCurrentAudio = null;
    if (typeof window !== "undefined" && window.speechSynthesis) window.speechSynthesis.cancel();
}
