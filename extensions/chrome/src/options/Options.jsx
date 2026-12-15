import React, { useEffect, useState } from "react";
import "./Options.css";
import storageManager from "../services/storage/storageManager";
import { StorageCategoryEnum as C } from "../services/storage/enums";
import { listOllamaModels, listProviderModels, pullOllamaModel, testModelProfile } from "../services/ai/providerRouter";
import { testModelCapabilities } from "../services/ai/modelCapabilityTests";
import modelProfileUtils from "../services/ai/modelProfiles.cjs";

const { createModelProfile, getModelProfileDefaults, normalizeModelProfile, apiKeyNameForProvider } = modelProfileUtils;
import { testCompanionConnection, stopAllCompanionTasks, DEFAULT_URL as DEFAULT_COMPANION_URL } from "../services/work/companionClient";

const defaults = {
    provider: "ollama",
    modelProfiles: [],
    activeModelProfileId: "",
    autoFailover: false,
    fallbackProviders: [],
    allowCloudFallback: false,
    model: "gemma4:e4b",
    ollamaBaseUrl: "http://localhost:11434",
    openaiBaseUrl: "https://api.openai.com/v1",
    openaiModel: "gpt-6.2-sol",
    anthropicModel: "claude-sonnet-5-5",
    geminiModel: "gemini-3.8-flash",
    temperature: 0.7,
    maxTokens: 4096,
    systemPrompt: "You are Trust5, a capable, clear and helpful AI assistant. Be accurate, practical and transparent about uncertainty.",
    voiceOutput: false,
    voiceName: "",
    voiceRate: 1,
    voiceVolume: 1,
    handsFree: false,
    liveVoiceEnabled: false,
    liveVoiceSessionUrl: "http://127.0.0.1:3215/api/session",
    memoryEnabled: false,
    companionBaseUrl: DEFAULT_COMPANION_URL
};

const fallbackProviderNames = ["ollama", "gemini", "openai", "anthropic", "openai-compatible"];
const parseFallbackProviders = (value) => [...new Set(String(value || "").split(",").map((item) => item.trim().toLowerCase()).filter((item) => fallbackProviderNames.includes(item)))];

const keyFields = [
    { key: "openai", label: "OpenAI API key" },
    { key: "anthropic", label: "Anthropic API key" },
    { key: "gemini", label: "Google Gemini API key" },
    { key: "openai_compatible", label: "OpenAI-compatible API key (optional)" },
    { key: "companion", label: "Windows Companion pairing token" }
];

export default function Options() {
    const [settings, setSettings] = useState(defaults);
    const [activeSettingsSection, setActiveSettingsSection] = useState("models");
    const [modelProfiles, setModelProfiles] = useState([]);
    const [newModelProvider, setNewModelProvider] = useState("ollama");
    const [profileTestStates, setProfileTestStates] = useState({});
    const [testingProfileId, setTestingProfileId] = useState("");
    const [capabilityTestId, setCapabilityTestId] = useState("");
    const [capabilityStates, setCapabilityStates] = useState({});
    const [fallbackProviderText, setFallbackProviderText] = useState(defaults.fallbackProviders.join(", "));
    const [backupProviderToAdd, setBackupProviderToAdd] = useState("gemini");
    const [keys, setKeys] = useState({});
    const [draftKeys, setDraftKeys] = useState({});
    const [models, setModels] = useState([]);
    const [voiceOptions, setVoiceOptions] = useState([]);
    const [pullName, setPullName] = useState("");
    const [pullStatus, setPullStatus] = useState("");
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState("Loading your settings…");
    const [companionStatus, setCompanionStatus] = useState("Not connected");

    useEffect(() => {
        if (!("speechSynthesis" in window)) return;
        const loadVoices = () => setVoiceOptions(window.speechSynthesis.getVoices());
        loadVoices();
        window.speechSynthesis.addEventListener("voiceschanged", loadVoices);
        return () => window.speechSynthesis.removeEventListener("voiceschanged", loadVoices);
    }, []);

    useEffect(() => {
        (async () => {
            try {
                const prefs = await storageManager.getCategoryValues(C.Preferences);
                const loaded = { ...defaults };
                Object.keys(defaults).forEach((key) => {
                    if (prefs[key] !== undefined) loaded[key] = prefs[key];
                });
                setSettings(loaded);
                const savedProfiles = Array.isArray(prefs.modelProfiles) ? prefs.modelProfiles : [];
                const initialProfiles = savedProfiles.map((profile) => {
                    try { return normalizeModelProfile(profile); } catch (error) {
                        console.warn("[Trust5] Ignoring invalid saved model profile:", error.message);
                        return null;
                    }
                }).filter(Boolean);
                if (!initialProfiles.length) {
                    const provider = loaded.provider || "ollama";
                    const legacyModel = provider === "anthropic" ? loaded.anthropicModel :
                        provider === "gemini" ? loaded.geminiModel :
                        provider === "openai" || provider === "openai-compatible" ? loaded.openaiModel : loaded.model;
                    const legacyBaseUrl = provider === "ollama" ? loaded.ollamaBaseUrl :
                        provider === "openai" || provider === "openai-compatible" ? loaded.openaiBaseUrl : "";
                    initialProfiles.push({
                        ...createModelProfile(provider, "default-local", "Default model"),
                        model: legacyModel,
                        baseUrl: legacyBaseUrl || getModelProfileDefaults(provider).baseUrl,
                    });
                }
                setModelProfiles(initialProfiles);
                if (!loaded.activeModelProfileId || !initialProfiles.some((profile) => profile.id === loaded.activeModelProfileId)) {
                    loaded.activeModelProfileId = initialProfiles[0]?.id || "";
                }
                const initiallySelected = initialProfiles.find((profile) => profile.id === loaded.activeModelProfileId);
                if (initiallySelected) loaded.provider = initiallySelected.provider;
                setSettings(loaded);
                setFallbackProviderText((loaded.fallbackProviders || []).join(", "));
                const saved = {};
                for (const field of keyFields) {
                    saved[field.key] = await storageManager.getValue(C.ApiKeys, field.key);
                }
                setKeys(saved);
                setStatus("Settings loaded on this device.");
            } catch (error) {
                setStatus("Could not load settings: " + error.message);
            }
        })();
    }, []);

    const update = (key, value) => setSettings((current) => ({ ...current, [key]: value }));

    const save = async () => {
        setBusy(true);
        setStatus("Saving securely…");
        try {
            const normalizedProfiles = modelProfiles.map((profile) => normalizeModelProfile(profile));
            const activeId = normalizedProfiles.some((profile) => profile.id === settings.activeModelProfileId)
                ? settings.activeModelProfileId
                : (normalizedProfiles[0]?.id || "");
            const selected = normalizedProfiles.find((profile) => profile.id === activeId);
            const settingsToSave = {
                ...settings,
                provider: selected?.provider || settings.provider,
                modelProfiles: normalizedProfiles,
                activeModelProfileId: activeId,
                fallbackProviders: parseFallbackProviders(fallbackProviderText),
            };
            if (selected) {
                settingsToSave.model = selected.model;
                if (selected.provider === "ollama") settingsToSave.ollamaBaseUrl = selected.baseUrl;
                if (selected.provider === "openai" || selected.provider === "openai-compatible") {
                    settingsToSave.openaiModel = selected.model;
                    settingsToSave.openaiBaseUrl = selected.baseUrl;
                }
                if (selected.provider === "anthropic") settingsToSave.anthropicModel = selected.model;
                if (selected.provider === "gemini") settingsToSave.geminiModel = selected.model;
            }
            setModelProfiles(normalizedProfiles);
            setSettings(settingsToSave);
            for (const [key, value] of Object.entries(settingsToSave)) {
                await storageManager.setValue(C.Preferences, key, value);
            }
            for (const [key, value] of Object.entries(draftKeys)) {
                if (value.trim()) await storageManager.setValue(C.ApiKeys, key, value.trim());
            }
            const saved = { ...keys };
            for (const [key, value] of Object.entries(draftKeys)) if (value.trim()) saved[key] = value.trim();
            setKeys(saved);
            setDraftKeys({});
            setStatus("Saved. Your provider and model settings are ready.");
        } catch (error) {
            setStatus("Save failed: " + error.message);
        } finally {
            setBusy(false);
        }
    };

    const removeKey = async (key) => {
        setBusy(true);
        try {
            await storageManager.removeValue(C.ApiKeys, key);
            setKeys((current) => ({ ...current, [key]: "" }));
            setDraftKeys((current) => ({ ...current, [key]: "" }));
            setStatus("API key removed from this browser profile.");
        } catch (error) {
            setStatus("Could not remove key: " + error.message);
        } finally {
            setBusy(false);
        }
    };

    const connectCompanion = async () => {
        setBusy(true);
        setCompanionStatus("Checking local Companion…");
        try {
            const token = (draftKeys.companion || keys.companion || "").trim();
            const result = await testCompanionConnection(settings.companionBaseUrl, token);
            setCompanionStatus("Connected · " + result.taskCount + " task(s) · " + (result.health.version || "Companion"));
        } catch (error) {
            setCompanionStatus("Not connected · " + error.message);
        } finally { setBusy(false); }
    };

    const stopCompanionWork = async () => {
        setBusy(true);
        try {
            const token = (draftKeys.companion || keys.companion || "").trim();
            const result = await stopAllCompanionTasks(settings.companionBaseUrl, token);
            setCompanionStatus("Stop-all sent · " + result.paused + " task(s) paused.");
        } catch (error) { setCompanionStatus("Stop-all failed · " + error.message); }
        finally { setBusy(false); }
    };

    const updateModelProfile = (profileId, patch) => {
        setModelProfiles((current) => current.map((profile) => profile.id === profileId ? { ...profile, ...patch } : profile));
        if (profileId === settings.activeModelProfileId && patch.provider) update("provider", patch.provider);
        setProfileTestStates((current) => ({ ...current, [profileId]: "Configuration changed · test again before relying on this model." }));
        setCapabilityStates((current) => { const next = { ...current }; delete next[profileId]; return next; });
    };

    const changeProfileProvider = (profileId, provider) => {
        updateModelProfile(profileId, getModelProfileDefaults(provider));
        setModels([]);
        setPullStatus("");
    };

    const addModelProfile = () => {
        const id = "profile-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7);
        const providerNames = {
            ollama: "Ollama local",
            openai: "OpenAI",
            anthropic: "Anthropic Claude",
            gemini: "Google Gemini",
            "openai-compatible": "Custom OpenAI-compatible",
        };
        const providerName = providerNames[newModelProvider] || newModelProvider;
        const profile = createModelProfile(newModelProvider, id, "New " + providerName + " model");
        setModelProfiles((current) => [...current, profile]);
        update("activeModelProfileId", id);
        update("provider", profile.provider);
        setModels([]);
        setPullStatus("");
        setProfileTestStates((current) => ({ ...current, [id]: "Not tested yet." }));
        setStatus("Added a " + providerName + " profile. Discover available models, select one, add its API key if required, test it and save.");
    };

    const duplicateModelProfile = () => {
        const source = modelProfiles.find((profile) => profile.id === settings.activeModelProfileId);
        if (!source) return;
        const id = "profile-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7);
        const copy = { ...source, id, name: source.name + " copy" };
        setModelProfiles((current) => [...current, copy]);
        update("activeModelProfileId", id);
        update("provider", copy.provider);
        setProfileTestStates((current) => ({ ...current, [id]: "Not tested yet." }));
        setStatus("Profile duplicated. Change its settings and save when ready.");
    };

    const removeModelProfile = () => {
        if (modelProfiles.length <= 1) {
            setStatus("Keep at least one model profile. Add another profile before removing this one.");
            return;
        }
        const removedId = settings.activeModelProfileId;
        const remaining = modelProfiles.filter((profile) => profile.id !== removedId);
        setModelProfiles(remaining);
        update("activeModelProfileId", remaining[0]?.id || "");
        if (remaining[0]) update("provider", remaining[0].provider);
        setProfileTestStates((current) => {
            const next = { ...current };
            delete next[removedId];
            return next;
        });
        setModels([]);
        setStatus(remaining.length ? "Profile removed from the editor. Save settings to confirm the change." : "All profiles removed. Add a model profile to use assistant chat.");
    };

    const selectModelProfile = async (profileId) => {
        const selected = modelProfiles.find((profile) => profile.id === profileId);
        if (!selected) return;
        update("activeModelProfileId", profileId);
        update("provider", selected.provider);
        setModels([]);
        setPullStatus("");
        try {
            const normalized = modelProfiles.map((profile) => normalizeModelProfile(profile));
            await storageManager.setValue(C.Preferences, "modelProfiles", normalized);
            await storageManager.setValue(C.Preferences, "activeModelProfileId", profileId);
            await storageManager.setValue(C.Preferences, "provider", selected.provider);
            setStatus("Active model switched to " + selected.name + ". New assistant requests will use this profile.");
        } catch (error) {
            setStatus("Selection changed in the editor but could not be applied yet: " + error.message + " Save settings after fixing the profile.");
        }
    };

    const testCurrentModel = async () => {
        const selected = modelProfiles.find((profile) => profile.id === settings.activeModelProfileId);
        if (!selected) return;
        setTestingProfileId(selected.id);
        setProfileTestStates((current) => ({ ...current, [selected.id]: "Sending a live test request…" }));
        try {
            const normalized = normalizeModelProfile(selected);
            const keyName = apiKeyNameForProvider(normalized.provider);
            const result = await testModelProfile(normalized, keyName ? draftKeys[keyName] || "" : "");
            const preview = result.response.length > 90 ? result.response.slice(0, 87) + "…" : result.response;
            setProfileTestStates((current) => ({ ...current, [selected.id]: "Connected · " + result.provider + " · " + result.model + " · “" + preview + "”" }));
        } catch (error) {
            setProfileTestStates((current) => ({ ...current, [selected.id]: "Test failed · " + error.message }));
        } finally {
            setTestingProfileId("");
        }
    };

    const testCurrentCapabilities = async () => {
        const selected = modelProfiles.find((profile) => profile.id === settings.activeModelProfileId);
        if (!selected) return;
        setCapabilityTestId(selected.id);
        setCapabilityStates((current) => ({ ...current, [selected.id]: { loading: true } }));
        try {
            const normalized = normalizeModelProfile(selected);
            const keyName = apiKeyNameForProvider(normalized.provider);
            await testModelProfile(normalized, keyName ? draftKeys[keyName] || "" : "");
            const result = await testModelCapabilities(normalized, keyName ? draftKeys[keyName] || "" : "");
            setCapabilityStates((current) => ({ ...current, [selected.id]: result }));
        } catch (error) {
            setCapabilityStates((current) => ({ ...current, [selected.id]: { error: error.message } }));
        } finally {
            setCapabilityTestId("");
        }
    };

    const downloadModel = async () => {
        const selected = modelProfiles.find((profile) => profile.id === settings.activeModelProfileId);
        if (!selected || selected.provider !== "ollama") {
            setPullStatus("Select an Ollama profile before downloading a local model.");
            return;
        }
        setBusy(true);
        setPullStatus("Starting model download…");
        try {
            await pullOllamaModel(selected.baseUrl, pullName, (progress) => {
                const percent = progress.percent === null ? "" : " · " + progress.percent + "%";
                setPullStatus(progress.status + percent);
            });
            setPullStatus("Download complete. Refreshing installed models…");
            const found = await listOllamaModels(selected.baseUrl);
            setModels(found);
            if (pullName.trim()) updateModelProfile(selected.id, { model: pullName.trim() });
            setStatus("Model downloaded and assigned to the active profile. Save settings to keep the change.");
        } catch (error) {
            setPullStatus("Download failed: " + error.message);
        } finally {
            setBusy(false);
        }
    };

    const discoverModels = async () => {
        const selected = modelProfiles.find((profile) => profile.id === settings.activeModelProfileId);
        if (!selected) {
            setStatus("Select a model profile before discovering models.");
            return;
        }
        setBusy(true);
        setStatus("Connecting to " + selected.provider + " to retrieve available models…");
        setModels([]);
        try {
            const keyName = apiKeyNameForProvider(selected.provider);
            const keyOverride = keyName ? (draftKeys[keyName] || "") : "";
            const found = await listProviderModels(selected, keyOverride);
            setModels(found);
            setStatus(found.length
                ? "Found " + found.length + " available model(s) for " + selected.name + ". Choose one below, test it, then save."
                : "The provider responded, but did not return any selectable chat models.");
        } catch (error) {
            setStatus("Model discovery failed · " + error.message);
        } finally {
            setBusy(false);
        }
    };

    const activeProfile = modelProfiles.find((profile) => profile.id === settings.activeModelProfileId) || null;
    const activeTestStatus = activeProfile ? profileTestStates[activeProfile.id] : "";

    return (
        <div className="trust5-settings">
            <aside className="trust5-sidebar">
                <div className="trust5-brand"><div><strong>Trust5</strong><small>AI assistant</small></div></div>
                <nav className="trust5-sidebar-nav" aria-label="Trust5 settings">
                    <button type="button" className={activeSettingsSection === "models" ? "trust5-nav-item active" : "trust5-nav-item"} onClick={() => setActiveSettingsSection("models")}>Models & providers</button>
                    <button type="button" className={activeSettingsSection === "keys" ? "trust5-nav-item active" : "trust5-nav-item"} onClick={() => setActiveSettingsSection("keys")}>API keys</button>
                    <button type="button" className={activeSettingsSection === "companion" ? "trust5-nav-item active" : "trust5-nav-item"} onClick={() => setActiveSettingsSection("companion")}>Windows Companion</button>
                    <button type="button" className={activeSettingsSection === "voice" ? "trust5-nav-item active" : "trust5-nav-item"} onClick={() => setActiveSettingsSection("voice")}>Voice & Memory</button>
                </nav>
                <div className="trust5-nav-note">Your settings are stored in this Chrome profile.</div>
            </aside>
            <main className="trust5-main">
                <header className="trust5-header"><div><p className="trust5-eyebrow">TRUST5 SETTINGS</p><h1>{activeSettingsSection === "models" ? "Models & providers" : activeSettingsSection === "keys" ? "API keys" : activeSettingsSection === "companion" ? "Windows Companion" : "Voice & Memory"}</h1><p>{activeSettingsSection === "models" ? "Add model providers, discover the models available to your account, test them and choose which one Trust5 uses." : activeSettingsSection === "keys" ? "Manage provider credentials stored in this Chrome profile." : activeSettingsSection === "companion" ? "Connect Trust5 to the Windows Companion and control its task queue." : "Configure spoken responses, live voice, saved memory and response generation."}</p></div><span className="trust5-local-pill">LOCAL PROFILE</span></header>
                {activeSettingsSection === "models" && <>
                <section className="trust5-card trust5-model-profiles">
                    <div className="trust5-section-heading"><div><h2>Model manager</h2><p>Add, duplicate, edit, test, switch and remove independent model profiles. Assistant Chat supports all listed providers. Browser Agent currently requires Anthropic computer-use support and will use the selected Anthropic profile. Provider credentials are shared securely from the API keys section below; secrets are never stored inside profiles.</p></div></div>
                    <div className="trust5-new-model-row">
                        <div>
                            <label htmlFor="trust5-new-model-provider">Add a model provider</label>
                            <select id="trust5-new-model-provider" value={newModelProvider} onChange={(event) => setNewModelProvider(event.target.value)}>
                                <option value="ollama">Ollama · local models</option>
                                <option value="openai">OpenAI</option>
                                <option value="anthropic">Anthropic Claude</option>
                                <option value="gemini">Google Gemini</option>
                                <option value="openai-compatible">Custom OpenAI-compatible endpoint</option>
                            </select>
                        </div>
                        <button type="button" onClick={addModelProfile}>＋ Add model</button>
                    </div>
                    <div className="trust5-profiles-list" aria-label="Saved model profiles">
                        {modelProfiles.map((profile) => {
                            const selected = profile.id === settings.activeModelProfileId;
                            const providerName = profile.provider === "ollama" ? "Ollama" : profile.provider === "openai" ? "OpenAI" : profile.provider === "anthropic" ? "Anthropic" : profile.provider === "gemini" ? "Google Gemini" : "Custom endpoint";
                            return <button type="button" key={profile.id} className={selected ? "trust5-profile-choice active" : "trust5-profile-choice"} onClick={() => selectModelProfile(profile.id)} aria-pressed={selected}>
                                <span><strong>{profile.name}</strong><small>{providerName} · {profile.model}</small></span>
                                <em>{selected ? "Active" : "Select"}</em>
                            </button>;
                        })}
                    </div>
                    <div className="trust5-profile-actions">
                        <button type="button" className="secondary" onClick={duplicateModelProfile} disabled={!activeProfile}>Duplicate selected</button>
                        <button type="button" className="danger" onClick={removeModelProfile} disabled={!activeProfile || modelProfiles.length <= 1}>Remove selected</button>
                    </div>
                    {activeProfile ? <div className="trust5-profile-editor" key={activeProfile.id}>
                        <div className="trust5-profile-summary"><strong>{activeProfile.name}</strong><span>{activeProfile.provider} · {activeProfile.model}</span></div>
                        <label>Profile name</label>
                        <input value={activeProfile.name} onChange={(event) => updateModelProfile(activeProfile.id, { name: event.target.value })} placeholder="Give this model a useful name" />
                        <label>Provider</label>
                        <select value={activeProfile.provider} onChange={(event) => changeProfileProvider(activeProfile.id, event.target.value)}>
                            <option value="ollama">Ollama · local models</option>
                            <option value="openai">OpenAI</option>
                            <option value="anthropic">Anthropic Claude</option>
                            <option value="gemini">Google Gemini</option>
                            <option value="openai-compatible">OpenAI-compatible endpoint</option>
                        </select>
                        {["openai", "anthropic", "gemini"].includes(activeProfile.provider) && !keys[apiKeyNameForProvider(activeProfile.provider)] && !draftKeys[apiKeyNameForProvider(activeProfile.provider)] && <div className="trust5-key-needed"><span>An API key is needed before Trust5 can discover and test this provider's models.</span><button type="button" className="secondary" onClick={() => setActiveSettingsSection("keys")}>Add API key</button></div>}
                        <label>Model identifier</label>
                        <input value={activeProfile.model} onChange={(event) => updateModelProfile(activeProfile.id, { model: event.target.value })} placeholder="Enter the exact model identifier" />
                        {(activeProfile.provider === "ollama" || activeProfile.provider === "openai" || activeProfile.provider === "openai-compatible") && <>
                            <label>{activeProfile.provider === "ollama" ? "Ollama server URL" : "API base URL"}</label>
                            <input value={activeProfile.baseUrl || ""} onChange={(event) => updateModelProfile(activeProfile.id, { baseUrl: event.target.value })} placeholder={activeProfile.provider === "ollama" ? "http://localhost:11434" : activeProfile.provider === "openai" ? "https://api.openai.com/v1" : "http://localhost:1234/v1"} />
                        </>}
                        {(activeProfile.provider === "anthropic" || activeProfile.provider === "gemini") && <p className="trust5-footnote">Trust5 uses the official {activeProfile.provider === "gemini" ? "Google Gemini" : "Anthropic"} API endpoint for this profile. The model identifier above is sent as configured.</p>}
                        <div className="trust5-inline">
                            <button type="button" className="secondary" onClick={discoverModels} disabled={busy}>
                                {busy ? "Discovering…" : "Discover available models"}
                            </button>
                            <span>{activeProfile.provider === "ollama"
                                ? "Reads models installed on your local Ollama server."
                                : activeProfile.provider === "openai-compatible"
                                    ? "Reads models exposed by this compatible endpoint; authentication is optional."
                                    : "Reads the models exposed to the API key configured for this provider."}</span>
                        </div>
                        {models.length > 0 && <>
                            <label>Available models · {models.length} found</label>
                            <select value={activeProfile.model} onChange={(event) => updateModelProfile(activeProfile.id, { model: event.target.value })}>
                                {models.map((model) => <option key={model.name} value={model.name}>{model.displayName && model.displayName !== model.name ? model.displayName + " · " : ""}{model.name}{model.parameterSize ? " · " + model.parameterSize : ""}</option>)}
                            </select>
                        </>}
                        {activeProfile.provider === "ollama" && <>
                            <label>Download a model from the Ollama library</label>
                            <div className="trust5-inline"><input value={pullName} onChange={(event) => setPullName(event.target.value)} placeholder="e.g. qwen2.5:7b" /><button type="button" onClick={downloadModel} disabled={busy || !pullName.trim()}>Download</button></div>
                            {pullStatus && <p className="trust5-progress" role="status">{pullStatus}</p>}
                        </>}
                        <div className="trust5-profile-test">
                            <button type="button" onClick={testCurrentModel} disabled={testingProfileId === activeProfile.id || busy || !activeProfile.model?.trim()}>{testingProfileId === activeProfile.id ? "Testing model…" : "Test model connection"}</button>
                            <span role="status" aria-live="polite">{activeTestStatus || "Not tested yet. Test sends a short live prompt and confirms a text response."}</span>
                        </div>
                        <div className="trust5-capability-test">
                            <button type="button" className="secondary" onClick={testCurrentCapabilities} disabled={capabilityTestId === activeProfile.id || busy || !activeProfile.model?.trim()}>{capabilityTestId === activeProfile.id ? "Checking capabilities…" : "Test vision & tool use"}</button>
                            <span className="trust5-footnote">Runs live image-input and function-call tests against this exact model. A successful text test alone does not prove these features work.</span>
                            {capabilityStates[activeProfile.id] && !capabilityStates[activeProfile.id].loading && <div className="trust5-capability-results" role="status" aria-live="polite">
                                {capabilityStates[activeProfile.id].error ? <p>Capability test failed: {capabilityStates[activeProfile.id].error}</p> : <>
                                    <strong>Live capability results · {activeProfile.model}</strong>
                                    {["text", "vision", "tools"].map((kind) => {
                                        const item = capabilityStates[activeProfile.id][kind] || { status: "unknown", detail: "Not tested." };
                                        const label = kind === "tools" ? "Browser/tool calling" : kind === "vision" ? "Image understanding" : "Text chat";
                                        return <div className="trust5-capability-row" key={kind}><span>{label}</span><strong className={"trust5-capability-" + item.status}>{item.status === "supported" ? "Confirmed" : item.status === "unsupported" ? "Not supported" : "Not confirmed"}</strong><small>{item.detail}</small></div>;
                                    })}
                                    <small>Tested {new Date(capabilityStates[activeProfile.id].testedAt).toLocaleString()}</small>
                                </>}
                            </div>}
                        </div>
                        <p className="trust5-footnote">Changing a profile marks its previous test result as stale. Save settings to persist edits. Switching the active profile is applied immediately when the profile is valid.</p>
                        <p className="trust5-footnote">Screen Vision requires a vision-capable model. Text-only models may reject images. When a screenshot is attached, Trust5 sends it only to the active provider and disables automatic provider failover for that request.</p>
                    </div> : <p className="trust5-empty-profiles">No model profiles are configured. Select “Add model” to create one. Assistant chat will remain unavailable until a valid profile is saved.</p>}
                </section>
                <section className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Automatic provider failover</h2><p>Trust5 can move to a backup when the active provider hits a quota, rate limit or temporary service failure.</p></div></div>
                    <label className="trust5-check"><input type="checkbox" checked={!!settings.autoFailover} onChange={(e) => update("autoFailover", e.target.checked)} /> Enable automatic provider switching</label>
                    <label>Backup providers · add them in the order Trust5 should try</label>
                    <div className="trust5-backup-add">
                        <select value={backupProviderToAdd} onChange={(e) => setBackupProviderToAdd(e.target.value)}>
                            {fallbackProviderNames.filter((name) => !parseFallbackProviders(fallbackProviderText).includes(name)).map((name) => <option key={name} value={name}>{name === "ollama" ? "Ollama · local" : name === "gemini" ? "Google Gemini" : name === "openai" ? "OpenAI" : name === "anthropic" ? "Anthropic Claude" : "OpenAI-compatible"}</option>)}
                        </select>
                        <button type="button" className="trust5-add-provider" onClick={() => { const current = parseFallbackProviders(fallbackProviderText); if (!current.includes(backupProviderToAdd)) setFallbackProviderText([...current, backupProviderToAdd].join(", ")); }} disabled={parseFallbackProviders(fallbackProviderText).length >= fallbackProviderNames.length || parseFallbackProviders(fallbackProviderText).includes(backupProviderToAdd)} aria-label="Add backup provider">＋ Add</button>
                    </div>
                    <div className="trust5-backup-list">
                        {parseFallbackProviders(fallbackProviderText).map((name, index) => <div className="trust5-backup-item" key={name}><span className="trust5-backup-order">{index + 1}</span><span>{name === "ollama" ? "Ollama · local model" : name === "gemini" ? "Google Gemini" : name === "openai" ? "OpenAI" : name === "anthropic" ? "Anthropic Claude" : "OpenAI-compatible"}</span><button type="button" onClick={() => setFallbackProviderText(parseFallbackProviders(fallbackProviderText).filter((item) => item !== name).join(", "))} aria-label={"Remove " + name}>×</button></div>)}
                        {!parseFallbackProviders(fallbackProviderText).length && <p className="trust5-footnote">No backup providers added yet. Use ＋ Add to build your failover list.</p>}
                    </div>
                    <p className="trust5-footnote">Allowed names: ollama, gemini, openai, anthropic, openai-compatible. Separate providers with commas; order sets priority. Unknown names are ignored when saved. Trust5 skips backups without the required API key or local model configuration.</p>
                    {settings.provider === "ollama" && <label className="trust5-check"><input type="checkbox" checked={!!settings.allowCloudFallback} onChange={(e) => update("allowCloudFallback", e.target.checked)} /> Allow cloud backups when my local Ollama model fails</label>}
                    {settings.provider === "ollama" && <p className="trust5-footnote">Privacy: this is off by default. When enabled, the conversation being answered can be sent to the selected cloud provider.</p>}
                </section>
                </>}
                {activeSettingsSection === "keys" && <section className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>API keys</h2><p>Keys are saved locally using the extension's encrypted storage. Never share this browser profile.</p></div></div>
                    {keyFields.map((field) => <div className="trust5-key-row" key={field.key}><div className="trust5-key-label"><strong>{field.label}</strong><small>{keys[field.key] ? "A key is saved" : "No key saved"}</small></div><input type="password" autoComplete="off" value={draftKeys[field.key] || ""} onChange={(e) => setDraftKeys((current) => ({ ...current, [field.key]: e.target.value }))} placeholder={keys[field.key] ? "Enter a replacement key" : "Paste API key"} />{keys[field.key] && <button type="button" className="danger" onClick={() => removeKey(field.key)} disabled={busy}>Remove</button>}</div>)}
                </section>}
                {activeSettingsSection === "companion" && <section className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Windows Companion</h2><p>Pair this extension with the local Windows service. The service currently stores and controls queued tasks; autonomous AI execution is not enabled yet.</p></div></div>
                    <label>Local Companion address</label>
                    <input value={settings.companionBaseUrl || DEFAULT_COMPANION_URL} onChange={(e) => update("companionBaseUrl", e.target.value)} placeholder="http://127.0.0.1:43127" />
                    <p className="trust5-footnote">Only loopback addresses on this PC are accepted. Start the Companion service and set TRUST5_EXTENSION_ID to this extension's ID before pairing.</p>
                    <div className="trust5-inline"><button type="button" className="secondary" onClick={connectCompanion} disabled={busy}>Test connection</button><button type="button" className="danger" onClick={stopCompanionWork} disabled={busy}>Stop all Companion work</button></div>
                    <p className="trust5-progress" role="status">{companionStatus}</p>
                </section>}
                {activeSettingsSection === "voice" && <section className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Generation</h2><p>Control response length and creativity.</p></div></div>
                    <div className="trust5-grid"><div><label>Temperature · {settings.temperature}</label><input type="range" min="0" max="2" step="0.1" value={settings.temperature} onChange={(e) => update("temperature", Number(e.target.value))} /></div><div><label>Maximum output tokens</label><input type="number" min="256" max="32768" step="256" value={settings.maxTokens} onChange={(e) => update("maxTokens", Number(e.target.value))} /></div></div>
                    <div className="trust5-voice-options">
                        <label className="trust5-check"><input type="checkbox" checked={!!settings.voiceOutput} onChange={(e) => update("voiceOutput", e.target.checked)} /> Speak Trust5 responses aloud</label>
                        <label className="trust5-check"><input type="checkbox" checked={!!settings.handsFree} onChange={(e) => update("handsFree", e.target.checked)} /> Enable continuous listening after I press the microphone</label>
                        <label className="trust5-check"><input type="checkbox" checked={!!settings.liveVoiceEnabled} onChange={(e) => update("liveVoiceEnabled", e.target.checked)} /> Enable GPT-Live natural speech-to-speech</label>
                        <label className="trust5-check"><input type="checkbox" checked={!!settings.memoryEnabled} onChange={(e) => update("memoryEnabled", e.target.checked)} /> Use saved Trust5 Memory notes when answering</label>
                        <label>Live voice session server URL</label><input type="url" value={settings.liveVoiceSessionUrl} onChange={(e) => update("liveVoiceSessionUrl", e.target.value)} placeholder="http://127.0.0.1:3215/api/session" />
                        <p className="trust5-footnote">Live voice is optional and uses OpenAI API billing. Run the separate local session server; keep your permanent API key on that server, not in this extension.</p>
                        <label>Spoken response voice</label><select value={settings.voiceName} onChange={(e) => update("voiceName", e.target.value)}><option value="">Browser default (English UK preferred)</option>{voiceOptions.map((voice) => <option key={voice.voiceURI} value={voice.name}>{voice.name} · {voice.lang}{voice.default ? " · default" : ""}</option>)}</select>
                        <div className="trust5-grid"><div><label>Speech speed · {settings.voiceRate}×</label><input type="range" min="0.7" max="1.5" step="0.05" value={settings.voiceRate} onChange={(e) => update("voiceRate", Number(e.target.value))} /></div><div><label>Speech volume · {Math.round(settings.voiceVolume * 100)}%</label><input type="range" min="0" max="1" step="0.05" value={settings.voiceVolume} onChange={(e) => update("voiceVolume", Number(e.target.value))} /></div></div>
                    </div>
                    <label>System instructions</label><textarea rows="4" value={settings.systemPrompt} onChange={(e) => update("systemPrompt", e.target.value)} />
                </section>}
                <div className="trust5-savebar"><span role="status">{status}</span><button type="button" onClick={save} disabled={busy}>{busy ? "Please wait…" : "Save settings"}</button></div>
                <p className="trust5-footnote">Provider availability, context length and file limits depend on the model and service. Local models keep inference on your machine; external providers receive the prompts you send them.</p>
            </main>
        </div>
    );
}
