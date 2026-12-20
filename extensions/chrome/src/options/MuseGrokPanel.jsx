import React, { useEffect, useState } from "react";
import storageManager from "../services/storage/storageManager";
import { StorageCategoryEnum as C } from "../services/storage/enums";
import modelProfileUtils from "../services/ai/modelProfiles.cjs";
import "./Options.css";

const { normalizeModelProfile } = modelProfileUtils;

const META_BASE_URL = "https://api.meta.ai/v1";
const META_MODELS = [
    { id: "muse-spark-1.3", label: "muse-spark-1.3 · general work" },
    { id: "muse-wonder-1.0", label: "muse-wonder-1.0 · long, complex tasks" },
    { id: "muse-ember-1.1", label: "muse-ember-1.1 · fast repeated tasks" },
];
const META_PROFILE_ID = "meta-muse";

export default function MuseGrokPanel() {
    const [metaModel, setMetaModel] = useState(META_MODELS[0].id);
    const [metaKeyDraft, setMetaKeyDraft] = useState("");
    const [metaKeySaved, setMetaKeySaved] = useState(false);
    const [webSearchEnabled, setWebSearchEnabled] = useState(false);
    const [liveVoiceEnabled, setLiveVoiceEnabled] = useState(false);
    const [liveVoiceProvider, setLiveVoiceProvider] = useState("server");
    const [liveVoiceMuseVoice, setLiveVoiceMuseVoice] = useState("jade");
    const [liveVoiceGrokVoice, setLiveVoiceGrokVoice] = useState("eve");
    const [status, setStatus] = useState("");

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const [savedKey, search, voiceOn, voiceProvider, museVoice, grokVoice] = await Promise.all([
                    storageManager.getValue(C.ApiKeys, "meta"),
                    storageManager.getValue(C.Preferences, "webSearchEnabled"),
                    storageManager.getValue(C.Preferences, "liveVoiceEnabled"),
                    storageManager.getValue(C.Preferences, "liveVoiceProvider"),
                    storageManager.getValue(C.Preferences, "liveVoiceMuseVoice"),
                    storageManager.getValue(C.Preferences, "liveVoiceGrokVoice"),
                ]);
                if (cancelled) return;
                setMetaKeySaved(Boolean(savedKey));
                setWebSearchEnabled(search === true);
                setLiveVoiceEnabled(voiceOn === true);
                setLiveVoiceProvider(["server", "muse", "grok"].includes(voiceProvider) ? voiceProvider : "server");
                setLiveVoiceMuseVoice(museVoice || "jade");
                setLiveVoiceGrokVoice(grokVoice || "eve");
            } catch (error) {
                if (!cancelled) setStatus("Could not load the new model settings: " + error.message);
            }
        })();
        return () => { cancelled = true; };
    }, []);

    const saveMetaKey = async () => {
        const value = metaKeyDraft.trim();
        if (!value) return;
        try {
            await storageManager.setValue(C.ApiKeys, "meta", value);
            setMetaKeyDraft("");
            setMetaKeySaved(true);
            setStatus("Saved the Meta Model API key in this Chrome profile.");
        } catch (error) {
            setStatus("Could not save the Meta Model API key: " + error.message);
        }
    };

    const removeMetaKey = async () => {
        try {
            await storageManager.setValue(C.ApiKeys, "meta", "");
            setMetaKeySaved(false);
            setMetaKeyDraft("");
            setStatus("Removed the saved Meta Model API key.");
        } catch (error) {
            setStatus("Could not remove the Meta Model API key: " + error.message);
        }
    };

    const addMetaProfile = async () => {
        try {
            const profile = normalizeModelProfile({
                id: META_PROFILE_ID,
                name: "Meta Muse",
                provider: "openai-compatible",
                model: metaModel,
                baseUrl: META_BASE_URL,
            });
            const stored = await storageManager.getValue(C.Preferences, "modelProfiles");
            const existing = Array.isArray(stored) ? stored.filter((item) => item && item.id !== profile.id) : [];
            await storageManager.setValue(C.Preferences, "modelProfiles", [...existing, profile]);
            await storageManager.setValue(C.Preferences, "activeModelProfileId", profile.id);
            await storageManager.setValue(C.Preferences, "provider", profile.provider);
            await storageManager.setValue(C.Preferences, "openaiBaseUrl", profile.baseUrl);
            await storageManager.setValue(C.Preferences, "openaiModel", profile.model);
            setStatus("Saved Meta Muse (" + profile.model + ") and set it as the active model. Add your Meta key above, then test a chat.");
        } catch (error) {
            setStatus("Could not save the Meta Muse profile: " + error.message);
        }
    };

    const toggleWebSearch = async (enabled) => {
        setWebSearchEnabled(enabled);
        try {
            await storageManager.setValue(C.Preferences, "webSearchEnabled", enabled);
            setStatus(enabled
                ? "Web search is on for OpenAI, Meta Muse, xAI Grok, Anthropic and Gemini. Other providers answer normally without search."
                : "Web search is off.");
        } catch (error) {
            setStatus("Could not save the web search setting: " + error.message);
        }
    };

    const saveLiveVoice = async () => {
        try {
            await storageManager.setValue(C.Preferences, "liveVoiceEnabled", liveVoiceEnabled);
            await storageManager.setValue(C.Preferences, "liveVoiceProvider", liveVoiceProvider);
            await storageManager.setValue(C.Preferences, "liveVoiceMuseVoice", liveVoiceMuseVoice.trim() || "jade");
            await storageManager.setValue(C.Preferences, "liveVoiceGrokVoice", liveVoiceGrokVoice.trim() || "eve");
            setStatus("Saved live voice settings. Use Live voice conversation in the side panel chat.");
        } catch (error) {
            setStatus("Could not save live voice settings: " + error.message);
        }
    };

    return (
        <section id="muse-grok" className="trust5-card" style={{ margin: "24px auto", maxWidth: 960 }}>
            <div className="trust5-section-heading"><div><h2>Meta Muse, web search and live voice</h2><p>Connect Meta Model API, let supported models search the web, and talk directly to Muse Realtime Voice or xAI Grok Voice.</p></div></div>

            <h3>Meta Muse profile</h3>
            <label htmlFor="muse-model">Muse model</label>
            <select id="muse-model" value={metaModel} onChange={(event) => setMetaModel(event.target.value)}>
                {META_MODELS.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}
            </select>
            <label htmlFor="muse-api-key">Meta Model API key</label>
            <input id="muse-api-key" type="password" autoComplete="off" value={metaKeyDraft} onChange={(event) => setMetaKeyDraft(event.target.value)} placeholder={metaKeySaved ? "Key saved · enter a replacement to change it" : "Paste your Meta Model API key"} />
            {metaKeySaved && <small className="trust5-saved-key">Key saved on this device · <button type="button" className="trust5-text-button" onClick={removeMetaKey}>Remove</button></small>}
            <div className="trust5-inline">
                <button type="button" className="secondary" onClick={saveMetaKey} disabled={!metaKeyDraft.trim()}>Save Meta key</button>
                <button type="button" onClick={addMetaProfile}>Save Meta Muse as active model</button>
            </div>
            <p className="trust5-footnote">Uses <code>{META_BASE_URL}</code> (<code>/models</code>, <code>/chat/completions</code>). Get a key at <a href="https://dev.meta.ai" target="_blank" rel="noreferrer">dev.meta.ai</a>. The profile also appears in the model list above as Custom OpenAI-compatible.</p>

            <h3>Web search</h3>
            <label className="trust5-check"><input type="checkbox" checked={webSearchEnabled} onChange={(event) => toggleWebSearch(event.target.checked)} /> Let supported models search the web</label>
            <p className="trust5-footnote">OpenAI, Meta Muse and xAI Grok use the Responses API with the <code>web_search</code> tool. Anthropic and Gemini use their own web search tools. Source links are added at the end of the answer. Search queries leave your browser and go to the selected provider, and providers may bill searches.</p>

            <h3>Live voice (direct speech-to-speech)</h3>
            <label className="trust5-check"><input type="checkbox" checked={liveVoiceEnabled} onChange={(event) => setLiveVoiceEnabled(event.target.checked)} /> Enable live voice conversation</label>
            <label htmlFor="live-voice-provider">Live voice engine</label>
            <select id="live-voice-provider" value={liveVoiceProvider} onChange={(event) => setLiveVoiceProvider(event.target.value)}>
                <option value="server">GPT-Live session server (existing URL)</option>
                <option value="muse">Meta Muse Realtime Voice · muse-realtime-voice-1.0 (uses Meta key)</option>
                <option value="grok">xAI Grok Voice · grok-voice-latest (uses xAI key)</option>
            </select>
            {liveVoiceProvider === "muse" && <>
                <label htmlFor="live-voice-muse-voice">Muse voice ID</label>
                <input id="live-voice-muse-voice" value={liveVoiceMuseVoice} onChange={(event) => setLiveVoiceMuseVoice(event.target.value)} placeholder="jade" />
                <p className="trust5-footnote">Muse connects to <code>wss://api.meta.ai/v1/voice/realtime</code> with your saved Meta key. Audio streams at 24 kHz. When web search is on, Muse hands lookups to <code>muse-ember-1.1</code> with the <code>web_search</code> tool.</p>
            </>}
            {liveVoiceProvider === "grok" && <>
                <label htmlFor="live-voice-grok-voice">Grok voice</label>
                <input id="live-voice-grok-voice" value={liveVoiceGrokVoice} onChange={(event) => setLiveVoiceGrokVoice(event.target.value)} placeholder="eve" />
                <p className="trust5-footnote">Grok Voice uses your saved xAI API key (Privacy &amp; keys) to make a short-lived token, then connects to <code>wss://api.x.ai/v1/realtime?model=grok-voice-latest</code>. When web search is on, the session gets the <code>web_search</code> tool. Built-in voices include eve, ara, rex, sal and leo.</p>
            </>}
            <div className="trust5-inline"><button type="button" onClick={saveLiveVoice}>Save live voice settings</button></div>
            <p className="trust5-footnote">Open the side panel chat, press +, then choose Live voice conversation. Microphone audio goes directly to the selected provider while the session is active. Each provider bills its own voice minutes and searches.</p>
            {status && <p className="trust5-progress" role="status">{status}</p>}
        </section>
    );
}
