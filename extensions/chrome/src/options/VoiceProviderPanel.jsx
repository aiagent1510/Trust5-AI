import React, { useEffect, useMemo, useState } from "react";
import storageManager from "../services/storage/storageManager";
import { StorageCategoryEnum as C } from "../services/storage/enums";
import voiceProviderCatalog from "../services/voice/voiceProviderCatalog.cjs";
import { requestOriginAccess } from "../services/work/sitePermissionClient";
import { getProviderSettings } from "../services/ai/providerRouter";
import { speak as speakVoice } from "../services/voice/voiceManager";
import "./Options.css";

const { VOICE_PROVIDERS, searchVoiceCatalog, getVoiceProvider } = voiceProviderCatalog;
const SUPPORTED_TTS_PROVIDERS = new Set(["browser", "openai", "elevenlabs"]);
const OPENAI_VOICES = ["alloy", "ash", "coral", "echo", "fable", "onyx", "nova", "sage", "shimmer"];
const OPENAI_TTS_MODELS = ["gpt-4o-mini-tts", "tts-1", "tts-1-hd"];

export default function VoiceProviderPanel() {
    const [voiceProvider, setVoiceProvider] = useState("browser");
    const [voiceModelId, setVoiceModelId] = useState("browser-default");
    const [openAiVoice, setOpenAiVoice] = useState("alloy");
    const [openAiTtsModel, setOpenAiTtsModel] = useState("gpt-4o-mini-tts");
    const [elevenLabsModel, setElevenLabsModel] = useState("eleven_multilingual_v2");
    const [elevenLabsVoiceId, setElevenLabsVoiceId] = useState("");
    const [elevenLabsVoiceDraft, setElevenLabsVoiceDraft] = useState("");
    const [savedKeys, setSavedKeys] = useState({});
    const [voiceSearch, setVoiceSearch] = useState("");
    const [accessBusy, setAccessBusy] = useState(false);
    const [testVoiceBusy, setTestVoiceBusy] = useState(false);
    const [status, setStatus] = useState("");

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const [provider, modelId, openaiVoice, openaiModel, elevenModel, elevenVoice, openaiKey, elevenKey] = await Promise.all([
                    storageManager.getValue(C.Preferences, "voiceProvider"),
                    storageManager.getValue(C.Preferences, "voiceModelId"),
                    storageManager.getValue(C.Preferences, "openAiVoice"),
                    storageManager.getValue(C.Preferences, "openAiTtsModel"),
                    storageManager.getValue(C.Preferences, "elevenLabsModel"),
                    storageManager.getValue(C.Preferences, "elevenLabsVoiceId"),
                    storageManager.getValue(C.ApiKeys, "openai"),
                    storageManager.getValue(C.ApiKeys, "elevenlabs"),
                ]);
                if (cancelled) return;
                const requested = getVoiceProvider(provider);
                const current = requested && SUPPORTED_TTS_PROVIDERS.has(requested.id) ? requested : getVoiceProvider("browser");
                const defaultModel = current.id === "openai" ? (OPENAI_TTS_MODELS.includes(openaiModel) ? openaiModel : OPENAI_TTS_MODELS[0])
                    : current.id === "elevenlabs" ? (current.models.some((model) => model.id === (elevenModel || modelId)) ? (elevenModel || modelId) : current.models[0].id)
                    : "browser-default";
                setVoiceProvider(current.id);
                setVoiceModelId(current.id === "openai" ? defaultModel : current.id === "elevenlabs" ? defaultModel : "browser-default");
                setOpenAiVoice(OPENAI_VOICES.includes(openaiVoice) ? openaiVoice : "alloy");
                setOpenAiTtsModel(OPENAI_TTS_MODELS.includes(openaiModel) ? openaiModel : OPENAI_TTS_MODELS[0]);
                setElevenLabsModel(current.id === "elevenlabs" ? defaultModel : (elevenModel || "eleven_multilingual_v2"));
                setElevenLabsVoiceId(elevenVoice || "");
                setElevenLabsVoiceDraft(elevenVoice || "");
                setSavedKeys({ openai: Boolean(openaiKey), elevenlabs: Boolean(elevenKey) });
            } catch (error) {
                if (!cancelled) setStatus("Could not load voice provider settings: " + error.message);
            }
        })();
        return () => { cancelled = true; };
    }, []);

    const selectedProvider = getVoiceProvider(voiceProvider) || getVoiceProvider("browser");
    const currentModelId = selectedProvider.id === "openai" ? openAiTtsModel
        : selectedProvider.id === "elevenlabs" ? elevenLabsModel
        : "browser-default";
    const filteredProviders = searchVoiceCatalog(voiceSearch);
    const pickerProviders = useMemo(() => {
        const supported = filteredProviders.filter((provider) => SUPPORTED_TTS_PROVIDERS.has(provider.id));
        return supported.some((provider) => provider.id === selectedProvider.id)
            ? supported.map((provider) => provider.id === selectedProvider.id ? selectedProvider : provider)
            : [selectedProvider, ...supported];
    }, [filteredProviders, selectedProvider]);
    const selectedKeySaved = selectedProvider.keyName ? !!savedKeys[selectedProvider.keyName] : false;
    const catalogOnlyProviders = filteredProviders.filter((provider) => !SUPPORTED_TTS_PROVIDERS.has(provider.id));

    const chooseProviderModel = async (value) => {
        const separator = String(value || "").indexOf("::");
        if (separator < 0) return;
        const providerId = value.slice(0, separator);
        const modelId = value.slice(separator + 2);
        const provider = getVoiceProvider(providerId);
        if (!provider || !SUPPORTED_TTS_PROVIDERS.has(providerId)) {
            setStatus("This provider is currently a catalogue reference, not an active speech playback integration.");
            return;
        }
        setVoiceProvider(providerId);
        setVoiceModelId(modelId);
        setStatus("");
        try {
            await storageManager.setValue(C.Preferences, "voiceProvider", providerId);
            await storageManager.setValue(C.Preferences, "voiceModelId", modelId);
            if (providerId === "openai" && OPENAI_TTS_MODELS.includes(modelId)) {
                setOpenAiTtsModel(modelId);
                await storageManager.setValue(C.Preferences, "openAiTtsModel", modelId);
            }
            if (providerId === "elevenlabs") {
                setElevenLabsModel(modelId);
                await storageManager.setValue(C.Preferences, "elevenLabsModel", modelId);
            }
            setStatus("Saved · " + provider.label + " · " + (provider.models.find((model) => model.id === modelId)?.label || modelId) + ".");
        } catch (error) {
            setStatus("Could not save the voice provider: " + error.message);
        }
    };

    const saveOpenAiVoice = async (value) => {
        setOpenAiVoice(value);
        try {
            await storageManager.setValue(C.Preferences, "openAiVoice", value);
            setStatus("Saved OpenAI voice · " + value + ".");
        } catch (error) { setStatus("Could not save the OpenAI voice: " + error.message); }
    };

    const saveElevenLabsVoiceId = async () => {
        const value = elevenLabsVoiceDraft.trim();
        if (!value) { setStatus("Enter your ElevenLabs Voice ID."); return; }
        try {
            await storageManager.setValue(C.Preferences, "elevenLabsVoiceId", value);
            setElevenLabsVoiceId(value);
            setStatus("Saved ElevenLabs Voice ID.");
        } catch (error) { setStatus("Could not save the ElevenLabs Voice ID: " + error.message); }
    };


    const testVoice = async () => {
        setTestVoiceBusy(true);
        try {
            if (selectedProvider.id !== "browser") await requestOriginAccess(selectedProvider.baseUrl);
            const settings = await getProviderSettings();
            const played = await speakVoice("Hello. This is a short Trust5 voice test. How does this voice sound?", {
                enabled: true,
                voiceProvider: selectedProvider.id,
                voiceModelId: currentModelId,
                voiceName: settings.voiceName,
                rate: settings.voiceRate,
                volume: settings.voiceVolume,
                openAiVoice,
                openAiTtsModel,
                elevenLabsVoiceId,
                elevenLabsModel,
                modelProfiles: settings.modelProfiles,
                activeModelProfileId: settings.activeModelProfileId,
            });
            setStatus(played ? "Speech test completed." : "The selected speech engine did not play audio.");
        } catch (error) {
            setStatus("Speech test failed: " + (error?.message || error));
        } finally {
            setTestVoiceBusy(false);
        }
    };

    const grantVoiceAccess = async () => {
        if (!["openai", "elevenlabs"].includes(selectedProvider.id)) return;
        setAccessBusy(true);
        try {
            await requestOriginAccess(selectedProvider.baseUrl);
            setStatus("Chrome permission granted for " + new URL(selectedProvider.baseUrl).hostname + ". Voice playback can now contact this provider.");
        } catch (error) {
            setStatus(error?.message || "Voice provider access was not granted.");
        } finally {
            setAccessBusy(false);
        }
    };

    return (
        <section id="voice-providers" className="trust5-card" style={{ margin: "24px auto", maxWidth: 960 }}>
            <div className="trust5-section-heading"><div><h2>Voice providers and models</h2><p>Choose the speech engine Trust5 actually uses when Voice Output is enabled. Browser voice, OpenAI TTS and ElevenLabs are integrated; the remaining providers are catalogue references for future adapters.</p></div></div>
            <label htmlFor="voice-provider-search">Search voice providers, free tiers, APIs and models</label>
            <input id="voice-provider-search" type="search" value={voiceSearch} onChange={(event) => setVoiceSearch(event.target.value)} placeholder={"Search " + VOICE_PROVIDERS.length + " voice providers, for example ElevenLabs, free, Kokoro or MCP"} />
            <select aria-label="Active speech provider and model" value={selectedProvider.id + "::" + currentModelId} onChange={(event) => chooseProviderModel(event.target.value)}>
                {pickerProviders.map((provider) => {
                    const models = provider.id === "openai" ? provider.models.filter((model) => OPENAI_TTS_MODELS.includes(model.id)) : provider.models;
                    return <optgroup key={provider.id} label={provider.label + " · " + provider.free}>
                        {models.map((model) => <option key={model.id} value={provider.id + "::" + model.id}>{model.label}</option>)}
                    </optgroup>;
                })}
            </select>
            <p className="trust5-footnote">
                <strong>{selectedProvider.label}</strong> · {selectedProvider.free} · {selectedProvider.protocol} · <code>{selectedProvider.baseUrl}</code>. {selectedProvider.notes}
                {" "}{selectedProvider.keyUrl && <a href={selectedProvider.keyUrl} target="_blank" rel="noreferrer">Get API key</a>}
                {selectedProvider.keyUrl && selectedProvider.docsUrl && " · "}
                {selectedProvider.docsUrl && <a href={selectedProvider.docsUrl} target="_blank" rel="noreferrer">Docs</a>}
                {selectedProvider.pricingUrl && " · "}
                {selectedProvider.pricingUrl && <a href={selectedProvider.pricingUrl} target="_blank" rel="noreferrer">Pricing</a>}
            </p>

            {catalogOnlyProviders.length > 0 && <div className="trust5-voice-catalog-only">
                <h3>Research catalogue · not yet active for playback</h3>
                {catalogOnlyProviders.slice(0, 12).map((provider) => <article key={provider.id}>
                    <div><strong>{provider.label}</strong><small>{provider.free} · {provider.protocol}</small><p>{provider.notes}</p></div>
                    <div>{provider.keyUrl && <a href={provider.keyUrl} target="_blank" rel="noreferrer">Provider</a>} {provider.docsUrl && <a href={provider.docsUrl} target="_blank" rel="noreferrer">Docs</a>}</div>
                </article>)}
            </div>}

            {SUPPORTED_TTS_PROVIDERS.has(selectedProvider.id) && <div className="trust5-inline">
                <button type="button" className="secondary" onClick={testVoice} disabled={testVoiceBusy}>{testVoiceBusy ? "Testing voice…" : "Test selected voice"}</button>
                <small>Cloud tests send a short sample and may use provider credits.</small>
            </div>}
            {selectedProvider.id === "browser" && <p className="trust5-footnote">Browser speech is free, local to Chrome and needs no API key or network permission.</p>}
            {selectedProvider.id === "openai" && <>
                <div className="trust5-provider-key-block">
                    <label htmlFor="trust5-openai-tts-voice">OpenAI speech voice</label>
                    <select id="trust5-openai-tts-voice" value={openAiVoice} onChange={(event) => saveOpenAiVoice(event.target.value)}>
                        {OPENAI_VOICES.map((voice) => <option key={voice} value={voice}>{voice}</option>)}
                    </select>
                    <p className="trust5-footnote">{selectedKeySaved ? "OpenAI API key found in local Trust5 storage." : "Add an OpenAI API key under API keys, or protect it in the Windows Companion vault."} Audio generation is billed separately from chat.</p>
                </div>
                <button type="button" className="secondary" onClick={grantVoiceAccess} disabled={accessBusy}>{accessBusy ? "Requesting…" : "Grant OpenAI speech access"}</button>
            </>}
            {selectedProvider.id === "elevenlabs" && <>
                <div className="trust5-provider-key-block">
                    <label htmlFor="trust5-elevenlabs-voice-id">ElevenLabs Voice ID</label>
                    <input id="trust5-elevenlabs-voice-id" value={elevenLabsVoiceDraft} onChange={(event) => setElevenLabsVoiceDraft(event.target.value)} placeholder="Paste a Voice ID from your ElevenLabs account" />
                    <div className="trust5-inline"><button type="button" className="secondary" onClick={saveElevenLabsVoiceId} disabled={!elevenLabsVoiceDraft.trim()}>Save Voice ID</button></div>
                    <p className="trust5-footnote">{selectedKeySaved ? "ElevenLabs API key found in local Trust5 storage." : "Add an ElevenLabs API key under API keys, or protect it in the Windows Companion vault."} Model: {elevenLabsModel}. Check your ElevenLabs plan and usage limits.</p>
                </div>
                <button type="button" className="secondary" onClick={grantVoiceAccess} disabled={accessBusy}>{accessBusy ? "Requesting…" : "Grant ElevenLabs speech access"}</button>
            </>}
            {status && <p className="trust5-progress" role="status">{status}</p>}
        </section>
    );
}
