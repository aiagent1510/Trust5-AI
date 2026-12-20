const test = require("node:test");
const assert = require("node:assert/strict");
const {
    MUSE_REALTIME_URL,
    MUSE_REALTIME_MODEL,
    GROK_REALTIME_URL,
    XAI_CLIENT_SECRETS_URL,
    REALTIME_SAMPLE_RATE,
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
} = require("../src/services/voice/realtimeVoiceUtils.cjs");

test("realtime voice endpoints and audio rate match the provider documentation", () => {
    assert.equal(MUSE_REALTIME_URL, "wss://api.meta.ai/v1/voice/realtime");
    assert.equal(MUSE_REALTIME_MODEL, "muse-realtime-voice-1.0");
    assert.equal(GROK_REALTIME_URL, "wss://api.x.ai/v1/realtime?model=grok-voice-latest");
    assert.equal(XAI_CLIENT_SECRETS_URL, "https://api.x.ai/v1/realtime/client_secrets");
    assert.equal(REALTIME_SAMPLE_RATE, 24000);
});

test("Muse handshake carries the key, model, voice and optional web search delegation", () => {
    const handshake = buildMuseHandshake({ apiKey: "meta-key", instructions: "Be calm.", voice: "rain", webSearch: true });
    assert.equal(handshake.model, "muse-realtime-voice-1.0");
    assert.deepEqual(handshake.authorization, { access_token: "meta-key" });
    assert.equal(handshake.session.instructions, "Be calm.");
    assert.equal(handshake.session.audio.input.format.type, "audio/pcm");
    assert.equal(handshake.session.audio.input.format.rate, 24000);
    assert.equal(handshake.session.audio.input.turn_detection.create_response, true);
    assert.equal(handshake.session.audio.input.turn_detection.vad_settings.type, "native_vad");
    assert.equal(handshake.session.audio.output.voice, "rain");
    assert.deepEqual(handshake.session.delegation, {
        type: "RESPONSES",
        responses: { model: "muse-ember-1.1", tools: [{ type: "web_search" }] },
    });
    const minimal = buildMuseHandshake({ apiKey: "k" });
    assert.equal("voice" in minimal.session.audio.output, false);
    assert.equal("delegation" in minimal.session, false);
    assert.match(minimal.session.instructions, /Trust5/);
    assert.throws(() => buildMuseHandshake({ apiKey: "  " }), /Meta Model API key/);
});

test("Muse client events use the event_id, type and message envelope", () => {
    const event = buildMuseClientEvent("input_audio_buffer.append", { audio: "AAAA" }, "evt_1");
    assert.deepEqual(event, {
        event_id: "evt_1",
        type: "input_audio_buffer.append",
        message: { type: "input_audio_buffer.append", audio: "AAAA" },
    });
    assert.match(buildMuseClientEvent("response.create").event_id, /^evt_/);
});

test("Grok session update sets voice, 24 kHz PCM, server turn detection and web search", () => {
    const update = buildGrokSessionUpdate({ instructions: "Short answers.", voice: "ara", webSearch: true });
    assert.equal(update.type, "session.update");
    assert.equal(update.session.voice, "ara");
    assert.equal(update.session.instructions, "Short answers.");
    assert.deepEqual(update.session.turn_detection, { type: "server_vad" });
    assert.deepEqual(update.session.audio.input.format, { type: "audio/pcm", rate: 24000 });
    assert.deepEqual(update.session.audio.output.format, { type: "audio/pcm", rate: 24000 });
    assert.deepEqual(update.session.audio.input.transcription, { model: "grok-transcribe" });
    assert.deepEqual(update.session.tools, [{ type: "web_search" }]);
    const plain = buildGrokSessionUpdate({});
    assert.equal(plain.session.voice, "eve");
    assert.equal("tools" in plain.session, false);
});

test("xAI ephemeral token request uses the official host, key header and bounded lifetime", () => {
    const request = buildXaiClientSecretRequest("xai-key", 300);
    assert.equal(request.url, "https://api.x.ai/v1/realtime/client_secrets");
    assert.equal(request.headers.Authorization, "Bearer xai-key");
    assert.deepEqual(request.body, { expires_after: { seconds: 300 } });
    assert.deepEqual(buildXaiClientSecretRequest("k", 99999).body, { expires_after: { seconds: 3600 } });
    assert.deepEqual(buildXaiClientSecretRequest("k", 1).body, { expires_after: { seconds: 60 } });
    assert.throws(() => buildXaiClientSecretRequest(""), /xAI API key/);
    assert.equal(extractEphemeralToken({ value: "tok-1" }), "tok-1");
    assert.equal(extractEphemeralToken({ client_secret: { value: "tok-2" } }), "tok-2");
    assert.equal(extractEphemeralToken({ client_secret: "tok-3" }), "tok-3");
    assert.equal(extractEphemeralToken({ token: "  tok-4  " }), "tok-4");
    assert.equal(extractEphemeralToken({}), "");
    assert.equal(extractEphemeralToken(null), "");
});

test("realtime audio deltas and barge-in events are parsed for both providers", () => {
    assert.equal(parseRealtimeAudioDelta("muse", { type: "response.output_audio.delta", message: { delta: "QUJD" } }), "QUJD");
    assert.equal(parseRealtimeAudioDelta("grok", { type: "response.output_audio.delta", delta: "REVG" }), "REVG");
    assert.equal(parseRealtimeAudioDelta("grok", { type: "response.audio.delta", delta: "R0hJ" }), "R0hJ");
    assert.equal(parseRealtimeAudioDelta("muse", { type: "response.output_text.delta", delta: "text" }), "");
    assert.equal(parseRealtimeAudioDelta("muse", null), "");
    assert.equal(isRealtimeInterrupt("muse", { type: "input_audio_buffer.speech_started" }), true);
    assert.equal(isRealtimeInterrupt("grok", { message: { type: "input_audio_buffer.speech_started" } }), true);
    assert.equal(isRealtimeInterrupt("grok", { type: "response.created" }), false);
    assert.equal(realtimeEventType({ message: { type: "session.created" } }), "session.created");
});

test("Muse transcript deltas map to user and assistant captions", () => {
    const state = createRealtimeTranscriptTracker("muse");
    assert.deepEqual(
        trackRealtimeTranscript("muse", { type: "conversation.item.input_audio_transcription.delta", message: { delta: "Hello" } }, state),
        { role: "user", delta: "Hello" },
    );
    assert.deepEqual(
        trackRealtimeTranscript("muse", { type: "response.output_audio_transcript.delta", message: { delta: "Hi " } }, state),
        { role: "assistant", delta: "Hi " },
    );
    assert.equal(trackRealtimeTranscript("muse", { type: "conversation.item.input_audio_transcription.completed", message: { transcript: "Hello" } }, state), null);
    assert.equal(trackRealtimeTranscript("muse", { type: "response.done" }, state), null);
});

test("Grok cumulative user transcripts and assistant done events emit only new words", () => {
    const state = createRealtimeTranscriptTracker("grok");
    assert.deepEqual(
        trackRealtimeTranscript("grok", { type: "conversation.item.input_audio_transcription.updated", transcript: "What" }, state),
        { role: "user", delta: "What" },
    );
    assert.deepEqual(
        trackRealtimeTranscript("grok", { type: "conversation.item.input_audio_transcription.updated", transcript: "What is new" }, state),
        { role: "user", delta: " is new" },
    );
    assert.deepEqual(
        trackRealtimeTranscript("grok", { type: "conversation.item.input_audio_transcription.completed", transcript: "What is new?" }, state),
        { role: "user", delta: "?" },
    );
    assert.deepEqual(
        trackRealtimeTranscript("grok", { type: "response.output_audio_transcript.delta", delta: "It is " }, state),
        { role: "assistant", delta: "It is " },
    );
    assert.deepEqual(
        trackRealtimeTranscript("grok", { type: "response.output_audio_transcript.delta", delta: "sunny." }, state),
        { role: "assistant", delta: "sunny." },
    );
    assert.equal(
        trackRealtimeTranscript("grok", { type: "response.output_audio_transcript.done", transcript: "It is sunny." }, state),
        null,
    );
    assert.deepEqual(
        trackRealtimeTranscript("grok", { type: "response.output_audio_transcript.done", transcript: "It is sunny today." }, state),
        { role: "assistant", delta: " today." },
    );
    trackRealtimeTranscript("grok", { type: "response.created" }, state);
    assert.equal(trackRealtimeTranscript("grok", { type: "response.output_audio_transcript.done", transcript: "Fresh answer." }, state).delta, "Fresh answer.");
});
