import React, { useEffect, useRef, useState } from "react";
import "./Options.css";
import storageManager from "../services/storage/storageManager";
import { StorageCategoryEnum as C } from "../services/storage/enums";
import { listOllamaModels, listProviderModels, pullOllamaModel, testModelProfileCapabilities } from "../services/ai/providerRouter";
import modelProfileUtils from "../services/ai/modelProfiles.cjs";

const { createModelProfile, getModelProfileDefaults, normalizeModelProfile, apiKeyNameForProvider, getProviderLabel, PROVIDER_DEFINITIONS, SUPPORTED_PROVIDERS, isOpenAICompatibleProvider, providerRequiresApiKey } = modelProfileUtils;
import { testCompanionConnection, stopAllCompanionTasks, DEFAULT_URL as DEFAULT_COMPANION_URL } from "../services/work/companionClient";
import { LiveVoiceClient } from "../services/voice/liveVoiceClient";
import { GeminiLiveClient } from "../services/voice/geminiLiveClient";
import backup from "../services/storage/backup.js";
import { discoverModels } from "../services/ai/networkDiscovery.js";
import usageTracker from "../services/ai/usageTracker.js";
import { scoutProfiles, freeOptions } from "../services/ai/providerScout.cjs";
import { listDatabases, getDatabaseVersion } from "../services/storage/databaseMigration.cjs";
import updateClient from "../services/update/updateClient.cjs";

const defaults = {
    provider: "ollama",
    modelProfiles: [],
    activeModelProfileId: "",
    modelProfileCapabilities: {},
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
    liveVoiceProvider: "gpt-live",
    geminiApiKey: "",
    geminiModel: "gemini-2.0-flash-exp",
    memoryEnabled: false,
    companionBaseUrl: DEFAULT_COMPANION_URL,
    ocrEnabled: true,
    ocrLanguage: "eng",
    swarmConcurrency: 3,
    swarmMaxRevisions: 1,
};

const fallbackProviderNames = SUPPORTED_PROVIDERS;
const parseFallbackProviders = (value) => [...new Set(String(value || "").split(",").map((item) => item.trim().toLowerCase()).filter((item) => fallbackProviderNames.includes(item)))];

const keyFields = [
    ...Object.entries(PROVIDER_DEFINITIONS)
        .filter(([, definition]) => definition.keyName)
        .map(([provider, definition]) => ({
            key: definition.keyName,
            label: definition.label + (definition.requiresKey ? " API key" : " API key (optional)"),
        })),
    { key: "companion", label: "Windows Companion pairing token" },
];

export default function Options() {
    const [settings, setSettings] = useState(defaults);
    const [activeSettingsSection, setActiveSettingsSection] = useState("models");
    const [modelProfiles, setModelProfiles] = useState([]);
    const [newModelProvider, setNewModelProvider] = useState("ollama");
    const [profileTestStates, setProfileTestStates] = useState({});
    const [testingProfileId, setTestingProfileId] = useState("");
    const capabilityTestAbort = useRef(null);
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
    const [backupNotice, setBackupNotice] = useState("");
    const [backupBusy, setBackupBusy] = useState(false);
    const backupFileRef = useRef(null);
    const [networkResult, setNetworkResult] = useState(null);
    const [networkBusy, setNetworkBusy] = useState(false);
    const [usageSummary, setUsageSummary] = useState(null);
    const [usageResetting, setUsageResetting] = useState(false);
    const [updateSettings, setUpdateSettings] = useState({ channel: "stable", lastChecked: null, updateAvailable: false, targetVersion: null, state: "idle", error: null });
    const [updateChecking, setUpdateChecking] = useState(false);
    const [updateApplying, setUpdateApplying] = useState(false);
    const [updateResult, setUpdateResult] = useState(null);
    const [scoutResults, setScoutResults] = useState(null);
    const [scoutMessage, setScoutMessage] = useState("");
    const [dbStatus, setDbStatus] = useState(null);
    const [dbBusy, setDbBusy] = useState(false);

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
                loadUpdateSettings();
            } catch (error) {
                setStatus("Could not load settings: " + error.message);
            }
        })();
    }, []);

    const update = (key, value) => setSettings((current) => ({ ...current, [key]: value }));

    const save = async () => {
        setBusy(true);
        setStatus("Saving settings…");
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

    const exportTrust5Backup = async () => {
        setBackupBusy(true);
        try {
            const exported = await backup.exportBackup();
            const blob = new Blob([JSON.stringify(exported, null, 2)], { type: "application/json" });
            const url = URL.createObjectURL(blob);
            const link = document.createElement("a");
            link.href = url;
            link.download = "trust5-backup-" + new Date().toISOString().slice(0, 10) + ".json";
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 4000);
            setBackupNotice("Backup downloaded. It contains API keys — store it somewhere safe.");
        } catch (error) { setBackupNotice("Export failed: " + error.message); }
        finally { setBackupBusy(false); }
    };

    const importTrust5Backup = async (event) => {
        const file = event.target.files && event.target.files[0];
        event.target.value = "";
        if (!file) return;
        setBackupBusy(true);
        try {
            const payload = JSON.parse(await file.text());
            const res = await backup.importBackup(payload, { mode: "replace" });
            setBackupNotice(res.ok ? ("Backup restored (" + res.written.local + " local keys). Reload if settings look stale.") : ("Restore failed: " + res.error));
        } catch (error) { setBackupNotice("Restore failed: not valid backup JSON (" + error.message + ")"); }
        finally { setBackupBusy(false); }
    };

    const detectLocalModels = async () => {
        setNetworkBusy(true);
        setNetworkResult(null);
        try {
            const found = await discoverModels({ includeLan: false, timeoutMs: 3000 });
            setNetworkResult(found || []);
        } catch (error) { setNetworkResult({ error: error.message }); }
        finally { setNetworkBusy(false); }
    };

    const loadUsageSummary = async () => {
        try { setUsageSummary(await usageTracker.summarize()); }
        catch (error) { setUsageSummary({ error: error.message }); }
    };

    const resetUsage = async () => {
        setUsageResetting(true);
        try { await usageTracker.reset(); setUsageSummary(null); setBackupNotice("Usage history reset."); }
        catch (error) { setBackupNotice("Usage reset failed: " + error.message); }
        finally { setUsageResetting(false); }
    };

    const loadUpdateSettings = async () => {
        try { setUpdateSettings(await updateClient.readSettings()); }
        catch (error) { setBackupNotice("Update settings load failed: " + error.message); }
    };

    const checkForUpdates = async () => {
        setUpdateChecking(true);
        setUpdateResult(null);
        try {
            const result = await updateClient.checkForUpdates();
            setUpdateSettings(result.settings || (await updateClient.readSettings()));
            if (result.error) setUpdateResult({ error: result.error });
            else setUpdateResult({
                updateAvailable: result.updateAvailable,
                latestVersion: result.latestVersion,
                currentVersion: result.currentVersion,
                channel: result.channel,
                downloadUrl: result.downloadUrl,
                sha256: result.sha256,
            });
        } catch (error) { setUpdateResult({ error: error.message }); }
        finally { setUpdateChecking(false); }
    };

    const downloadUpdate = async () => {
        setUpdateApplying(true);
        setUpdateResult(null);
        try {
            const expectedSha256 = updateResult && updateResult.sha256 ? updateResult.sha256 : null;
            const result = await updateClient.downloadVerified({ url: updateResult.downloadUrl, expectedSha256 });
            setUpdateSettings(await updateClient.readSettings());
            setUpdateResult({
                ...(updateResult || {}),
                downloaded: result.ok,
                sha256: result.sha256 || (updateResult && updateResult.sha256) || null,
                verified: result.verified,
                error: result.error,
            });
        } catch (error) { setUpdateResult({ error: error.message }); }
        finally { setUpdateApplying(false); }
    };

    const copyApplyCommand = async () => {
        const command = "trust5 update apply ~/Downloads/trust5-ai-assistant-enhanced.zip";
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(command);
            setBackupNotice("Apply command copied: " + command);
        } catch (error) {
            setBackupNotice("Copy failed. Run: " + command);
        }
    };

    const rollbackGuidance = () => {
        setBackupNotice("Rollback runs on the machine that owns the build: `trust5 update rollback` (or the Windows Companion → Update → Rollback). The extension itself cannot replace its own running code.");
    };

    const runScout = () => {
        setScoutResults(scoutProfiles(modelProfiles, keys));
        setScoutMessage(modelProfiles.length
            ? "Scanned " + modelProfiles.length + " saved profile(s). Key values are never displayed or logged."
            : "No saved model profiles yet. Add a profile or choose a free/local option below.");
    };

    const addFreeProfile = (provider) => {
        const id = "profile-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7);
        const profile = createModelProfile(provider, id, "Free " + getProviderLabel(provider));
        setModelProfiles((current) => [...current, profile]);
        update("activeModelProfileId", id);
        update("provider", provider);
        setModels([]);
        setPullStatus("");
        setProfileTestStates((current) => ({ ...current, [id]: "Not tested yet." }));
        setScoutResults(null);
        setScoutMessage((providerRequiresApiKey(provider)
            ? "Added a " + getProviderLabel(provider) + " profile. Add its free credential in API keys, then discover/test and save. "
            : "Added a local " + getProviderLabel(provider) + " profile. Start the server, discover models, test and save. ") +
            "Free-tier limits and terms change — verify them with the provider.");
    };

    const checkDatabases = async () => {
        setDbBusy(true);
        const results = [];
        for (const info of listDatabases()) {
            try {
                const actual = await getDatabaseVersion(info.name);
                results.push({ ...info, actual, state: actual === info.version ? "current" : "upgrade" });
            } catch (error) {
                results.push({ ...info, actual: null, state: "error", error: error.message });
            }
        }
        setDbStatus(results);
        setDbBusy(false);
    };

    const updateModelProfile = (profileId, patch) => {
        setModelProfiles((current) => current.map((profile) => profile.id === profileId ? { ...profile, ...patch } : profile));
        if (profileId === settings.activeModelProfileId && patch.provider) update("provider", patch.provider);
        setProfileTestStates((current) => ({ ...current, [profileId]: "Configuration changed · test again before relying on this model." }));
    };

    const changeProfileProvider = (profileId, provider) => {
        updateModelProfile(profileId, getModelProfileDefaults(provider));
        setModels([]);
        setPullStatus("");
    };

    const addModelProfile = () => {
        const id = "profile-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7);
        const providerName = getProviderLabel(newModelProvider);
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
        const controller = new AbortController();
        capabilityTestAbort.current = controller;
        setTestingProfileId(selected.id);
        setProfileTestStates((current) => ({ ...current, [selected.id]: "Starting capability checks…" }));
        try {
            const normalized = normalizeModelProfile(selected);
            const keyName = apiKeyNameForProvider(normalized.provider);
            const result = await testModelProfileCapabilities(
                normalized,
                keyName ? draftKeys[keyName] || "" : "",
                {
                    signal: controller.signal,
                    onProgress: ({ stage, status, detail }) => {
                        const label = stage === "text" ? "Text" : stage === "tools" ? "Tool calling" : "Vision";
                        setProfileTestStates((current) => ({
                            ...current,
                            [selected.id]: label + " · " + status + (detail ? " · " + detail : ""),
                        }));
                    },
                }
            );
            const summary = ["text", "tools", "vision"].map((key) => {
                const label = key === "text" ? "Text" : key === "tools" ? "Tools" : "Vision";
                return label + ": " + result.results[key];
            }).join(" · ");
            setProfileTestStates((current) => ({ ...current, [selected.id]: result.overall.toUpperCase() + " · " + summary }));
            const savedCapabilities = await storageManager.getValue(C.Preferences, "modelProfileCapabilities") || {};
            const nextCapabilities = {
                ...savedCapabilities,
                [selected.id]: { ...result.results, testedAt: new Date().toISOString(), provider: result.provider, model: result.model },
            };
            await storageManager.setValue(C.Preferences, "modelProfileCapabilities", nextCapabilities);
        } catch (error) {
            setProfileTestStates((current) => ({
                ...current,
                [selected.id]: error.name === "AbortError" ? "Test cancelled." : "Test failed · " + error.message,
            }));
        } finally {
            if (capabilityTestAbort.current === controller) capabilityTestAbort.current = null;
            setTestingProfileId("");
        }
    };

    const cancelCapabilityTest = () => {
        capabilityTestAbort.current?.abort();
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
                    <button type="button" className={activeSettingsSection === "advanced" ? "trust5-nav-item active" : "trust5-nav-item"} onClick={() => setActiveSettingsSection("advanced")}>Advanced · Swarm &amp; Data</button>
                    <button type="button" className={activeSettingsSection === "scout" ? "trust5-nav-item active" : "trust5-nav-item"} onClick={() => setActiveSettingsSection("scout")}>Provider scout &amp; free</button>
                    <button type="button" className={activeSettingsSection === "update" ? "trust5-nav-item active" : "trust5-nav-item"} onClick={() => setActiveSettingsSection("update")}>Update</button>
                </nav>
                <div className="trust5-nav-note">Your settings are stored in this Chrome profile.</div>
            </aside>
            <main className="trust5-main">
                <header className="trust5-header"><div><p className="trust5-eyebrow">TRUST5 SETTINGS</p><h1>{activeSettingsSection === "models" ? "Models & providers" : activeSettingsSection === "keys" ? "API keys" : activeSettingsSection === "companion" ? "Windows Companion" : activeSettingsSection === "scout" ? "Provider scout & free" : activeSettingsSection === "update" ? "Update" : activeSettingsSection === "voice" ? "Voice & Memory" : "Advanced · Swarm & Data"}</h1><p>{activeSettingsSection === "models" ? "Add model providers, discover the models available to your account, test them and choose which one Trust5 uses." : activeSettingsSection === "keys" ? "Manage provider credentials stored in this Chrome profile." : activeSettingsSection === "companion" ? "Connect Trust5 to the Windows Companion and control its task queue." : activeSettingsSection === "scout" ? "Scan your saved profiles for local/free options, check credential presence, and add a free or local model without guessing." : activeSettingsSection === "update" ? "Check GitHub releases for a new version. Downloads are SHA256-verified when a published checksum is available; the local Trust5 engine installs, backs up, health-checks and can roll back the build." : activeSettingsSection === "voice" ? "Configure spoken responses, live voice, saved memory and response generation." : "Configure swarm defaults, export/restore backups, discover local model servers and view AI usage."}</p></div><span className="trust5-local-pill">LOCAL PROFILE</span></header>
                {activeSettingsSection === "models" && <>
                <section className="trust5-card trust5-model-profiles">
                    <div className="trust5-section-heading"><div><h2>Model manager</h2><p>Add, duplicate, edit, test, switch and remove independent model profiles. Assistant Chat supports all listed providers. Browser Agent currently requires Anthropic computer-use support and will use the selected Anthropic profile. Provider credentials are stored separately in the API keys section; secrets are never stored inside model profiles.</p></div></div>
                    <div className="trust5-new-model-row">
                        <div>
                            <label htmlFor="trust5-new-model-provider">Add a model provider</label>
                            <select id="trust5-new-model-provider" value={newModelProvider} onChange={(event) => setNewModelProvider(event.target.value)}>
                                {SUPPORTED_PROVIDERS.map((provider) => <option key={provider} value={provider}>{getProviderLabel(provider)}</option>)}
                            </select>
                        </div>
                        <button type="button" onClick={addModelProfile}>＋ Add model</button>
                    </div>
                    <label htmlFor="trust5-saved-model-profile">Active model profile</label>
                    <select id="trust5-saved-model-profile" value={settings.activeModelProfileId || ""} onChange={(event) => selectModelProfile(event.target.value)} aria-label="Active model profile">
                        {modelProfiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name} · {getProviderLabel(profile.provider)} · {profile.model}</option>)}
                    </select>
                    <div className="trust5-profile-actions">
                        <button type="button" className="secondary" onClick={duplicateModelProfile} disabled={!activeProfile}>Duplicate selected</button>
                        <button type="button" className="danger" onClick={removeModelProfile} disabled={!activeProfile || modelProfiles.length <= 1}>Remove selected</button>
                    </div>
                    {activeProfile ? <div className="trust5-profile-editor" key={activeProfile.id}>
                        <div className="trust5-profile-summary"><strong>{activeProfile.name}</strong><span>{getProviderLabel(activeProfile.provider)} · {activeProfile.model}</span></div>
                        <label>Profile name</label>
                        <input value={activeProfile.name} onChange={(event) => updateModelProfile(activeProfile.id, { name: event.target.value })} placeholder="Give this model a useful name" />
                        <label>Provider</label>
                        <select value={activeProfile.provider} onChange={(event) => changeProfileProvider(activeProfile.id, event.target.value)}>
                            {SUPPORTED_PROVIDERS.map((provider) => <option key={provider} value={provider}>{getProviderLabel(provider)}</option>)}
                        </select>
                        {providerRequiresApiKey(activeProfile.provider) && !keys[apiKeyNameForProvider(activeProfile.provider)] && !draftKeys[apiKeyNameForProvider(activeProfile.provider)] && <div className="trust5-key-needed"><span>An API key is needed before Trust5 can discover and test this provider's models.</span><button type="button" className="secondary" onClick={() => setActiveSettingsSection("keys")}>Add API key</button></div>}
                        <label>Model identifier</label>
                        <input value={activeProfile.model} onChange={(event) => updateModelProfile(activeProfile.id, { model: event.target.value })} placeholder="Enter the exact model identifier" />
                        {(activeProfile.provider === "ollama" || activeProfile.provider === "openai" || isOpenAICompatibleProvider(activeProfile.provider)) && <>
                            <label>{activeProfile.provider === "ollama" ? "Ollama server URL" : "API base URL"}</label>
                            <input value={activeProfile.baseUrl || ""} onChange={(event) => updateModelProfile(activeProfile.id, { baseUrl: event.target.value })} placeholder={getModelProfileDefaults(activeProfile.provider).baseUrl} />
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
                            <button type="button" onClick={testCurrentModel} disabled={testingProfileId === activeProfile.id || busy || !activeProfile.model?.trim()}>{testingProfileId === activeProfile.id ? "Testing capabilities…" : "Test model capabilities"}</button>
                            {testingProfileId === activeProfile.id && <button type="button" onClick={cancelCapabilityTest}>Cancel test</button>}
                            <span role="status" aria-live="polite">{activeTestStatus || "Runs live text, tool-calling and vision checks. Results show what this exact model can actually do."}</span>
                        </div>
                        <p className="trust5-footnote">Changing a profile marks its previous test result as stale. Save settings to persist edits. Switching the active profile is applied immediately when the profile is valid.</p>
                        <p className="trust5-footnote">Screen Vision requires a vision-capable model. Text-only models may reject images. When a screenshot is attached, Trust5 sends it only to the active provider and disables automatic provider failover for that request.</p>
                    </div> : <p className="trust5-empty-profiles">No model profiles are configured. Select “Add model” to create one. Assistant chat will remain unavailable until a valid profile is saved.</p>}
                </section>
                <section className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Automatic provider failover</h2><p>Trust5 can move to a backup profile when the active provider hits a quota, rate limit or temporary service failure.</p></div></div>
                    <label className="trust5-check"><input type="checkbox" checked={!!settings.autoFailover} onChange={(e) => update("autoFailover", e.target.checked)} /> Enable automatic provider switching</label>
                    <label>Backup providers · add them in the order Trust5 should try</label>
                    <div className="trust5-backup-add">
                        <select value={backupProviderToAdd} onChange={(e) => setBackupProviderToAdd(e.target.value)}>
                            {fallbackProviderNames.filter((name) => !parseFallbackProviders(fallbackProviderText).includes(name)).map((name) => <option key={name} value={name}>{getProviderLabel(name)}</option>)}
                        </select>
                        <button type="button" className="trust5-add-provider" onClick={() => { const current = parseFallbackProviders(fallbackProviderText); if (!current.includes(backupProviderToAdd)) setFallbackProviderText([...current, backupProviderToAdd].join(", ")); }} disabled={parseFallbackProviders(fallbackProviderText).length >= fallbackProviderNames.length || parseFallbackProviders(fallbackProviderText).includes(backupProviderToAdd)} aria-label="Add backup provider">＋ Add</button>
                    </div>
                    <div className="trust5-backup-list">
                        {parseFallbackProviders(fallbackProviderText).map((name, index) => <div className="trust5-backup-item" key={name}><span className="trust5-backup-order">{index + 1}</span><span>{getProviderLabel(name)}</span><button type="button" onClick={() => setFallbackProviderText(parseFallbackProviders(fallbackProviderText).filter((item) => item !== name).join(", "))} aria-label={"Remove " + name}>×</button></div>)}
                        {!parseFallbackProviders(fallbackProviderText).length && <p className="trust5-footnote">No backup providers added yet. Use ＋ Add to build your failover list.</p>}
                    </div>
                    <p className="trust5-footnote">Backups must have a saved model profile and required API key. If Ollama is primary, cloud failover remains off unless you explicitly allow it.</p>
                    {settings.provider === "ollama" && <label className="trust5-check"><input type="checkbox" checked={!!settings.allowCloudFallback} onChange={(e) => update("allowCloudFallback", e.target.checked)} /> Allow cloud backups when my local Ollama model fails</label>}
                    {settings.provider === "ollama" && <p className="trust5-footnote">Privacy: this is off by default. When enabled, the conversation being answered can be sent to the selected cloud provider.</p>}
                </section>
                </>}
                {activeSettingsSection === "keys" && <section className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>API keys</h2><p>Keys are saved in this Chrome profile using locally reversible encryption. This does not protect them from extension inspection or access to your unlocked profile.</p></div></div>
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
                {activeSettingsSection === "voice" && <>
                <section className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Generation</h2><p>Control response length and creativity.</p></div></div>
                    <div className="trust5-grid"><div><label>Temperature · {settings.temperature}</label><input type="range" min="0" max="2" step="0.1" value={settings.temperature} onChange={(e) => update("temperature", Number(e.target.value))} /></div><div><label>Maximum output tokens</label><input type="number" min="256" max="32768" step="256" value={settings.maxTokens} onChange={(e) => update("maxTokens", Number(e.target.value))} /></div></div>
                    <div className="trust5-voice-options">
                        <label className="trust5-check"><input type="checkbox" checked={!!settings.voiceOutput} onChange={(e) => update("voiceOutput", e.target.checked)} /> Speak Trust5 responses aloud</label>
                        <label className="trust5-check"><input type="checkbox" checked={!!settings.handsFree} onChange={(e) => update("handsFree", e.target.checked)} /> Enable continuous listening after I press the microphone</label>
                        <label className="trust5-check"><input type="checkbox" checked={!!settings.liveVoiceEnabled} onChange={(e) => update("liveVoiceEnabled", e.target.checked)} /> Enable live voice</label>
                        <label>Live voice provider</label>
                        <select value={settings.liveVoiceProvider || "gpt-live"} onChange={(e) => update("liveVoiceProvider", e.target.value)}>
                            <option value="gpt-live">GPT-Live (OpenAI Realtime via local session server)</option>
                            <option value="gemini-live">Gemini Live (Google Gemini 2.0 multimodal)</option>
                        </select>
                        <label className="trust5-check"><input type="checkbox" checked={!!settings.memoryEnabled} onChange={(e) => update("memoryEnabled", e.target.checked)} /> Use saved Trust5 Memory notes when answering</label>
                        <label>Live voice session server URL</label><input type="url" value={settings.liveVoiceSessionUrl} onChange={(e) => update("liveVoiceSessionUrl", e.target.value)} placeholder="http://127.0.0.1:3215/api/session" />
                        {settings.liveVoiceProvider === "gemini-live" && <>
                            <label>Gemini API key</label><input type="password" autoComplete="off" value={settings.geminiApiKey} onChange={(e) => update("geminiApiKey", e.target.value)} placeholder="Gemini API key for live voice" />
                            <label>Gemini model</label><input type="text" value={settings.geminiModel || "gemini-2.0-flash-exp"} onChange={(e) => update("geminiModel", e.target.value)} placeholder="gemini-2.0-flash-exp" />
                        </>}
                        <p className="trust5-footnote">Live voice is optional. GPT-Live uses OpenAI API billing. Gemini Live sends audio to Google. Run the separate local session server; keep your permanent API key on that server, not in this extension.</p>
                        <label>Spoken response voice</label><select value={settings.voiceName} onChange={(e) => update("voiceName", e.target.value)}><option value="">Browser default (English UK preferred)</option>{voiceOptions.map((voice) => <option key={voice.voiceURI} value={voice.name}>{voice.name} · {voice.lang}{voice.default ? " · default" : ""}</option>)}</select>
                        <div className="trust5-grid"><div><label>Speech speed · {settings.voiceRate}×</label><input type="range" min="0.7" max="1.5" step="0.05" value={settings.voiceRate} onChange={(e) => update("voiceRate", Number(e.target.value))} /></div><div><label>Speech volume · {Math.round(settings.voiceVolume * 100)}%</label><input type="range" min="0" max="1" step="0.05" value={settings.voiceVolume} onChange={(e) => update("voiceVolume", Number(e.target.value))} /></div></div>
                    </div>
                    <label>System instructions</label><textarea rows="4" value={settings.systemPrompt} onChange={(e) => update("systemPrompt", e.target.value)} />
                </section>
                <section className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Document Processing (OCR)</h2><p>Enable OCR for scanned PDFs and images. Uses Tesseract.js locally in the browser.</p></div></div>
                    <label className="trust5-check"><input type="checkbox" checked={!!settings.ocrEnabled} onChange={(e) => update("ocrEnabled", e.target.checked)} /> Enable OCR for scanned PDFs</label>
                    <label>OCR Language(s)</label>
                    <input type="text" value={settings.ocrLanguage || "eng"} onChange={(e) => update("ocrLanguage", e.target.value)} placeholder="eng, eng+fra, eng+spa, etc." />
                    <p className="trust5-footnote">Uses Tesseract language codes (e.g., eng, eng+fra, chi_sim). Additional languages auto-download on first use (~10-20 MB each). Only applies to PDFs with little/no extractable text.</p>
                </section>
                </>}
                {activeSettingsSection === "scout" && <>
                <section className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Provider scout</h2><p>Classify your saved model profiles as local/free or paid, and whether a required credential is present. Scout output never displays key values.</p></div></div>
                    <div className="trust5-inline">
                        <button type="button" className="secondary" onClick={runScout}>Scout my profiles</button>
                        <button type="button" className="secondary" onClick={() => setActiveSettingsSection("keys")}>Manage API keys</button>
                    </div>
                    {scoutMessage && <p className="trust5-progress" role="status">{scoutMessage}</p>}
                    {scoutResults && scoutResults.length > 0 && <table className="trust5-scout-table">
                        <thead><tr><th>Profile</th><th>Provider</th><th>Tier</th><th>Credential</th><th>Ready</th></tr></thead>
                        <tbody>{scoutResults.map((entry) => <tr key={entry.provider + ":" + entry.label}>
                            <td>{entry.label}{entry.model ? <small> · {entry.model}</small> : null}</td>
                            <td>{getProviderLabel(entry.provider)}</td>
                            <td><span className={"trust5-badge trust5-badge-" + entry.tier}>{entry.tier === "local-free" ? "local · free" : entry.tier === "free-tier" ? "free tier" : "paid"}</span></td>
                            <td>{entry.keyNeeded ? (entry.keyPresent ? "saved" : "missing") : "not needed"}</td>
                            <td>{entry.ready ? "yes" : "no"}</td>
                        </tr>)}</tbody>
                    </table>}
                    {!scoutResults && <p className="trust5-footnote">No scout results yet. Run the scout on your saved profiles.</p>}
                </section>
                <section className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Free &amp; local options</h2><p>Local servers need no key. Free-tier cloud services require your own free credential; limits and terms change. Adding a profile does not add a key.</p></div></div>
                    <ul className="trust5-scout-options">
                        {freeOptions().map((option) => <li key={option.provider}>
                            <div><strong>{option.label}</strong><small>{option.local ? "Local · no key" : option.freeTier ? "Free tier · bring your own key" : "Check pricing"}</small><small>{option.note}</small></div>
                            <button type="button" className="secondary" onClick={() => addFreeProfile(option.provider)}>Add profile</button>
                        </li>)}
                    </ul>
                </section>
                </>}
                {activeSettingsSection === "advanced" && <>
                <section className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Swarm defaults</h2><p>Defaults used when you launch a multi-agent swarm from the chat panel. You can override them per run.</p></div></div>
                    <div className="trust5-grid">
                        <div><label>Concurrency (max parallel specialists)</label><input type="number" min="1" max="8" value={settings.swarmConcurrency || 3} onChange={(e) => update("swarmConcurrency", Number(e.target.value) || 1)} /></div>
                        <div><label>Revision rounds per specialist</label><input type="number" min="0" max="3" value={settings.swarmMaxRevisions || 1} onChange={(e) => update("swarmMaxRevisions", Number(e.target.value) || 0)} /></div>
                    </div>
                </section>
                <section className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Data &amp; backup</h2><p>Export every setting and API key in this profile to a versioned JSON file, then restore it (or migrate an older Trust5 backup) into this profile. Replace mode wipes current data after you download a fresh backup.</p></div></div>
                    {backupNotice && <p className="trust5-progress" role="status">{backupNotice}</p>}
                    <div className="trust5-inline">
                        <button type="button" className="secondary" onClick={exportTrust5Backup} disabled={backupBusy}>{backupBusy ? "Working…" : "Download backup (.json)"}</button>
                        <button type="button" className="secondary" onClick={() => backupFileRef.current && backupFileRef.current.click()} disabled={backupBusy}>Restore from backup…</button>
                        <input ref={backupFileRef} type="file" accept="application/json,.json" className="trust5-hidden-input" onChange={importTrust5Backup} />
                    </div>
                    <p className="trust5-footnote">Backups include API keys and are not encrypted beyond this browser profile. Store them offline or in encrypted storage.</p>
                </section>
                <section className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Local model discovery</h2><p>Probe loopback for OpenAI-compatible model servers (Ollama, LM Studio, vLLM, llama.cpp and other local LLM servers) and list the models they expose.</p></div></div>
                    <div className="trust5-inline">
                        <button type="button" className="secondary" onClick={detectLocalModels} disabled={networkBusy}>{networkBusy ? "Probing…" : "Detect local models"}</button>
                        <button type="button" className="secondary" onClick={loadUsageSummary} disabled={usageResetting}>Refresh usage</button>
                    </div>
                    {networkBusy && <p className="trust5-progress">Probing loopback and known ports…</p>}
                    {Array.isArray(networkResult) && (networkResult.length === 0 ? <p className="trust5-footnote">No model servers detected on loopback. Start Ollama (http://localhost:11434) or another local server and probe again.</p> :
                        <ul>{networkResult.map((item) => <li key={item.host + ":" + item.port}><strong>{item.name || item.host}</strong> · {item.kind || "model server"} · {item.baseUrl}{item.models && item.models.length ? " · " + item.models.slice(0, 4).join(", ") + (item.models.length > 4 ? "…" : "") : ""}</li>)}</ul>)}
                    {networkResult && !Array.isArray(networkResult) && <p className="trust5-footnote">Discovery failed: {networkResult.error}</p>}
                </section>
                <section className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>AI usage &amp; cost</h2><p>Token usage recorded per model call (including swarm agents and reviews). Local models cost $0.</p></div></div>
                    {usageSummary ? <>
                        <div className="trust5-grid">
                            <div><label>Calls</label><input type="number" value={usageSummary.calls || 0} readOnly /></div>
                            <div><label>Prompt tokens</label><input type="number" value={usageSummary.promptTokens || 0} readOnly /></div>
                            <div><label>Completion tokens</label><input type="number" value={usageSummary.completionTokens || 0} readOnly /></div>
                            <div><label>Estimated cost (USD)</label><input type="number" step="0.000001" value={usageSummary.cost == null ? "unknown" : (usageSummary.cost || 0)} readOnly /></div>
                        </div>
                        <div className="trust5-inline"><button type="button" className="danger" onClick={resetUsage} disabled={usageResetting}>{usageResetting ? "Resetting…" : "Reset usage history"}</button></div>
                    </> : <p className="trust5-footnote">No usage recorded yet. Usage is recorded when you send messages and run swarms. <button type="button" className="secondary" onClick={loadUsageSummary}>Load usage</button></p>}
                </section>
                <section className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Data &amp; migrations</h2><p>Centralized registry for the local Knowledge, Memory and Projects databases, with idempotent schema enforcement. Upgrades run when Trust5 opens a database at a higher version.</p></div></div>
                    <div className="trust5-inline">
                        <button type="button" className="secondary" onClick={checkDatabases} disabled={dbBusy}>{dbBusy ? "Checking…" : "Check database versions"}</button>
                    </div>
                    {dbStatus && <table className="trust5-scout-table">
                        <thead><tr><th>Database</th><th>Target</th><th>Actual</th><th>Status</th></tr></thead>
                        <tbody>{dbStatus.map((row) => <tr key={row.name}>
                            <td>{row.name}</td>
                            <td>v{row.version}</td>
                            <td>{row.actual == null ? "—" : "v" + row.actual}</td>
                            <td>{row.state === "current" ? "current" : row.state === "upgrade" ? "upgrade on next open" : "error: " + (row.error || "unknown")}</td>
                        </tr>)}</tbody>
                    </table>}
                    {!dbStatus && <p className="trust5-footnote">No version check yet. Missing stores/indexes are ensured during an upgrade; the registry is covered by unit tests.</p>}
                    <p className="trust5-footnote">A version check opens each local database (creating an empty database only if it does not exist yet); the app applies its schema and indexes when it next opens it at the target version.</p>
                </section>
                </>}
                {activeSettingsSection === "update" && <>
                <section className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Trust5 Update</h2><p>Check GitHub releases for a new version. Downloads are SHA256-verified when a published checksum is available. The local Trust5 engine (dev CLI or Windows Companion) installs the build, backs up the current version, health-checks it, and rolls back automatically on failure. Chrome extensions cannot replace their own running code, so this page downloads and verifies the package.</p></div></div>
                    <div className="trust5-grid">
                        <div><label>Release channel</label><select value={updateSettings.channel || "stable"} onChange={(e) => { updateClient.setChannel(e.target.value).then(() => loadUpdateSettings()); }}><option value="stable">Stable</option><option value="beta">Beta</option></select></div>
                        <div style={{ alignSelf: "end" }}><button type="button" className="secondary" onClick={checkForUpdates} disabled={updateChecking}>{updateChecking ? "Checking…" : "Check for updates"}</button></div>
                    </div>
                    {updateChecking && <p className="trust5-progress">Contacting GitHub release feed…</p>}
                    {updateResult && updateResult.error && <p role="alert" className="trust5-swarm-error">Update check failed: {updateResult.error}</p>}
                    {updateResult && !updateResult.error && updateResult.updateAvailable !== undefined && <>
                        <p className="trust5-progress" role="status">Current version: <strong>{updateResult.currentVersion || updateClient.CURRENT_VERSION}</strong>{updateResult.latestVersion ? ` · latest on ${updateResult.channel || "stable"} channel: <strong>v${updateResult.latestVersion}</strong>` : ""}</p>
                        {updateResult.updateAvailable ? <>
                            <p className="trust5-progress" role="status">An update is available.</p>
                            <div className="trust5-inline">
                                <button type="button" className="secondary" onClick={downloadUpdate} disabled={updateApplying || !updateResult.downloadUrl}>{updateApplying ? "Downloading & verifying…" : "Download & verify ZIP"}</button>
                                <button type="button" className="secondary" onClick={copyApplyCommand}>Copy apply command</button>
                            </div>
                            {updateResult.downloaded && <p className="trust5-progress" role="status">Downloaded {updateResult.verified ? "and SHA256-verified" : " (no published checksum was available to verify against)"}. SHA256: <code>{updateResult.sha256 || "—"}</code></p>}
                            {!updateResult.downloaded && updateResult.error && <p role="alert" className="trust5-swarm-error">Download failed: {updateResult.error}</p>}
                            <p className="trust5-footnote">The downloaded ZIP is installed by the local Trust5 engine, which backs up the current build, installs the new version, health-checks it, and rolls back automatically on failure. Run: <code>trust5 update apply ~/Downloads/trust5-ai-assistant-enhanced.zip</code> (Windows: <code>trust5 update apply "%USERPROFILE%\Downloads\trust5-ai-assistant-enhanced.zip"</code>). If no checksum was published, compare the SHA256 above with the checksum published with the release before installing.</p>
                        </> : <p className="trust5-footnote">You are up to date on the {updateSettings.channel || "stable"} channel.</p>}
                    </>}
                    {!updateResult && <p className="trust5-footnote">No update check yet. Click Check for updates to scan the release feed.</p>}
                    {updateSettings.state === "error" && updateSettings.error && <p role="alert" className="trust5-swarm-error">Update error: {updateSettings.error}</p>}
                    <div className="trust5-inline"><button type="button" className="secondary" onClick={rollbackGuidance}>How rollback works</button></div>
                    {updateSettings.lastChecked && <p className="trust5-footnote">Last checked: {new Date(updateSettings.lastChecked).toLocaleString()}.</p>}
                </section>
                </>}
                <div className="trust5-savebar"><span role="status">{status}</span><button type="button" onClick={save} disabled={busy}>{busy ? "Please wait…" : "Save settings"}</button></div>
                <p className="trust5-footnote">Provider availability, context length and file limits depend on the model and service. Local models keep inference on your machine; external providers receive the prompts you send them.</p>
            </main>
        </div>
    );
}
