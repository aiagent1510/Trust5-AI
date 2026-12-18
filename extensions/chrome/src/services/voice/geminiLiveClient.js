/**
 * Browser WebRTC client for Google Gemini Live (Gemini 2.0+ multimodal live API).
 * Connects directly to Google's Gemini Live endpoint using an API key stored
 * on a local session server (not embedded in the extension).
 */

import voiceUtils from "./voiceUtils.cjs";

const { validateLiveSessionUrl } = voiceUtils;

/**
 * Gemini Live client for real-time speech-to-speech with Google Gemini.
 */
export class GeminiLiveClient {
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
    }

    setStatus(status) {
        this.onStatus(status);
    }

    async connect(sessionUrl, apiKey, model = "gemini-2.0-flash-exp") {
        if (this.peer) throw new Error("A live session is already active.");
        if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === "undefined") {
            throw new Error("This Chrome environment does not support WebRTC microphone access.");
        }
        sessionUrl = validateLiveSessionUrl(sessionUrl);

        this.closed = false;
        this.setStatus("Requesting microphone permission…");
        try {
            this.peer = new RTCPeerConnection({
                iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
            });
            this.audio = document.createElement("audio");
            this.audio.autoplay = true;
            this.audio.playsInline = true;
            this.audio.style.display = "none";
            document.body.appendChild(this.audio);

            this.peer.addEventListener("track", (event) => {
                const stream = event.streams?.[0] || new MediaStream([event.track]);
                this.audio.srcObject = stream;
                this.audio.play().catch(() => {
                    this.setStatus("Gemini Live connected. Allow audio playback if you cannot hear Trust5.");
                });
            });

            this.peer.addEventListener("connectionstatechange", () => {
                if (this.peer?.connectionState === "failed") {
                    this.setStatus("Gemini Live connection failed.");
                    this.cleanup();
                }
            });

            this.microphone = await navigator.mediaDevices.getUserMedia({ audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true,
            }});
            for (const track of this.microphone.getAudioTracks()) this.peer.addTrack(track, this.microphone);

            this.events = this.peer.createDataChannel("gemini-live");
            this.events.addEventListener("message", ({ data }) => {
                let event;
                try { event = JSON.parse(data); } catch (_) { return; }
                this.onEvent(event);
                const transcript = this._parseTranscript(event);
                if (transcript) this.onTranscript(transcript);
                if (event.serverContent?.modelTurn) {
                    this.setStatus("Gemini Live is responding…");
                } else if (event.setupComplete) {
                    this.setStatus("Gemini Live connected. You can speak naturally.");
                } else if (event.error) {
                    this.setStatus(event.error?.message || "Gemini Live reported an error.");
                }
            });
            this.events.addEventListener("close", () => {
                if (!this.closed) {
                    this.setStatus("Gemini Live disconnected.");
                    this.cleanup();
                }
            });

            this.setStatus("Connecting to Gemini Live…");
            const offer = await this.peer.createOffer();
            await this.peer.setLocalDescription(offer);
            await this.waitForIceGathering(this.peer);

            const sdp = this.peer.localDescription?.sdp;
            if (!sdp) throw new Error("Chrome did not produce a WebRTC offer.");

            // Gemini Live uses a direct WebSocket/WebRTC connection with API key auth
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 30000);
            let response;
            try {
                response = await fetch(sessionUrl, {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        "Authorization": "Bearer " + apiKey,
                        "X-Goog-Api-Key": apiKey,
                    },
                    body: JSON.stringify({
                        sdp,
                        model: model,
                        modalities: ["AUDIO", "TEXT"],
                    }),
                    signal: controller.signal,
                    cache: "no-store",
                });
            } finally {
                clearTimeout(timeout);
            }
            if (!response.ok) {
                const detail = await response.text();
                throw new Error("Gemini Live server returned " + response.status + ": " + detail.slice(0, 300));
            }
            const result = await response.json();
            if (!result?.transport?.sdp) throw new Error("The Gemini Live server did not return a WebRTC answer.");
            await this.peer.setRemoteDescription({ type: "answer", sdp: result.transport.sdp });
            this.setStatus("Connecting Gemini Live audio…");
            return result.session?.id || null;
        } catch (error) {
            this.cleanup();
            if (error?.name === "NotAllowedError") {
                throw new Error("Microphone permission was denied. Allow microphone access for Trust5 in Chrome.");
            }
            if (error?.name === "AbortError") throw new Error("The Gemini Live server took too long to respond.");
            throw error;
        }
    }

    waitForIceGathering(peer) {
        if (peer.iceGatheringState === "complete") return Promise.resolve();
        return new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
                peer.removeEventListener("icegatheringstatechange", check);
                reject(new Error("Timed out while preparing the Gemini Live connection."));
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

    _parseTranscript(event) {
        // Gemini Live server content events
        if (event.serverContent) {
            const modelTurn = event.serverContent.modelTurn;
            if (modelTurn && modelTurn.parts) {
                for (const part of modelTurn.parts) {
                    if (part.text) {
                        return { role: "assistant", delta: part.text, final: event.serverContent.turnComplete };
                    }
                }
            }
        }
        // Client content events (user speech)
        if (event.clientContent && event.clientContent.transcript) {
            return { role: "user", delta: event.clientContent.transcript, final: event.clientContent.turnComplete };
        }
        return null;
    }

    async sendText(text) {
        if (!this.events || this.events.readyState !== "open") {
            throw new Error("Gemini Live data channel is not open.");
        }
        const message = {
            clientContent: {
                turns: [{ role: "user", parts: [{ text }] }],
            },
        };
        this.events.send(JSON.stringify(message));
    }

    async disconnect() {
        if (!this.peer) return;
        if (this.events?.readyState === "open") {
            this.setStatus("Ending Gemini Live session…");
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
                        if (JSON.parse(data).turnComplete) finish();
                    } catch (_) { /* ignore malformed events */ }
                };
                channel.addEventListener("message", onMessage);
                this.closeTimer = setTimeout(finish, 5000);
                try {
                    channel.send(JSON.stringify({ type: "realtime.input_audio_buffer.clear" }));
                } catch (_) { finish(); }
            });
        }
        this.setStatus("Gemini Live stopped.");
        this.cleanup();
    }

    cleanup() {
        if (this.closeTimer) clearTimeout(this.closeTimer);
        this.closeTimer = null;
        this.closed = true;
        this.microphone?.getTracks().forEach((track) => track.stop());
        this.microphone = null;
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
