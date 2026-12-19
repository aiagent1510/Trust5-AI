import React, { useEffect, useState } from "react";
import storageManager from "../services/storage/storageManager";
import { StorageCategoryEnum as C } from "../services/storage/enums";
import voiceProviderCatalog from "../services/voice/voiceProviderCatalog.cjs";
import "./Options.css";

const { VOICE_PROVIDERS, searchVoiceCatalog, getVoiceProvider } = voiceProviderCatalog;

const OPENAI_VOICES = ["alloy", "ash", "coral", "echo", "fable", "onyx", "nova", "sage", "shimmer"];

export default function VoiceProviderPanel() {
    const [voiceProvider, setVoiceProvider] = useState("browser");
    const [voiceModelId, setVoiceModelId] = useState("browser-default");
    const [openAiVoice, setOpenAiVoice] = useState("alloy");
    const [voiceSearch, setVoiceSearch] = useState("");
    const [apiKeyDraft, setApiKeyDraft] = useState("");
    const [keySaved, setKeySaved] = useState(false);
    const [status, setStatus] = useState("");

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const [provider, modelId, openaiVoice, savedKey] = await Promise.all([
                    storageManager.getValue(C.Preferences, "voiceProvider"),
                    storageManager.getValue(C.Preferences, "voiceModelId"),
                    storageManager.getValue(C.Preferences, "openAiVoice"),
                    storageManager.getValue(C.ApiKeys, "voice_api_key"),
                ]);
                if (cancelled) return;
                const current = getVoiceProvider(provider) || getVoiceProvider("browser");
                const nextModel = current.models.some((model) => model.id === modelId) ? modelId : current.models[0].id;
                setVoiceProvider(current.id);
                setVoiceModelId(nextModel);
                setOpenAiVoice(openaiVoice || "alloy");
                setKeySaved(Boolean(savedKey));
            } catch (error) {
                if (!cancelled) setStatus("Could not load voice provider settings: " + error.message);
            }
        })();
        return () => { cancelled = true; };
    }, []);

    const selectedProvider = getVoiceProvider(voiceProvider) || getVoiceProvider("browser");
    const currentModelId = selectedProvider.models.some((model) => model.id === voiceModelId) ? voiceModelId : selectedProvider.models[0].id;
    const filteredProviders = searchVoiceCatalog(voiceSearch);
    const pickerProviders = filteredProviders.some((provider) => provider.id === selectedProvider.id)
        ? filteredProviders.map((provider) => provider.id === selectedProvider.id ? selectedProvider : provider)
        : [selectedProvider, ...filteredProviders];

    const chooseProviderModel = async (value) => {
        const separator = String(value || "").indexOf("::");
        if (separator < 0) return;
        const providerId = value.slice(0, separator);
        const modelId = value.slice(separator + 2);
        const provider = getVoiceProvider(providerId);
        if (!provider) return;
        setVoiceProvider(providerId);
        setVoiceModelId(modelId);
        setStatus("");
        try {
            await storageManager.setValue(C.Preferences, "voiceProvider", providerId);
            await storageManager.setValue(C.Preferences, "voiceModelId", modelId);
            if (providerId === "openai" && OPENAI_VOICES.includes(modelId)) {
                await storageManager.setValue(C.Preferences, "openAiVoice", modelId);
                setOpenAiVoice(modelId);
            }
            setStatus("Saved · " + provider.label + " · " + (provider.models.find((model) => model.id === modelId)?.label || modelId) + ".");
        } catch (error) {
            setStatus("Could not save the voice provider: " + error.message);
        }
    };

    const saveVoiceApiKey = async () => {
        const value = apiKeyDraft.trim();
        if (!value) return;
        try {
            await storageManager.setValue(C.ApiKeys, "voice_api_key", value);
            setApiKeyDraft("");
            setKeySaved(true);
            setStatus("Saved the " + selectedProvider.label + " API key in this Chrome profile.");
        } catch (error) {
            setStatus("Could not save the API key: " + error.message);
        }
    };

    const removeVoiceApiKey = async () => {
        try {
            await storageManager.setValue(C.ApiKeys, "voice_api_key", "");
            setKeySaved(false);
            setApiKeyDraft("");
            setStatus("Removed the saved speech provider API key.");
        } catch (error) {
            setStatus("Could not remove the API key: " + error.message);
        }
    };

    return (
        <section id="voice-providers" className="trust5-card" style={{ margin: "24px auto", maxWidth: 960 }}>
            <div className="trust5-section-heading"><div><h2>Voice providers and models</h2><p>Search every voice provider in the catalog by name, free tier, API protocol or model. Choosing one saves it as your speech provider and model.</p></div></div>
            <label htmlFor="voice-provider-search">Search voice providers, free tiers, APIs and models</label>
            <input id="voice-provider-search" type="search" value={voiceSearch} onChange={(event) => setVoiceSearch(event.target.value)} placeholder={"Search " + VOICE_PROVIDERS.length + " voice providers, for example EasyVoice, free, Kokoro or MCP"} />
            <select aria-label="Voice provider and model" value={selectedProvider.id + "::" + currentModelId} onChange={(event) => chooseProviderModel(event.target.value)}>
                {pickerProviders.map((provider) => (
                    <optgroup key={provider.id} label={provider.label + " · " + provider.free}>
                        {provider.models.map((model) => <option key={model.id} value={provider.id + "::" + model.id}>{model.label}</option>)}
                    </optgroup>
                ))}
                {pickerProviders.length === 0 && <option value={selectedProvider.id + "::" + currentModelId}>No match · {selectedProvider.label}</option>}
            </select>
            <p className="trust5-footnote">
                <strong>{selectedProvider.label}</strong> · {selectedProvider.free} · {selectedProvider.protocol} · <code>{selectedProvider.baseUrl}</code>. {selectedProvider.notes}
                {" "}{selectedProvider.keyUrl && <a href={selectedProvider.keyUrl} target="_blank" rel="noreferrer">Get API key</a>}
                {selectedProvider.keyUrl && selectedProvider.docsUrl && " · "}
                {selectedProvider.docsUrl && <a href={selectedProvider.docsUrl} target="_blank" rel="noreferrer">Docs</a>}
                {selectedProvider.pricingUrl && " · "}
                {selectedProvider.pricingUrl && <a href={selectedProvider.pricingUrl} target="_blank" rel="noreferrer">Pricing</a>}
            </p>
            {selectedProvider.keyHeader && <p className="trust5-footnote">Send the key as <code>{selectedProvider.keyHeader}</code>. Do not put the key in the URL.</p>}
            {selectedProvider.keyName === "voice_api_key" && (
                <div className="trust5-provider-key-block">
                    <label htmlFor="voice-provider-api-key">{selectedProvider.label} API key</label>
                    <input id="voice-provider-api-key" type="password" autoComplete="off" value={apiKeyDraft} onChange={(event) => setApiKeyDraft(event.target.value)} placeholder={keySaved ? "Key saved · enter a replacement to change it" : "Paste API key"} />
                    {keySaved && <small className="trust5-saved-key">Key saved on this device · <button type="button" className="trust5-text-button" onClick={removeVoiceApiKey}>Remove</button></small>}
                    <div className="trust5-inline"><button type="button" className="secondary" onClick={saveVoiceApiKey} disabled={!apiKeyDraft.trim()}>Save voice API key</button></div>
                    <p className="trust5-footnote">Saved locally in this Chrome profile. Usage and billing follow {selectedProvider.label}. For EasyVoice, use a free key from easyvoice.ae/account/keys. A free key allows 14 voices, 5,000 characters per day and 20 requests per minute.</p>
                </div>
            )}
            {selectedProvider.keyName === "openai" && <p className="trust5-footnote">OpenAI TTS uses your saved OpenAI API key. Save it under Privacy &amp; keys. Audio generation is billed separately from chat.</p>}
            {selectedProvider.keyName === "elevenlabs" && <p className="trust5-footnote">ElevenLabs uses your saved ElevenLabs API key and the voice ID set in Agent &amp; voice.</p>}
            {selectedProvider.id === "openai" && <p className="trust5-footnote">Selected model: {currentModelId}. OpenAI voice in Agent &amp; voice: {openAiVoice}.</p>}
            <p className="trust5-footnote">Free tiers and model names change often. Check the provider console before you rely on a limit. Trust5 stores this choice and the API key, but the Test voice button in Agent &amp; voice still uses the browser voice engine in this version.</p>
            {status && <p className="trust5-progress" role="status">{status}</p>}
        </section>
    );
}
