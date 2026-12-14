import React, { useEffect, useState } from "react";
import "./Options.css";
import storageManager from "../services/storage/storageManager";
import { StorageCategoryEnum as C } from "../services/storage/enums";
import { listOllamaModels, pullOllamaModel } from "../services/ai/providerRouter";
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
    openaiModel: "gpt-4o-mini",
    anthropicModel: "claude-3-7-sonnet-20250219",
    geminiModel: "gemini-2.5-flash",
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
    const [modelProfiles, setModelProfiles] = useState([]);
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
                const initialProfiles = savedProfiles.length ? savedProfiles : [{
                    id: "default-local",
                    name: "Local default",
                    provider: loaded.provider,
                    model: loaded.provider === "anthropic" ? loaded.anthropicModel : loaded.provider === "gemini" ? loaded.geminiModel : loaded.provider === "openai" || loaded.provider === "openai-compatible" ? loaded.openaiModel : loaded.model,
                    baseUrl: loaded.provider === "ollama" ? loaded.ollamaBaseUrl : loaded.openaiBaseUrl
                }];
                setModelProfiles(initialProfiles);
                if (!loaded.activeModelProfileId || !initialProfiles.some((profile) => profile.id === loaded.activeModelProfileId)) {
                    loaded.activeModelProfileId = initialProfiles[0].id;
                    setSettings(loaded);
                }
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
            const settingsToSave = { ...settings, modelProfiles, fallbackProviders: parseFallbackProviders(fallbackProviderText) };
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

    const downloadModel = async () => {
        setBusy(true);
        setPullStatus("Starting model download…");
        try {
            await pullOllamaModel(settings.ollamaBaseUrl, pullName, (progress) => {
                const percent = progress.percent === null ? "" : " · " + progress.percent + "%";
                setPullStatus(progress.status + percent);
            });
            setPullStatus("Download complete. Refreshing installed models…");
            const found = await listOllamaModels(settings.ollamaBaseUrl);
            setModels(found);
            if (pullName.trim()) update("model", pullName.trim());
            setStatus("Model downloaded and ready to select.");
        } catch (error) {
            setPullStatus("Download failed: " + error.message);
        } finally {
            setBusy(false);
        }
    };

    const discoverModels = async () => {
        setBusy(true);
        setStatus("Connecting to Ollama…");
        try {
            const found = await listOllamaModels(settings.ollamaBaseUrl);
            setModels(found);
            setStatus(found.length ? "Found " + found.length + " local model(s)." : "Ollama is reachable but no models are installed.");
        } catch (error) {
            setStatus(error.message);
        } finally {
            setBusy(false);
        }
    };

    const activeModelKey = settings.provider === "anthropic" ? "anthropicModel" : settings.provider === "gemini" ? "geminiModel" : settings.provider === "openai" || settings.provider === "openai-compatible" ? "openaiModel" : "model";
    const activeModel = settings[activeModelKey];

    return (
        <div className="trust5-settings">
            <aside className="trust5-sidebar">
                <div className="trust5-brand"><img className="trust5-brand-icon" src="../images/icon128.png" alt="" /><div><strong>Trust5</strong><small>AI assistant</small></div></div>
                <div className="trust5-nav-active">Model & providers</div>
                <div className="trust5-nav-note">Your settings are stored in this Chrome profile.</div>
            </aside>
            <main className="trust5-main">
                <header className="trust5-header"><div><p className="trust5-eyebrow">PERSONAL WORKSPACE</p><h1>Model & provider settings</h1><p>Choose where Trust5 runs its AI conversations.</p></div><span className="trust5-local-pill">LOCAL PROFILE</span></header>
                <section className="trust5-card trust5-model-profiles">
                    <div className="trust5-section-heading"><div><h2>Model profiles</h2><p>Save separate models for different jobs and switch between them without overwriting your provider setup.</p></div></div>
                    <div className="trust5-profile-toolbar">
                        <select aria-label="Active model profile" value={settings.activeModelProfileId || modelProfiles[0]?.id || ""} onChange={(e) => update("activeModelProfileId", e.target.value)}>
                            {modelProfiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
                        </select>
                        <button type="button" className="secondary" onClick={() => {
                            const id = "profile-" + Date.now().toString(36);
                            const profile = { id, name: "New model", provider: "ollama", model: "gemma4:e4b", baseUrl: "http://localhost:11434" };
                            setModelProfiles((current) => [...current, profile]);
                            update("activeModelProfileId", id);
                        }}>＋ Add model</button>
                        <button type="button" className="danger" disabled={modelProfiles.length <= 1} onClick={() => {
                            const active = settings.activeModelProfileId;
                            const remaining = modelProfiles.filter((profile) => profile.id !== active);
                            setModelProfiles(remaining);
                            update("activeModelProfileId", remaining[0]?.id || "");
                        }}>Remove</button>
                    </div>
                    {modelProfiles.filter((profile) => profile.id === settings.activeModelProfileId).map((profile) => <div className="trust5-profile-editor" key={profile.id}>
                        <label>Profile name</label><input value={profile.name} onChange={(e) => setModelProfiles((current) => current.map((item) => item.id === profile.id ? { ...item, name: e.target.value } : item))} />
                        <label>Provider</label><select value={profile.provider} onChange={(e) => setModelProfiles((current) => current.map((item) => item.id === profile.id ? { ...item, provider: e.target.value, model: e.target.value === "ollama" ? "gemma4:e4b" : e.target.value === "gemini" ? "gemini-2.5-flash" : e.target.value === "anthropic" ? "claude-3-7-sonnet-20250219" : "gpt-4o-mini", baseUrl: e.target.value === "ollama" ? "http://localhost:11434" : "https://api.openai.com/v1" } : item))}>
                            <option value="ollama">Ollama · local</option><option value="openai">OpenAI</option><option value="anthropic">Anthropic Claude</option><option value="gemini">Google Gemini</option><option value="openai-compatible">OpenAI-compatible</option>
                        </select>
                        <label>Model name</label><input value={profile.model} onChange={(e) => setModelProfiles((current) => current.map((item) => item.id === profile.id ? { ...item, model: e.target.value } : item))} placeholder="Model identifier" />
                        <label>{profile.provider === "ollama" ? "Ollama server URL" : "API base URL"}</label><input value={profile.baseUrl} onChange={(e) => setModelProfiles((current) => current.map((item) => item.id === profile.id ? { ...item, baseUrl: e.target.value } : item))} />
                        <p className="trust5-footnote">API keys are shared securely by provider and are not copied into profile records. The selected profile is used for new chats.</p>
                    </div>)}
                </section>
                <section className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>AI provider</h2><p>Use a local model or connect an online provider.</p></div></div>
                    <label>Provider</label>
                    <select value={settings.provider} onChange={(e) => update("provider", e.target.value)}>
                        <option value="ollama">Ollama · local models</option>
                        <option value="openai">OpenAI</option>
                        <option value="anthropic">Anthropic Claude</option>
                        <option value="gemini">Google Gemini</option>
                        <option value="openai-compatible">OpenAI-compatible server</option>
                    </select>
                    {settings.provider === "ollama" && <>
                        <label>Ollama server address</label><input value={settings.ollamaBaseUrl} onChange={(e) => update("ollamaBaseUrl", e.target.value)} placeholder="http://localhost:11434" />
                        <div className="trust5-inline"><button type="button" className="secondary" onClick={discoverModels} disabled={busy}>Discover installed models</button><span>Keep Ollama running on your PC.</span></div>
                        <label>Download a model from the Ollama library</label>
                        <div className="trust5-inline"><input value={pullName} onChange={(e) => setPullName(e.target.value)} placeholder="e.g. qwen2.5:7b" /><button type="button" onClick={downloadModel} disabled={busy || !pullName.trim()}>Download</button></div>
                        {pullStatus && <p className="trust5-progress" role="status">{pullStatus}</p>}
                        {models.length > 0 && <><label>Installed local models</label><select value={settings.model} onChange={(e) => update("model", e.target.value)}>{models.map((m) => <option key={m.name} value={m.name}>{m.name}{m.parameterSize ? " · " + m.parameterSize : ""}</option>)}</select></>}
                        <label>Model name</label><input value={settings.model} onChange={(e) => update("model", e.target.value)} placeholder="gemma4:e4b" />
                    </>}
                    {(settings.provider === "openai" || settings.provider === "openai-compatible") && <>
                        <label>API base URL</label><input value={settings.openaiBaseUrl} onChange={(e) => update("openaiBaseUrl", e.target.value)} />
                        <label>Model name</label><input value={settings.openaiModel} onChange={(e) => update("openaiModel", e.target.value)} />
                    </>}
                    {settings.provider === "anthropic" && <><label>Model name</label><input value={settings.anthropicModel} onChange={(e) => update("anthropicModel", e.target.value)} /></>}
                    {settings.provider === "gemini" && <><label>Model name</label><input value={settings.geminiModel} onChange={(e) => update("geminiModel", e.target.value)} /></>}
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
                <section className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>API keys</h2><p>Keys are saved locally using the extension's encrypted storage. Never share this browser profile.</p></div></div>
                    {keyFields.map((field) => <div className="trust5-key-row" key={field.key}><div className="trust5-key-label"><strong>{field.label}</strong><small>{keys[field.key] ? "A key is saved" : "No key saved"}</small></div><input type="password" autoComplete="off" value={draftKeys[field.key] || ""} onChange={(e) => setDraftKeys((current) => ({ ...current, [field.key]: e.target.value }))} placeholder={keys[field.key] ? "Enter a replacement key" : "Paste API key"} />{keys[field.key] && <button type="button" className="danger" onClick={() => removeKey(field.key)} disabled={busy}>Remove</button>}</div>)}
                </section>
                <section className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Windows Companion</h2><p>Pair this extension with the local Windows service. The service currently stores and controls queued tasks; autonomous AI execution is not enabled yet.</p></div></div>
                    <label>Local Companion address</label>
                    <input value={settings.companionBaseUrl || DEFAULT_COMPANION_URL} onChange={(e) => update("companionBaseUrl", e.target.value)} placeholder="http://127.0.0.1:43127" />
                    <p className="trust5-footnote">Only loopback addresses on this PC are accepted. Start the Companion service and set TRUST5_EXTENSION_ID to this extension's ID before pairing.</p>
                    <div className="trust5-inline"><button type="button" className="secondary" onClick={connectCompanion} disabled={busy}>Test connection</button><button type="button" className="danger" onClick={stopCompanionWork} disabled={busy}>Stop all Companion work</button></div>
                    <p className="trust5-progress" role="status">{companionStatus}</p>
                </section>
                <section className="trust5-card">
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
                </section>
                <div className="trust5-savebar"><span role="status">{status}</span><button type="button" onClick={save} disabled={busy}>{busy ? "Please wait…" : "Save settings"}</button></div>
                <p className="trust5-footnote">Provider availability, context length and file limits depend on the model and service. Local models keep inference on your machine; external providers receive the prompts you send them.</p>
            </main>
        </div>
    );
}
