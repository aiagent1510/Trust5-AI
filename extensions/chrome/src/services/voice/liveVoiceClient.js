/**
 * Browser client for live speech-to-speech conversations.
 *
 * - "server" (default): WebRTC to Trust5's optional GPT-Live session server.
 *   The server keeps the permanent OpenAI API key; the extension sends only SDP.
 * - "muse": direct WebSocket to Meta Muse Realtime Voice. The handshake carries
 *   the user's saved Meta Model API key from local extension storage.
 * - "grok": direct WebSocket to xAI Grok Voice. Trust5 first makes a
 *   short-lived client secret from the saved xAI key, then connects with it.
 *
 * The saved Preferences.liveVoiceProvider chooses the engine. ChatBox keeps
 * calling connect(sessionUrl) without extra arguments.
 */
import voiceUtils from "./voiceUtils.cjs";
import realtimeUtils from "./realtimeVoiceUtils.cjs";
import storageManager from "../storage/storageManager";
import { StorageCategoryEnum } from "../storage/enums";

const { parseLiveTranscriptEvent, validateLiveSessionUrl } = voiceUtils;
const {
    MUSE_REALTIME_URL,
    GROK_REALTIME_URL,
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
} = realtimeUtils;

function bytesToBase64(bytes) {
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
}

function base64ToBytes(value) {
    const binary = atob(String(value || ""));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
}

function floatToPcm16Bytes(samples) {
    const out = new Int16Array(samples.length);
    for (let i = 0; i < samples.length; i += 1) {
        const value = Math.max(-1, Math.min(1, samples[i]));
        out[i] = value < 0 ? value * 0x8000 : value * 0x7fff;
    }
    return new Uint8Array(out.buffer);
}

export class LiveVoiceClient {
    constructor({ onStatus = () => {}, onEvent = () => {}, onTranscript = () => {} } = {}) {
        this.onStatus = onStatus;
        this.onEvent = onEvent;
        this.onTranscript = onTranscript;
        this.peer = null;
        this.events = null;
        this.microphone = null;
        this.audio = null;
        this.closed = false;
        this.closeTimer = null;
        // Direct realtime voice state (Muse / Grok).
        this.provider = "server";
        this.socket = null;
        this.audioContext = null;
        this.sourceNode = null;
        this.processor = null;
        this.captureStarted = false;
        this.playSources = new Set();
        this.nextPlayTime = 0;
        this.transcriptTracker = null;
    }

    setStatus(status) {
        this.onStatus(status);
    }

    async readKey(name) {
        try {
            return String(await storageManager.getValue(StorageCategoryEnum.ApiKeys, name) || "").trim();
        } catch (_) {
            return "";
        }
    }

    async connect(sessionUrl, options = {}) {
        if (this.peer || this.socket || this.audioContext) throw new Error("A live voice session is already active.");
        let preferences = {};
        try {
            preferences = (await storageManager.getCategoryValues(StorageCategoryEnum.Preferences)) || {};
        } catch (_) {
            preferences = {};
        }
        const provider = String(options.provider || preferences.liveVoiceProvider || "server").trim().toLowerCase();
        if (provider === "muse" || provider === "grok") {
            return this.connectRealtime(provider, options, preferences);
        }
        if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === "undefined") {
            throw new Error("This Chrome environment does not support WebRTC microphone access.");
        }
        sessionUrl = validateLiveSessionUrl(sessionUrl);

        this.closed = false;
        this.setStatus("Requesting microphone permission…");
        try {
            this.peer = new RTCPeerConnection();
            this.audio = document.createElement("audio");
            this.audio.autoplay = true;
            this.audio.playsInline = true;
            this.audio.style.display = "none";
            document.body.appendChild(this.audio);

            this.peer.addEventListener("track", (event) => {
                const stream = event.streams?.[0] || new MediaStream([event.track]);
                this.audio.srcObject = stream;
                this.audio.play().catch(() => {
                    this.setStatus("Connected. If you cannot hear Trust5, allow audio playback in Chrome.");
                });
            });

            this.peer.addEventListener("connectionstatechange", () => {
                if (this.peer?.connectionState === "failed") {
                    this.setStatus("Live voice connection failed.");
                    this.cleanup();
                }
            });

            this.microphone = await navigator.mediaDevices.getUserMedia({ audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true,
            }});
            for (const track of this.microphone.getAudioTracks()) this.peer.addTrack(track, this.microphone);

            this.events = this.peer.createDataChannel("oai-events");
            this.events.addEventListener("message", ({ data }) => {
                let event;
                try { event = JSON.parse(data); } catch (_) { return; }
                this.onEvent(event);
                const transcript = parseLiveTranscriptEvent(event);
                if (transcript) this.onTranscript(transcript);
                if (event.type === "session.started") {
                    this.setStatus("Live voice connected. You can speak naturally.");
                } else if (event.type === "session.closed") {
                    this.setStatus("Live voice session ended.");
                    if (!this.closed) this.cleanup();
                } else if (event.type === "error") {
                    this.setStatus(event.error?.message || "The live voice service reported an error.");
                }
            });
            this.events.addEventListener("close", () => {
                if (!this.closed) {
                    this.setStatus("Live voice disconnected.");
                    this.cleanup();
                }
            });

            this.setStatus("Connecting to live voice…");
            const offer = await this.peer.createOffer();
            await this.peer.setLocalDescription(offer);
            await this.waitForIceGathering(this.peer);

            const sdp = this.peer.localDescription?.sdp;
            if (!sdp) throw new Error("Chrome did not produce a WebRTC offer.");
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 30000);
            let response;
            try {
                response = await fetch(sessionUrl, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ sdp }),
                    signal: controller.signal,
                    cache: "no-store",
                });
            } finally {
                clearTimeout(timeout);
            }
            if (!response.ok) {
                const detail = await response.text();
                throw new Error("Live voice server returned " + response.status + ": " + detail.slice(0, 300));
            }
            const result = await response.json();
            if (!result?.transport?.sdp) throw new Error("The live voice server did not return a WebRTC answer.");
            await this.peer.setRemoteDescription({ type: "answer", sdp: result.transport.sdp });
            this.setStatus("Connecting audio…");
            return result.session?.id || null;
        } catch (error) {
            this.cleanup();
            if (error?.name === "NotAllowedError") {
                throw new Error("Microphone permission was denied. Allow microphone access for Trust5 in Chrome.");
            }
            if (error?.name === "AbortError") throw new Error("The live voice server took too long to respond.");
            throw error;
        }
    }

    async connectRealtime(provider, options, preferences) {
        if (typeof WebSocket === "undefined" || typeof window === "undefined" ||
            typeof (window.AudioContext || window.webkitAudioContext) === "undefined" ||
            !navigator.mediaDevices?.getUserMedia) {
            throw new Error("This Chrome environment does not support realtime voice.");
        }
        this.provider = provider;
        this.closed = false;
        this.captureStarted = false;
        this.transcriptTracker = createRealtimeTranscriptTracker(provider);
        const apiKey = await this.readKey(provider === "muse" ? "meta" : "xai");
        if (!apiKey) {
            throw new Error(provider === "muse"
                ? "Add your Meta Model API key in Trust5 settings (Meta Muse, web search and live voice) first."
                : "Add your xAI API key in Trust5 settings first.");
        }
        const instructions = String(options.instructions || preferences.systemPrompt || DEFAULT_INSTRUCTIONS);
        const webSearch = preferences.webSearchEnabled === true;

        try {
            this.setStatus("Connecting to live voice…");
            let socket;
            if (provider === "muse") {
                socket = new WebSocket(MUSE_REALTIME_URL);
            } else {
                const request = buildXaiClientSecretRequest(apiKey, 300);
                let response;
                try {
                    response = await fetch(request.url, {
                        method: "POST",
                        headers: request.headers,
                        body: JSON.stringify(request.body),
                        cache: "no-store",
                    });
                } catch (error) {
                    throw new Error("Could not reach xAI Voice: " + (error?.message || "network error"));
                }
                const raw = await response.text();
                let data = {};
                try { data = raw ? JSON.parse(raw) : {}; } catch (_) { data = {}; }
                if (!response.ok) {
                    const detail = data?.error?.message || data?.error || raw || response.statusText;
                    throw new Error("xAI Voice returned " + response.status + ": " + String(detail).slice(0, 300));
                }
                const token = extractEphemeralToken(data);
                if (!token) throw new Error("xAI Voice did not return a short-lived token.");
                socket = new WebSocket(GROK_REALTIME_URL, ["xai-client-secret." + token]);
            }
            this.socket = socket;

            socket.onmessage = async (messageEvent) => {
                if (typeof messageEvent.data !== "string") return;
                let event;
                try { event = JSON.parse(messageEvent.data); } catch (_) { return; }
                this.onEvent(event);
                const type = realtimeEventType(event);
                const audioDelta = parseRealtimeAudioDelta(provider, event);
                if (audioDelta) this.queueAudio(audioDelta);
                if (isRealtimeInterrupt(provider, event)) this.stopPlayback();
                const caption = trackRealtimeTranscript(provider, event, this.transcriptTracker);
                if (caption) this.onTranscript(caption);
                if (type === "session.created") {
                    if (provider === "muse" && !this.captureStarted) {
                        await this.startCapture();
                        if (!this.closed) this.setStatus("Live voice connected. You can speak naturally.");
                    } else if (provider === "grok" && !this.captureStarted) {
                        this.setStatus("Live voice connected. You can speak naturally.");
                    }
                } else if (type === "error") {
                    const detail = event.error?.message || event.message?.error?.message || "The live voice service reported an error.";
                    this.setStatus(typeof detail === "string" ? detail : "The live voice service reported an error.");
                }
            };
            socket.onerror = () => {
                if (!this.closed) this.setStatus("Live voice connection failed.");
            };
            socket.onclose = () => {
                if (!this.closed) {
                    this.setStatus("Live voice disconnected.");
                    this.cleanup();
                }
            };
            socket.onopen = async () => {
                try {
                    if (provider === "muse") {
                        socket.send(JSON.stringify(buildMuseHandshake({
                            apiKey,
                            instructions,
                            voice: String(options.voice || preferences.liveVoiceMuseVoice || "jade").trim(),
                            webSearch,
                        })));
                        this.setStatus("Connecting to Muse Realtime Voice…");
                    } else {
                        socket.send(JSON.stringify(buildGrokSessionUpdate({
                            instructions,
                            voice: String(options.voice || preferences.liveVoiceGrokVoice || "eve").trim(),
                            webSearch,
                        })));
                        await this.startCapture();
                        if (!this.closed) this.setStatus("Live voice connected. You can speak naturally.");
                    }
                } catch (error) {
                    this.setStatus(error?.message || "Could not start microphone capture.");
                    this.cleanup();
                }
            };
            return null;
        } catch (error) {
            this.cleanup();
            if (error?.name === "NotAllowedError") {
                throw new Error("Microphone permission was denied. Allow microphone access for Trust5 in Chrome.");
            }
            throw error;
        }
    }

    async startCapture() {
        if (this.captureStarted) return;
        this.captureStarted = true;
        const AudioCtor = window.AudioContext || window.webkitAudioContext;
        this.audioContext = new AudioCtor({ sampleRate: REALTIME_SAMPLE_RATE });
        if (this.audioContext.state === "suspended") {
            try { await this.audioContext.resume(); } catch (_) { /* resumed on first sound */ }
        }
        this.microphone = await navigator.mediaDevices.getUserMedia({ audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
        }});
        const source = this.audioContext.createMediaStreamSource(this.microphone);
        const processor = this.audioContext.createScriptProcessor(2048, 1, 1);
        this.sourceNode = source;
        this.processor = processor;
        processor.onaudioprocess = (audioEvent) => {
            if (this.closed || !this.socket || this.socket.readyState !== 1) return;
            const samples = audioEvent.inputBuffer.getChannelData(0);
            const audio = bytesToBase64(floatToPcm16Bytes(samples));
            try {
                if (this.provider === "muse") {
                    this.socket.send(JSON.stringify(buildMuseClientEvent("input_audio_buffer.append", { audio })));
                } else {
                    this.socket.send(JSON.stringify({ type: "input_audio_buffer.append", audio }));
                }
            } catch (_) { /* socket closed mid-frame */ }
        };
        source.connect(processor);
        processor.connect(this.audioContext.destination);
    }

    queueAudio(base64Audio) {
        if (!this.audioContext) return;
        let bytes;
        try { bytes = base64ToBytes(base64Audio); } catch (_) { return; }
        if (bytes.length < 2) return;
        const sampleCount = Math.floor(bytes.length / 2);
        const view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2);
        const buffer = this.audioContext.createBuffer(1, sampleCount, REALTIME_SAMPLE_RATE);
        const channel = buffer.getChannelData(0);
        for (let i = 0; i < sampleCount; i += 1) channel[i] = view.getInt16(i * 2, true) / 32768;
        const source = this.audioContext.createBufferSource();
        source.buffer = buffer;
        source.connect(this.audioContext.destination);
        const startAt = Math.max(this.audioContext.currentTime + 0.05, this.nextPlayTime);
        source.start(startAt);
        this.nextPlayTime = startAt + buffer.duration;
        this.playSources.add(source);
        source.onended = () => this.playSources.delete(source);
    }

    stopPlayback() {
        for (const source of this.playSources) {
            try { source.stop(); } catch (_) { /* already ended */ }
        }
        this.playSources.clear();
        this.nextPlayTime = 0;
    }

    waitForIceGathering(peer) {
        if (peer.iceGatheringState === "complete") return Promise.resolve();
        return new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
                peer.removeEventListener("icegatheringstatechange", check);
                reject(new Error("Timed out while preparing the live voice connection."));
            }, 10000);
            const check = () => {
                if (peer.iceGatheringState !== "complete") return;
                clearTimeout(timeout);
                peer.removeEventListener("icegatheringstatechange", check);
                resolve();
            };
            peer.addEventListener("icegatheringstatechange", check);
            check();
        });
    }

    async disconnect() {
        if (this.socket) {
            this.setStatus("Live voice stopped.");
            this.cleanup();
            return;
        }
        if (!this.peer) return;
        if (this.events?.readyState === "open") {
            this.setStatus("Ending live voice session…");
            this.closed = true;
            const channel = this.events;
            await new Promise((resolve) => {
                const finish = () => {
                    clearTimeout(this.closeTimer);
                    this.closeTimer = null;
                    channel.removeEventListener("message", onMessage);
                    resolve();
                };
                const onMessage = ({ data }) => {
                    try {
                        if (JSON.parse(data).type === "session.closed") finish();
                    } catch (_) { /* ignore malformed events */ }
                };
                channel.addEventListener("message", onMessage);
                this.closeTimer = setTimeout(finish, 5000);
                try { channel.send(JSON.stringify({ type: "session.close" })); } catch (_) { finish(); }
            });
        }
        this.setStatus("Live voice stopped.");
        this.cleanup();
    }

    cleanup() {
        this.closed = true;
        if (this.closeTimer) clearTimeout(this.closeTimer);
        this.closeTimer = null;
        this.stopPlayback();
        if (this.processor) {
            try { this.processor.onaudioprocess = null; this.processor.disconnect(); } catch (_) { /* already disconnected */ }
            this.processor = null;
        }
        if (this.sourceNode) {
            try { this.sourceNode.disconnect(); } catch (_) { /* already disconnected */ }
            this.sourceNode = null;
        }
        this.microphone?.getTracks().forEach((track) => track.stop());
        this.microphone = null;
        if (this.audioContext) {
            try { this.audioContext.close(); } catch (_) { /* already closed */ }
            this.audioContext = null;
        }
        this.captureStarted = false;
        if (this.socket) {
            const socket = this.socket;
            this.socket = null;
            socket.onopen = null;
            socket.onmessage = null;
            socket.onerror = null;
            socket.onclose = null;
            try { socket.close(); } catch (_) { /* already closed */ }
        }
        this.events?.close();
        this.events = null;
        this.peer?.close();
        this.peer = null;
        if (this.audio) {
            this.audio.pause();
            this.audio.srcObject = null;
            this.audio.remove();
            this.audio = null;
        }
    }
}
