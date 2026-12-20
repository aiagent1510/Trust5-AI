"use strict";

// Pure request and event helpers for direct realtime voice sessions with
// Meta Muse Realtime Voice and xAI Grok Voice. Browser AudioContext and
// WebSocket code stays in liveVoiceClient.js so this file works in Node tests.

const MUSE_REALTIME_URL = "wss://api.meta.ai/v1/voice/realtime";
const MUSE_REALTIME_MODEL = "muse-realtime-voice-1.0";
const MUSE_DELEGATE_MODEL = "muse-ember-1.1";
const GROK_REALTIME_URL = "wss://api.x.ai/v1/realtime?model=grok-voice-latest";
const XAI_CLIENT_SECRETS_URL = "https://api.x.ai/v1/realtime/client_secrets";
const REALTIME_SAMPLE_RATE = 24000;
const DEFAULT_INSTRUCTIONS = "You are Trust5, a clear and helpful voice assistant. Keep answers short and easy to follow.";

function buildMuseHandshake({
    apiKey,
    instructions = "",
    voice = "",
    webSearch = false,
    model = MUSE_REALTIME_MODEL,
    delegateModel = MUSE_DELEGATE_MODEL,
} = {}) {
    const key = String(apiKey || "").trim();
    if (!key) throw new Error("Add your Meta Model API key in Trust5 settings to use Muse Realtime Voice.");
    const session = {
        instructions: String(instructions || DEFAULT_INSTRUCTIONS),
        audio: {
            input: {
                format: { type: "audio/pcm", rate: REALTIME_SAMPLE_RATE },
                turn_detection: {
                    create_response: true,
                    vad_settings: { type: "native_vad", endpointing_delay_ms: 600 },
                },
            },
            output: { format: { type: "audio/pcm", rate: REALTIME_SAMPLE_RATE } },
        },
    };
    if (String(voice || "").trim()) session.audio.output.voice = String(voice).trim();
    if (webSearch) {
        session.delegation = {
            type: "RESPONSES",
            responses: { model: String(delegateModel || MUSE_DELEGATE_MODEL), tools: [{ type: "web_search" }] },
        };
    }
    return { model: String(model || MUSE_REALTIME_MODEL), authorization: { access_token: key }, session };
}

function buildMuseClientEvent(type, fields = {}, eventId = "") {
    const id = String(eventId || ("evt_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10)));
    return { event_id: id, type: String(type), message: { type: String(type), ...fields } };
}

function buildGrokSessionUpdate({ instructions = "", voice = "eve", webSearch = false } = {}) {
    const session = {
        voice: String(voice || "eve"),
        instructions: String(instructions || DEFAULT_INSTRUCTIONS),
        turn_detection: { type: "server_vad" },
        audio: {
            input: {
                format: { type: "audio/pcm", rate: REALTIME_SAMPLE_RATE },
                transcription: { model: "grok-transcribe" },
            },
            output: { format: { type: "audio/pcm", rate: REALTIME_SAMPLE_RATE } },
        },
    };
    if (webSearch) session.tools = [{ type: "web_search" }];
    return { type: "session.update", session };
}

function buildXaiClientSecretRequest(apiKey, seconds = 300) {
    const key = String(apiKey || "").trim();
    if (!key) throw new Error("Add your xAI API key in Trust5 settings to use Grok Voice.");
    const lifetime = Math.min(3600, Math.max(60, Math.floor(Number(seconds) || 300)));
    return {
        url: XAI_CLIENT_SECRETS_URL,
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
        body: { expires_after: { seconds: lifetime } },
    };
}

function extractEphemeralToken(data) {
    if (!data) return "";
    const candidates = [
        data.value,
        data.client_secret?.value,
        typeof data.client_secret === "string" ? data.client_secret : "",
        data.secret,
        data.token,
    ];
    for (const candidate of candidates) {
        if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
    }
    return "";
}

function realtimeEventType(event) {
    if (!event || typeof event !== "object") return "";
    return String(event.type || event.message?.type || "");
}

function parseRealtimeAudioDelta(provider, event) {
    const type = realtimeEventType(event);
    if (type !== "response.output_audio.delta" && type !== "response.audio.delta") return "";
    const delta = provider === "muse"
        ? (event.message?.delta ?? event.delta)
        : (event.delta ?? event.message?.delta);
    return typeof delta === "string" ? delta : "";
}

function isRealtimeInterrupt(provider, event) {
    return realtimeEventType(event) === "input_audio_buffer.speech_started";
}

function createRealtimeTranscriptTracker(provider) {
    return { provider: String(provider || ""), user: "", assistant: "" };
}

function commonPrefixLength(left, right) {
    const a = String(left || "");
    const b = String(right || "");
    const limit = Math.min(a.length, b.length);
    let index = 0;
    while (index < limit && a[index] === b[index]) index += 1;
    return index;
}

/**
 * Turn one realtime event into a caption delta for the chat panel. Muse sends
 * incremental transcript deltas; Grok sends a cumulative "updated" event for
 * the user and deltas for the assistant, so the tracker keeps the spoken text
 * so far to emit only the new words.
 */
function trackRealtimeTranscript(provider, event, state) {
    const tracker = state || createRealtimeTranscriptTracker(provider);
    const type = realtimeEventType(event);
    const message = event?.message || {};
    const emit = (role, delta) => (delta ? { role, delta: String(delta) } : null);

    if (type === "input_audio_buffer.speech_started") {
        tracker.user = "";
        return null;
    }
    if (type === "response.created") {
        tracker.assistant = "";
        return null;
    }

    const incrementalUser = type === "conversation.item.input_audio_transcription.delta" ||
        type === "conversation.item.input_audio_transcription.updated" ||
        type === "conversation.item.input_audio_transcription.completed";
    if (incrementalUser) {
        // Muse already streamed the words as deltas; its completed event would repeat them.
        if (type === "conversation.item.input_audio_transcription.completed" && tracker.provider !== "grok") {
            tracker.user = "";
            return null;
        }
        const text = String(event.transcript ?? message.transcript ?? event.delta ?? message.delta ?? "");
        if (!text) return null;
        const cumulativeEvent = type !== "conversation.item.input_audio_transcription.delta" && tracker.provider === "grok";
        let delta = text;
        if (cumulativeEvent) {
            // Grok sends the whole transcript so far and may revise earlier words.
            delta = text.slice(commonPrefixLength(tracker.user, text));
            tracker.user = text;
        }
        if (type === "conversation.item.input_audio_transcription.completed" && tracker.provider === "grok") {
            tracker.user = "";
        }
        return emit("user", delta);
    }

    const assistantDelta = type === "response.output_audio_transcript.delta" || type === "response.audio_transcript.delta";
    if (assistantDelta) {
        const delta = String(message.delta ?? event.delta ?? "");
        if (!delta) return null;
        tracker.assistant += delta;
        return emit("assistant", delta);
    }
    const assistantDone = type === "response.output_audio_transcript.done" || type === "response.audio_transcript.done";
    if (assistantDone) {
        const full = String(message.transcript ?? event.transcript ?? "");
        if (!full) return null;
        const delta = full.slice(commonPrefixLength(tracker.assistant, full));
        tracker.assistant = full;
        return emit("assistant", delta);
    }
    return null;
}

module.exports = {
    MUSE_REALTIME_URL,
    MUSE_REALTIME_MODEL,
    MUSE_DELEGATE_MODEL,
    GROK_REALTIME_URL,
    XAI_CLIENT_SECRETS_URL,
    REALTIME_SAMPLE_RATE,
    DEFAULT_INSTRUCTIONS,
    buildMuseHandshake,
    buildMuseClientEvent,
    buildGrokSessionUpdate,
    buildXaiClientSecretRequest,
    extractEphemeralToken,
    realtimeEventType,
    parseRealtimeAudioDelta,
    isRealtimeInterrupt,
    createRealtimeTranscriptTracker,
    trackRealtimeTranscript,
};
