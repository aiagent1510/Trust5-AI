/**
 * Browser WebRTC client for Trust5's optional GPT-Live session server.
 * The server keeps the permanent OpenAI API key; the extension sends only SDP.
 */
import voiceUtils from "./voiceUtils.cjs";

const { parseLiveTranscriptEvent } = voiceUtils;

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
    }

    setStatus(status) {
        this.onStatus(status);
    }

    async connect(sessionUrl) {
        if (this.peer) throw new Error("A live voice session is already active.");
        if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === "undefined") {
            throw new Error("This Chrome environment does not support WebRTC microphone access.");
        }
        if (!sessionUrl || !/^https?:\/\//i.test(sessionUrl)) {
            throw new Error("Enter a valid live voice session server URL in Trust5 settings.");
        }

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
