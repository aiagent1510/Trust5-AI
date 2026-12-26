import React, { useEffect, useRef, useState } from "react";
import ScoutPanel from "./ScoutPanel";
import LocalKeyFinderPanel from "./LocalKeyFinderPanel";
import SystemScannerPanel from "./SystemScannerPanel";
import NetworkScannerPanel from "./NetworkScannerPanel";
import PlatformWorkspacePanel from "./PlatformWorkspacePanel";
import VoiceProviderPanel from "./VoiceProviderPanel";
import CompanionSecurityPanel from "./CompanionSecurityPanel";
import FreeModePanel from "./FreeModePanel";
import "./Options.css";
import storageManager from "../services/storage/storageManager";
import { StorageCategoryEnum as C } from "../services/storage/enums";
import { listOllamaModels, listProviderModels, pullOllamaModel, testModelProfileCapabilities, evaluateTrust5Models } from "../services/ai/providerRouter";
import modelProfileUtils from "../services/ai/modelProfiles.cjs";
import colabProvider from "../services/ai/colabProvider.cjs";
import { listMemories, importMemories } from "../services/memory/memoryStore";
import { exportProjectData, importProjectData } from "../services/projects/projectStore";
import { exportKnowledgeBase, importKnowledgeBase } from "../services/files/knowledgeBase";
import { requestOriginAccess } from "../services/work/sitePermissionClient";
import { describeOllamaEndpoint } from "../services/ai/ollamaEndpoint.cjs";

import agentProfileUtils from "../services/ai/agentProfiles.cjs";
import providerHealthUtils from "../services/ai/providerHealth.cjs";
const { AGENT_PROFILE_DEFS, defaultAgentProfiles, normalizeAgentProfiles } = agentProfileUtils;
const { checkProviderHealth } = providerHealthUtils;
const { createModelProfile, getModelProfileDefaults, normalizeModelProfile, apiKeyNameForProvider, getProviderLabel, PROVIDER_DEFINITIONS, SUPPORTED_PROVIDERS, isOpenAICompatibleProvider, providerRequiresApiKey } = modelProfileUtils;
import { testCompanionConnection, stopAllCompanionTasks, saveCompanionProfileBackup, loadCompanionProfileBackup, DEFAULT_URL as DEFAULT_COMPANION_URL } from "../services/work/companionClient";

const defaults = {
    provider: "ollama",
    modelProfiles: [],
    activeModelProfileId: "",
    modelProfileCapabilities: {},
    autoFailover: false,
    autoModelRouting: false,
    fallbackProviders: [],
    allowCloudFallback: false,
    model: "gemma4:e4b",
    colabSettings: {},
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
    agentMaxSteps: 50,
    agentProfiles: defaultAgentProfiles(),
    companionBaseUrl: DEFAULT_COMPANION_URL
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
    { key: "elevenlabs", label: "ElevenLabs speech API key" },
    { key: "companion", label: "Windows Companion pairing token" },
    { key: "live_voice", label: "Live voice server pairing token" },
];

export default function Options() {
    const [settings, setSettings] = useState(defaults);
    const [activeSettingsSection, setActiveSettingsSection] = useState("models");
    const [modelProfiles, setModelProfiles] = useState([]);
    const [newModelProvider, setNewModelProvider] = useState("ollama");
    const [profileTestStates, setProfileTestStates] = useState({});
    const [modelRanking, setModelRanking] = useState([]);
    const [rankingTask, setRankingTask] = useState("Research and compare the best options for this project");
    const [rankingBusy, setRankingBusy] = useState(false);
    const [testingProfileId, setTestingProfileId] = useState("");
    const [healthStates, setHealthStates] = useState({});
    const [checkingHealthId, setCheckingHealthId] = useState("");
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
    const [profileBackupStatus, setProfileBackupStatus] = useState("No backup operation performed yet.");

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
                loaded.agentProfiles = normalizeAgentProfiles(loaded.agentProfiles);
                setSettings(loaded);
                setModelRanking(Array.isArray(prefs.modelIntelligenceResults) ? prefs.modelIntelligenceResults : []);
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
                // Import legacy Colab settings when present. Existing profile
                // values, the selected profile and all other settings are kept.
                const colabUpgrade = colabProvider.importLegacyColab(initialProfiles, loaded.colabSettings || {});
                const finalProfiles = colabUpgrade.profiles;
                setModelProfiles(finalProfiles);
                if (!loaded.activeModelProfileId || !finalProfiles.some((profile) => profile.id === loaded.activeModelProfileId)) {
                    loaded.activeModelProfileId = finalProfiles[0]?.id || "";
                }
                const initiallySelected = finalProfiles.find((profile) => profile.id === loaded.activeModelProfileId);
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
                agentProfiles: normalizeAgentProfiles(settings.agentProfiles),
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
            const companionToken = saved.companion || "";
            if (companionToken) {
                try {
                    const [preferences, apiKeys, userData, memories, projects, knowledgeBase] = await Promise.all([
                        storageManager.getCategoryValues(C.Preferences),
                        storageManager.getCategoryValues(C.ApiKeys),
                        storageManager.getCategoryValues(C.UserData),
                        listMemories(),
                        exportProjectData(),
                        exportKnowledgeBase(),
                    ]);
                    const backupResult = await saveCompanionProfileBackup({
                        schemaVersion: 1,
                        exportedAt: new Date().toISOString(),
                        preferences,
                        apiKeys,
                        userData,
                        memories,
                        projects,
                        knowledgeBase,
                    });
                    setProfileBackupStatus(backupResult.result?.saved
                        ? "Automatic encrypted Windows backup updated."
                        : "Settings saved locally; Windows backup response was incomplete.");
                } catch (backupError) {
                    setProfileBackupStatus("Settings saved locally; automatic Windows backup was not updated: " + backupError.message);
                }
            }
            return true;
        } catch (error) {
            setStatus("Save failed: " + error.message);
            return false;
        } finally {
            setBusy(false);
        }
    };

    const backupProfile = async () => {
        await requestOriginAccess(settings.companionBaseUrl || DEFAULT_COMPANION_URL);
        if (!(await save())) return;
        setBusy(true);
        setProfileBackupStatus("Encrypting and saving your Trust5 settings on this PC…");
        try {
            const [preferences, apiKeys, userData, memories, projects, knowledgeBase] = await Promise.all([
                storageManager.getCategoryValues(C.Preferences),
                storageManager.getCategoryValues(C.ApiKeys),
                storageManager.getCategoryValues(C.UserData),
                listMemories(),
                exportProjectData(),
                exportKnowledgeBase(),
            ]);
            const backup = { schemaVersion: 1, exportedAt: new Date().toISOString(), preferences, apiKeys, userData, memories, projects, knowledgeBase };
            const result = await saveCompanionProfileBackup(backup);
            setProfileBackupStatus(result.result?.saved
                ? "Encrypted backup saved · " + (result.result.encryption || "Windows secure storage")
                : "Backup request completed.");
        } catch (error) {
            setProfileBackupStatus("Backup failed: " + error.message);
        } finally {
            setBusy(false);
        }
    };

    const restoreProfile = async () => {
        setBusy(true);
        setProfileBackupStatus("Checking for your encrypted Trust5 backup…");
        try {
            await requestOriginAccess(settings.companionBaseUrl || DEFAULT_COMPANION_URL);
            const response = await loadCompanionProfileBackup();
            const backup = response.backup;
            if (!backup) {
                setProfileBackupStatus("No saved profile backup was found on the paired Windows Companion.");
                return;
            }
            if (!window.confirm("Restore Trust5 preferences and API keys from the encrypted Windows backup? This replaces matching settings in this Chrome profile.")) {
                setProfileBackupStatus("Restore cancelled. Your current settings were not changed.");
                return;
            }
            const [allowedPreferences, allowedApiKeys, allowedUserData] = await Promise.all([
                storageManager.getCategoryValues(C.Preferences),
                storageManager.getCategoryValues(C.ApiKeys),
                storageManager.getCategoryValues(C.UserData),
            ]);
            for (const key of Object.keys(allowedPreferences)) {
                if (Object.prototype.hasOwnProperty.call(backup.preferences || {}, key)) {
                    await storageManager.setValue(C.Preferences, key, backup.preferences[key]);
                }
            }
            for (const key of Object.keys(allowedApiKeys)) {
                if (Object.prototype.hasOwnProperty.call(backup.apiKeys || {}, key)) {
                    await storageManager.setValue(C.ApiKeys, key, backup.apiKeys[key]);
                }
            }
            for (const key of Object.keys(allowedUserData)) {
                if (Object.prototype.hasOwnProperty.call(backup.userData || {}, key)) {
                    await storageManager.setValue(C.UserData, key, backup.userData[key]);
                }
            }
            const memoryResult = Array.isArray(backup.memories) ? await importMemories(backup.memories) : { added: 0, skipped: 0 };
            const projectResult = backup.projects ? await importProjectData(backup.projects) : { projects: 0, files: 0, memories: 0 };
            const knowledgeResult = backup.knowledgeBase ? await importKnowledgeBase(backup.knowledgeBase) : { documents: 0, chunks: 0 };
            setProfileBackupStatus("Restored settings, API keys, chat history, " + memoryResult.added + " memory note(s), " + projectResult.projects + " project(s), " + projectResult.files + " project file(s) and " + knowledgeResult.documents + " Knowledge Library document(s). Reloading…");
            window.location.reload();
        } catch (error) {
            setProfileBackupStatus("Restore failed: " + error.message);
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
            await requestOriginAccess(settings.companionBaseUrl || DEFAULT_COMPANION_URL);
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
            await requestOriginAccess(settings.companionBaseUrl || DEFAULT_COMPANION_URL);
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
    };

    const changeProfileProvider = (profileId, provider) => {
        updateModelProfile(profileId, getModelProfileDefaults(provider));
        setModels([]);
        setPullStatus("");
    };

    const importLocalKey = async (provider, value) => {
        const keyName = apiKeyNameForProvider(provider);
        if (!keyName) throw new Error("Trust5 has no API-key storage slot for " + provider + ".");
        await storageManager.setValue(C.ApiKeys, keyName, String(value || "").trim());
        setKeys((current) => ({ ...current, [keyName]: String(value || "").trim() }));
        setDraftKeys((current) => ({ ...current, [keyName]: "" }));
        setStatus("Imported the approved " + provider + " credential into encrypted local API-key storage.");
    };

    const addCatalogProvider = (entry) => {
        if (!entry || typeof entry !== "object" || !entry.id || !entry.name) {
            setStatus("Scout could not add that provider because its catalogue record is incomplete.");
            return;
        }
        const catalogId = String(entry.id).toLowerCase();
        const local = Array.isArray(entry.tags) && entry.tags.includes("local");
        const directProviders = new Set(["openai", "anthropic", "deepseek", "xai", "mistral", "groq", "openrouter", "together", "fireworks", "cerebras", "ovhcloud", "lm-studio"]);
        const provider = entry.protocol === "openai-compatible" ? "openai-compatible" : catalogId === "ollama" ? "ollama" : directProviders.has(catalogId) ? catalogId : "openai-compatible";
        const id = "profile-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7);
        const profile = createModelProfile(provider, id, String(entry.name) + " model");
        const baseUrl = provider === "ollama"
            ? String(entry.baseUrl || profile.baseUrl).replace(/\/v1\/?$/i, "")
            : provider === "anthropic" ? profile.baseUrl : String(entry.baseUrl || profile.baseUrl);
        const keyName = provider === "openai-compatible"
            ? (entry.protocol === "openai-compatible" ? "openai_compatible" : catalogId === "google" ? "gemini" : local ? "" : "openai_compatible")
            : profile.keyName;
        const nextProfile = {
            ...profile,
            baseUrl,
            keyName,
            providerLabel: String(entry.name).slice(0, 100),
            requiresKey: local || provider === "ollama" ? false : typeof entry.requiresKey === "boolean" ? entry.requiresKey : provider === "openai-compatible" ? true : profile.requiresKey,
            enabled: true,
            priority: colabProvider.DEFAULT_PRIORITY,
        };
        setModelProfiles((current) => [...current, nextProfile]);
        update("activeModelProfileId", id);
        update("provider", provider);
        setModels([]);
        setPullStatus("");
        setProfileTestStates((current) => ({ ...current, [id]: "Not tested yet." }));
        setStatus("Added " + entry.name + " to Model Manager. Choose its model ID, add your own API key if required, then test the profile before relying on it.");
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
            const endpoint = normalized.baseUrl || getModelProfileDefaults(normalized.provider).baseUrl;
            if (endpoint) await requestOriginAccess(endpoint);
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

    const checkModelHealth = async () => {
        if (!activeProfile) return;
        const id = activeProfile.id;
        setCheckingHealthId(id);
        setHealthStates((current) => ({ ...current, [id]: "Checking provider health…" }));
        try {
            const normalized = normalizeModelProfile(activeProfile);
            const keyName = normalized.keyName || apiKeyNameForProvider(normalized.provider);
            const endpoint = normalized.baseUrl || getModelProfileDefaults(normalized.provider).baseUrl;
            if (endpoint) await requestOriginAccess(endpoint);
            const result = await checkProviderHealth(normalized, { apiKey: keyName ? (draftKeys[keyName] || keys[keyName] || "") : "" });
            setHealthStates((current) => ({ ...current, [id]: (result.ok ? "Healthy · " : "Failed · ") + result.detail }));
        } catch (error) {
            setHealthStates((current) => ({ ...current, [id]: "Health check failed · " + error.message }));
        } finally {
            setCheckingHealthId("");
        }
    };

    const updateAgentProfile = (roleId, profileId) => {
        const current = normalizeAgentProfiles(settings.agentProfiles);
        update("agentProfiles", { ...current, [roleId]: { profileId } });
    };

    const rankConfiguredModels = async () => {
        if (!modelProfiles.length) return;
        setRankingBusy(true);
        setModelRanking([]);
        setStatus("Testing saved model profiles. This sends small test prompts to each configured provider…");
        const controller = new AbortController();
        capabilityTestAbort.current = controller;
        try {
            const endpoints = [...new Set(modelProfiles.map((profile) => profile.baseUrl || getModelProfileDefaults(profile.provider).baseUrl).filter(Boolean))];
            for (const endpoint of endpoints) await requestOriginAccess(endpoint);
            const result = await evaluateTrust5Models(modelProfiles, {
                instruction: rankingTask,
                preferLocal: true,
                signal: controller.signal,
                onProgress: ({ profile, stage, status: stageStatus }) => {
                    setStatus("Testing " + profile + " · " + stage + " · " + stageStatus);
                },
            });
            setModelRanking(result.ranked);
            await storageManager.setValue(C.Preferences, "modelIntelligenceResults", result.ranked);
            const best = result.ranked.find((candidate) => candidate.eligible);
            setStatus(best
                ? "Evaluation complete. Best eligible match: " + best.name + " · score " + best.score + "/100. No model was switched automatically."
                : "Evaluation complete. No profile passed all required capability checks. Review the results below.");
        } catch (error) {
            setStatus(error.name === "AbortError" ? "Model evaluation cancelled." : "Model evaluation failed: " + error.message);
        } finally {
            if (capabilityTestAbort.current === controller) capabilityTestAbort.current = null;
            setRankingBusy(false);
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
            await requestOriginAccess(selected.baseUrl || getModelProfileDefaults("ollama").baseUrl);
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
            const endpoint = selected.baseUrl || getModelProfileDefaults(selected.provider).baseUrl;
            if (endpoint) await requestOriginAccess(endpoint);
            const keyName = profileKeyName(selected);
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
    const ollamaEndpointInfo = activeProfile?.provider === "ollama" ? describeOllamaEndpoint(activeProfile.baseUrl || getModelProfileDefaults("ollama").baseUrl) : null;
    const activeTestStatus = activeProfile ? profileTestStates[activeProfile.id] : "";
    const keyFieldMap = new Map(keyFields.map((field) => [field.key, field]));
    for (const profile of modelProfiles) {
        const keyName = profileKeyName(profile);
        if (profile.requiresKey && keyName && !keyFieldMap.has(keyName)) {
            keyFieldMap.set(keyName, { key: keyName, label: (profile.providerLabel || profile.name) + " API key" });
        }
    }
    const visibleKeyFields = [...keyFieldMap.values()];

    return (
        <div className="trust5-settings">
            <aside className="trust5-sidebar">
                <div className="trust5-brand"><div><strong>Trust5</strong><small>AI assistant</small></div></div>
                <nav className="trust5-sidebar-nav" aria-label="Trust5 settings">
                    <button type="button" className={activeSettingsSection === "models" ? "trust5-nav-item active" : "trust5-nav-item"} onClick={() => setActiveSettingsSection("models")}>Models & providers</button>
                    <button type="button" className={activeSettingsSection === "free" ? "trust5-nav-item active" : "trust5-nav-item"} onClick={() => setActiveSettingsSection("free")}>Free mode</button>
                    <button type="button" className={activeSettingsSection === "scout" ? "trust5-nav-item active" : "trust5-nav-item"} onClick={() => setActiveSettingsSection("scout")}>Scout & free APIs</button>
                    <button type="button" className={activeSettingsSection === "keys" ? "trust5-nav-item active" : "trust5-nav-item"} onClick={() => setActiveSettingsSection("keys")}>API keys</button>
                    <button type="button" className={activeSettingsSection === "localKeys" ? "trust5-nav-item active" : "trust5-nav-item"} onClick={() => setActiveSettingsSection("localKeys")}>Local Key Finder</button>
                    <button type="button" className={activeSettingsSection === "companion" ? "trust5-nav-item active" : "trust5-nav-item"} onClick={() => setActiveSettingsSection("companion")}>Windows Companion</button>
                    <button type="button" className={activeSettingsSection === "system" ? "trust5-nav-item active" : "trust5-nav-item"} onClick={() => setActiveSettingsSection("system")}>System Scanner</button>
                    <button type="button" className={activeSettingsSection === "network" ? "trust5-nav-item active" : "trust5-nav-item"} onClick={() => setActiveSettingsSection("network")}>Network Scanner</button>
                    <button type="button" className={activeSettingsSection === "agentSafety" ? "trust5-nav-item active" : "trust5-nav-item"} onClick={() => setActiveSettingsSection("agentSafety")}>Browser Agent Safety</button>
                    <button type="button" className={activeSettingsSection === "voice" ? "trust5-nav-item active" : "trust5-nav-item"} onClick={() => setActiveSettingsSection("voice")}>Voice & Memory</button>
                    <button type="button" className={activeSettingsSection === "voiceProviders" ? "trust5-nav-item active" : "trust5-nav-item"} onClick={() => setActiveSettingsSection("voiceProviders")}>Voice Providers</button>
                    <button type="button" className={activeSettingsSection === "desktop" ? "trust5-nav-item active" : "trust5-nav-item"} onClick={() => setActiveSettingsSection("desktop")}>Desktop & Vault</button>
                    <button type="button" className={activeSettingsSection === "backup" ? "trust5-nav-item active" : "trust5-nav-item"} onClick={() => setActiveSettingsSection("backup")}>Backup & Restore</button>
                    <button type="button" className={activeSettingsSection === "platform" ? "trust5-nav-item active" : "trust5-nav-item"} onClick={() => setActiveSettingsSection("platform")}>Projects & Agents</button>
                </nav>
                <div className="trust5-nav-note">Your settings are stored in this Chrome profile.</div>
            </aside>
            <main className="trust5-main">
                <header className="trust5-header"><div><p className="trust5-eyebrow">TRUST5 SETTINGS</p><h1>{activeSettingsSection === "models" ? "Models & providers" : activeSettingsSection === "free" ? "Free mode" : activeSettingsSection === "scout" ? "Scout & free APIs" : activeSettingsSection === "keys" ? "API keys" : activeSettingsSection === "localKeys" ? "Local Key Finder" : activeSettingsSection === "companion" ? "Windows Companion" : activeSettingsSection === "system" ? "System Scanner" : activeSettingsSection === "network" ? "Network Scanner" : activeSettingsSection === "agentSafety" ? "Browser Agent Safety" : activeSettingsSection === "platform" ? "Projects & Agents" : activeSettingsSection === "voiceProviders" ? "Voice Providers" : activeSettingsSection === "desktop" ? "Desktop & Vault" : "Voice & Memory"}</h1><p>{activeSettingsSection === "models" ? "Add model providers, discover the models available to your account, test them and choose which one Trust5 uses." : activeSettingsSection === "free" ? "Start keyless with a local model server or add a free-tier provider with your own free key." : activeSettingsSection === "scout" ? "Research provider options, discover free-tier candidates and review endpoint reachability before adding a profile." : activeSettingsSection === "keys" ? "Manage provider credentials stored in this Chrome profile." : activeSettingsSection === "localKeys" ? "Find existing API keys in a folder you explicitly select and import only the credentials you approve." : activeSettingsSection === "companion" ? "Connect Trust5 to the Windows Companion and control its task queue." : activeSettingsSection === "system" ? "Inspect the hardware, local AI models and development tools on this computer." : activeSettingsSection === "network" ? "Discover and scan explicitly authorised PCs and laptops using SSH or Trust5 Companion." : activeSettingsSection === "agentSafety" ? "Control the maximum number of browser-agent steps allowed in a single task." : activeSettingsSection === "platform" ? "Manage projects, assistants, skills, reminders, MCP tools, API discovery and chat history." : activeSettingsSection === "voiceProviders" ? "Choose an active browser, OpenAI or ElevenLabs speech engine; other providers are research catalogue entries only." : activeSettingsSection === "desktop" ? "Plan allowlisted Windows actions, review them and protect provider keys with DPAPI." : "Configure spoken responses, live voice, saved memory and response generation."}</p></div><span className="trust5-local-pill">LOCAL PROFILE</span></header>
                {activeSettingsSection === "system" && <SystemScannerPanel />}
                {activeSettingsSection === "network" && <NetworkScannerPanel />}
                {activeSettingsSection === "agentSafety" && <section className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Browser agent safety</h2><p>Set a hard limit for each browser-agent run. The agent stops cleanly at the limit, reports what happened and leaves you able to give it a narrower follow-up instruction.</p></div></div>
                    <div className="trust5-grid">
                        <div><label htmlFor="trust5-agent-max-steps">Maximum steps per browser task</label><input id="trust5-agent-max-steps" type="number" min="1" max="500" step="1" value={settings.agentMaxSteps ?? 50} onChange={(event) => update("agentMaxSteps", Math.max(1, Math.min(500, Math.floor(Number(event.target.value) || 50))))} /></div>
                        <p className="trust5-footnote">Allowed range: 1–500 steps. Default: 50. Invalid or missing values safely fall back to 50. This limits runaway browser loops without disabling computer control.</p>
                    </div>
                </section>}
                {activeSettingsSection === "platform" && <PlatformWorkspacePanel />}
                {activeSettingsSection === "voiceProviders" && <VoiceProviderPanel />}
                {activeSettingsSection === "desktop" && <CompanionSecurityPanel />}
                {activeSettingsSection === "scout" && <ScoutPanel onAddProvider={addCatalogProvider} hasActiveModel={!!activeProfile} activeModelName={activeProfile?.name || ""} />}
                {activeSettingsSection === "localKeys" && <LocalKeyFinderPanel onImportKey={importLocalKey} />}
                {activeSettingsSection === "free" && <FreeModePanel onAddProvider={addCatalogProvider} />}
                {activeSettingsSection === "models" && <>
                <section className="trust5-card trust5-model-profiles">
                    <div className="trust5-section-heading"><div><h2>Model manager</h2><p>Add, duplicate, edit, test, switch and remove independent model profiles. Assistant Chat supports all listed providers. Browser page interaction uses the selected browser-agent provider; the separate Windows desktop tool is available to compatible models through the Companion session. Provider credentials are stored separately in the API keys section; secrets are never stored inside model profiles.</p></div></div>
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
                        {modelProfiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name} · {profile.providerLabel || getProviderLabel(profile.provider)} · {profile.model}</option>)}
                    </select>
                    <div className="trust5-profile-actions">
                        <button type="button" className="secondary" onClick={duplicateModelProfile} disabled={!activeProfile}>Duplicate selected</button>
                        <button type="button" className="danger" onClick={removeModelProfile} disabled={!activeProfile || modelProfiles.length <= 1}>Remove selected</button>
                    </div>
                    {activeProfile ? <div className="trust5-profile-editor" key={activeProfile.id}>
                        <div className="trust5-profile-summary"><strong>{activeProfile.name}</strong><span>{activeProfile.providerLabel || getProviderLabel(activeProfile.provider)} · {activeProfile.model}</span></div>
                        <label>Profile name</label>
                        <input value={activeProfile.name} onChange={(event) => updateModelProfile(activeProfile.id, { name: event.target.value })} placeholder="Give this model a useful name" />
                        <label>Provider</label>
                        <select value={activeProfile.provider} onChange={(event) => changeProfileProvider(activeProfile.id, event.target.value)}>
                            {SUPPORTED_PROVIDERS.map((provider) => <option key={provider} value={provider}>{getProviderLabel(provider)}</option>)}
                        </select>
                        <label className="trust5-check"><input type="checkbox" checked={activeProfile.enabled !== false} onChange={(event) => updateModelProfile(activeProfile.id, { enabled: event.target.checked })} /> Enabled · disabled profiles are skipped by failover</label>
                        <label>Failover priority · lower number is tried first</label>
                        <input type="number" min="1" max="999" step="1" value={activeProfile.priority ?? colabProvider.DEFAULT_PRIORITY} onChange={(event) => updateModelProfile(activeProfile.id, { priority: Math.max(1, Math.min(999, Math.round(Number(event.target.value) || colabProvider.DEFAULT_PRIORITY))) })} />
                        {activeProfile.provider === "colab-muse" && <p className="trust5-footnote">Google Colab · Muse is a temporary GPU endpoint. Paste the HTTPS address from Colab that ends in /v1 (the printed TRUST5_ENDPOINT). If the Colab runtime stops, start it again and paste the new address. The API key is stored only in the API keys section (TRUST5_API_KEY), never in this profile.</p>}
                        {activeProfile.requiresKey && !keys[profileKeyName(activeProfile)] && !draftKeys[profileKeyName(activeProfile)] && <div className="trust5-key-needed"><span>An API key is needed before Trust5 can discover and test this provider's models.</span><button type="button" className="secondary" onClick={() => setActiveSettingsSection("keys")}>Add API key</button></div>}
                        <label>Model identifier</label>
                        <input value={activeProfile.model} onChange={(event) => updateModelProfile(activeProfile.id, { model: event.target.value })} placeholder="Enter the exact model identifier" />
                        {(activeProfile.provider === "ollama" || activeProfile.provider === "openai" || isOpenAICompatibleProvider(activeProfile.provider)) && <>
                            <label>{activeProfile.provider === "ollama" ? "Ollama server URL" : activeProfile.provider === "colab-muse" ? "Colab endpoint URL (HTTPS, ends in /v1)" : "API base URL"}</label>
                            <input value={activeProfile.baseUrl || ""} onChange={(event) => updateModelProfile(activeProfile.id, { baseUrl: event.target.value })} placeholder={activeProfile.provider === "colab-muse" ? "https://your-colab-address.ngrok-free.app/v1" : getModelProfileDefaults(activeProfile.provider).baseUrl} />
                            {ollamaEndpointInfo && <p className="trust5-footnote"><strong>{ollamaEndpointInfo.label}</strong> · {ollamaEndpointInfo.hint}</p>}
                            {(activeProfile.provider === "openai" || isOpenAICompatibleProvider(activeProfile.provider)) && <label className="trust5-model-field">API protocol
                                <select value={activeProfile.apiMode || (activeProfile.provider === "openai" ? "responses" : "chat-completions")} onChange={(event) => updateModelProfile(activeProfile.id, { apiMode: event.target.value })}>
                                    <option value="responses">OpenAI Responses API</option>
                                    <option value="chat-completions">Chat Completions</option>
                                </select>
                                <small>Responses API is the default for OpenAI. Use Chat Completions for endpoints that do not support /responses.</small>
                            </label>}
                        </>}
                        {(activeProfile.provider === "anthropic" || activeProfile.provider === "gemini") && <p className="trust5-footnote">Trust5 uses the official {activeProfile.provider === "gemini" ? "Google Gemini" : "Anthropic"} API endpoint for this profile. The model identifier above is sent as configured.</p>}
                        <div className="trust5-inline">
                            <button type="button" className="secondary" onClick={discoverModels} disabled={busy}>
                                {busy ? "Discovering…" : "Discover available models"}
                            </button>
                            <span>{activeProfile.provider === "ollama"
                                ? "Reads models installed on your local Ollama server."
                                : activeProfile.provider === "openai-compatible"
                                    ? "Reads models exposed by this compatible endpoint; authentication depends on this profile."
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
                        <div className="trust5-inline">
                            <button type="button" className="secondary" onClick={checkModelHealth} disabled={checkingHealthId === activeProfile.id || busy}>{checkingHealthId === activeProfile.id ? "Checking health…" : "Check provider health"}</button>
                            <span role="status" aria-live="polite">{healthStates[activeProfile.id] || "Sends one tiny request to this provider. The result never shows your key."}</span>
                        </div>
                        <div className="trust5-profile-test">
                            <button type="button" onClick={testCurrentModel} disabled={testingProfileId === activeProfile.id || busy || !activeProfile.model?.trim()}>{testingProfileId === activeProfile.id ? "Testing capabilities…" : "Test model capabilities"}</button>
                            {testingProfileId === activeProfile.id && <button type="button" onClick={cancelCapabilityTest}>Cancel test</button>}
                            <span role="status" aria-live="polite">{activeTestStatus || "Runs live text, tool-calling and vision checks. Results show what this exact model can actually do."}</span>
                        </div>
                        <p className="trust5-footnote">Changing a profile marks its previous test result as stale. Save settings to persist edits. Switching the active profile is applied immediately when the profile is valid.</p>
                        <p className="trust5-footnote">Screen Vision requires a vision-capable model. Text-only models may reject images. When a screenshot is attached, Trust5 sends it only to the active provider and disables automatic provider failover for that request.</p>
                    </div> : <p className="trust5-empty-profiles">No model profiles are configured. Select “Add model” to create one. Assistant chat will remain unavailable until a valid profile is saved.</p>}
                </section>
                <section className="trust5-card trust5-agent-profiles">
                    <div className="trust5-section-heading"><div><h2>Per-agent model profiles</h2><p>Send different kinds of work to different saved model profiles. Each role can only pick a model profile you already configured; unset or invalid roles use the active model profile.</p></div></div>
                    {AGENT_PROFILE_DEFS.map((definition) => {
                        const selectedProfileId = normalizeAgentProfiles(settings.agentProfiles)[definition.id].profileId;
                        const valid = modelProfiles.some((profile) => profile.id === selectedProfileId);
                        return <div key={definition.id}>
                            <label htmlFor={"trust5-agent-profile-" + definition.id}>{definition.name} · {definition.note}</label>
                            <select id={"trust5-agent-profile-" + definition.id} value={valid ? selectedProfileId : ""} onChange={(event) => updateAgentProfile(definition.id, event.target.value)}>
                                <option value="">Use the active model profile</option>
                                {modelProfiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name} · {profile.providerLabel || getProviderLabel(profile.provider)} · {profile.model}</option>)}
                            </select>
                        </div>;
                    })}
                    <p className="trust5-footnote">A role that points at a removed or invalid profile falls back to the active model profile. Role choices are saved with your settings and included in the profile backup.</p>
                </section>
                <section className="trust5-card trust5-model-ranking">
                    <div className="trust5-section-heading"><div><h2>Intelligent model ranking</h2><p>Run opt-in live checks against your saved profiles. Trust5 measures text, tool-calling and vision support, then ranks eligible models for the task you describe. This uses provider requests and may incur API charges.</p></div></div>
                    <label htmlFor="trust5-ranking-task">What do you want the model to do?</label>
                    <textarea id="trust5-ranking-task" rows="2" value={rankingTask} onChange={(event) => setRankingTask(event.target.value)} placeholder="Describe the kind of task you need a model for…" />
                    <div className="trust5-inline">
                        <button type="button" onClick={rankConfiguredModels} disabled={rankingBusy || busy || !modelProfiles.length || !rankingTask.trim()}>{rankingBusy ? "Evaluating models…" : "Evaluate and rank all saved models"}</button>
                        {rankingBusy && <button type="button" className="secondary" onClick={cancelCapabilityTest}>Cancel evaluation</button>}
                    </div>
                    {modelRanking.length > 0 && <div className="trust5-ranking-list" aria-live="polite">
                        {modelRanking.map((candidate, index) => <div className="trust5-ranking-item" key={candidate.id || candidate.name}>
                            <div><strong>{index + 1}. {candidate.name}</strong><span>{candidate.provider} · {candidate.model}</span></div>
                            <div className="trust5-ranking-score">{candidate.eligible ? candidate.score + "/100" : "Not eligible"}</div>
                            <small>{candidate.reasons.join(" · ")}</small>
                            <small>Text: {candidate.capabilities.text ? "yes" : "no"} · Tools: {candidate.capabilities.tools ? "yes" : "no"} · Vision: {candidate.capabilities.vision ? "yes" : "no"}</small>
                            {candidate.eligible && <button type="button" className="secondary" onClick={() => selectModelProfile(candidate.id)}>Use this model</button>}
                        </div>)}
                    </div>}
                    <p className="trust5-footnote">Ranking is based on observed tests, not model marketing claims. It does not change your active model automatically. Save provider keys first; profiles without valid credentials will be marked unavailable.</p>
                    <label className="trust5-check"><input type="checkbox" checked={!!settings.autoModelRouting} onChange={(event) => update("autoModelRouting", event.target.checked)} /> Automatically choose the best previously tested model for each text request</label>
                    <p className="trust5-footnote">Automatic routing is off by default. It only uses saved test results and configured profiles; it will not send screen captures to another model. When Ollama is active, cloud routing stays blocked unless you explicitly enable cloud fallback.</p>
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
                    {visibleKeyFields.map((field) => <div className="trust5-key-row" key={field.key}><div className="trust5-key-label"><strong>{field.label}</strong><small>{keys[field.key] ? "A key is saved" : "No key saved"}</small></div><input type="password" autoComplete="off" value={draftKeys[field.key] || ""} onChange={(e) => setDraftKeys((current) => ({ ...current, [field.key]: e.target.value }))} placeholder={keys[field.key] ? "Enter a replacement key" : "Paste API key"} />{keys[field.key] && <button type="button" className="danger" onClick={() => removeKey(field.key)} disabled={busy}>Remove</button>}</div>)}
                </section>}
                {activeSettingsSection === "companion" && <section className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Windows Companion</h2><p>Pair this extension with the local Windows service. It runs queued text and swarm agents, reads configured workspaces, stages code changes for approval, runs fixed project checks and can control Windows during an active desktop session.</p></div></div>
                    <label>Local Companion address</label>
                    <input value={settings.companionBaseUrl || DEFAULT_COMPANION_URL} onChange={(e) => update("companionBaseUrl", e.target.value)} placeholder="http://127.0.0.1:43127" />
                    <p className="trust5-footnote">Only loopback addresses on this PC are accepted. Start the Companion service and set TRUST5_EXTENSION_ID to this extension's ID before pairing.</p>
                    <div className="trust5-inline"><button type="button" className="secondary" onClick={connectCompanion} disabled={busy}>Test connection</button><button type="button" className="danger" onClick={stopCompanionWork} disabled={busy}>Stop all Companion work</button></div>
                    <p className="trust5-progress" role="status">{companionStatus}</p>
                </section>}
                {activeSettingsSection === "backup" && <section className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Encrypted profile backup</h2><p>Save Trust5 preferences, model profiles, provider endpoints, system instructions, API keys, pairing credentials, chat history, pinned prompts, saved memory notes, projects, project instructions, project text attachments, shared project notes and the Knowledge Library (documents, chunks and local embeddings) to the Windows Companion's separate profile vault.</p></div></div>
                    <p className="trust5-footnote">The vault is encrypted at rest using Windows DPAPI for the current Windows user. It remains separate from Chrome storage and survives extension removal or reinstall on this Windows account. A different Windows account or PC cannot decrypt this local vault.</p>
                    <div className="trust5-inline">
                        <button type="button" onClick={backupProfile} disabled={busy}>Back up full Trust5 profile</button>
                        <button type="button" className="secondary" onClick={restoreProfile} disabled={busy}>Restore from Windows backup</button>
                    </div>
                    <p className="trust5-progress" role="status" aria-live="polite">{profileBackupStatus}</p>
                    <p className="trust5-footnote">Restore replaces matching preference and API-key fields only after you confirm. Existing Chrome data is not cleared. Knowledge Library documents, searchable chunks and available local embeddings are included, subject to the 50 MB encrypted backup limit.</p>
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
