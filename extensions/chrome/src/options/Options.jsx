import React, { useEffect, useState } from "react";
import "./Options.css";
import storageManager from "../services/storage/storageManager";
import { StorageCategoryEnum as C } from "../services/storage/enums";
import { listOllamaModels, listCompatibleModels, listProviderModels, pullOllamaModel, deleteOllamaModel, chatCompletion, getProviderSettings } from "../services/ai/providerRouter";
import modelProfileUtils from "../services/ai/modelProfiles.cjs";
import { speak as speakVoice, cancelSpeech } from "../services/voice/voiceManager";
import { listMemories, addMemory, updateMemory, deleteMemory } from "../services/memory/memoryStore";
import { listScheduledReminders, saveScheduledReminder, deleteScheduledReminder } from "../services/work/reminderScheduler";
import { listMcpTools, callMcpTool, clearMcpSession, validateMcpUrl } from "../services/work/mcpClient";
import { buildGrowthSummary } from "../services/work/growthInsights.cjs";
import openApiDiscovery from "../services/ai/openApiDiscovery.cjs";
import providerCapabilities from "../services/ai/providerCapabilities.cjs";
import githubApiDiscovery from "../services/ai/githubApiDiscovery.cjs";
import { summarizeChatHistory, getChatKeysOlderThan } from "../services/work/chatHistory.cjs";
import { testCompanionConnection, stopAllCompanionTasks, getCompanionSecret, setCompanionSecret, deleteCompanionSecret, runCompanionAgUiAgent, DEFAULT_URL as DEFAULT_COMPANION_URL } from "../services/work/companionClient";
import { requestWebsiteAccess, requestOriginAccess, hasOriginAccess } from "../services/work/sitePermissionClient";

const { safeHttpUrl, readResponseTextLimited, discoverOpenAiCompatibleApi } = openApiDiscovery;
const { getProviderCapabilities, getProvidersByFamily, getKeyRequiredProviders } = providerCapabilities;
const { parsePublicGitHubRepoUrl, findOpenApiSpecCandidates } = githubApiDiscovery;

const { apiKeyNameForProvider, modelProfileSecretName } = modelProfileUtils;

const defaults = {
    provider: "ollama",
    autoFailover: false,
    fallbackProviders: [],
    allowCloudFallback: false,
    model: "gemma4:e4b",
    ollamaBaseUrl: "http://localhost:11434",
    openaiBaseUrl: "https://api.openai.com/v1",
    openaiModel: "gpt-4o-mini",
    zaiBaseUrl: "https://api.z.ai/api/paas/v4",
    zaiModel: "glm-4.5",
    anthropicModel: "claude-3-7-sonnet-20250219",
    geminiModel: "gemini-2.5-flash",
    temperature: 0.7,
    maxTokens: 4096,
    systemPrompt: "You are Trust5, a capable, clear and helpful AI assistant. Be accurate, practical and transparent about uncertainty.",
    voiceOutput: false,
    voiceProvider: "browser",
    elevenLabsVoiceId: "",
    openAiVoice: "alloy",
    voiceName: "",
    voiceRate: 1,
    voiceVolume: 1,
    handsFree: false,
    liveVoiceEnabled: false,
    liveVoiceSessionUrl: "http://127.0.0.1:3215/api/session",
    memoryEnabled: false,
    growthInsightsEnabled: false,
    chatRetentionDays: 0,
    companionBaseUrl: "http://127.0.0.1:43127",
    updateChannel: "stable",
    sitePermissionMode: "any",
    allowedSites: []
};

const providerPresets = {
    ollama: { label: "Ollama · local", baseUrl: "http://127.0.0.1:11434", model: "gemma4:e4b" },
    "lm-studio": { label: "LM Studio · local", baseUrl: "http://127.0.0.1:1234/v1", model: "" },
    openai: { label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
    anthropic: { label: "Anthropic Claude", model: "claude-3-7-sonnet-20250219" },
    gemini: { label: "Google Gemini", model: "gemini-2.5-flash" },
    zai: { label: "Z.ai · GLM", baseUrl: "https://api.z.ai/api/paas/v4", model: "glm-4.5" },
    openrouter: { label: "OpenRouter · cloud/free models", baseUrl: "https://openrouter.ai/api/v1", model: "openrouter/free" },
    groq: { label: "Groq · cloud", baseUrl: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile" },
    deepseek: { label: "DeepSeek · cloud", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" },
    mistral: { label: "Mistral AI · cloud", baseUrl: "https://api.mistral.ai/v1", model: "mistral-small-latest" },
    xai: { label: "xAI · Grok", baseUrl: "https://api.x.ai/v1", model: "grok-3-mini" },
    together: { label: "Together AI · cloud", baseUrl: "https://api.together.xyz/v1", model: "meta-llama/Llama-3.3-70B-Instruct-Turbo" },
    fireworks: { label: "Fireworks AI · cloud", baseUrl: "https://api.fireworks.ai/inference/v1", model: "accounts/fireworks/models/llama-v3p3-70b-instruct" },
    cerebras: { label: "Cerebras · cloud", baseUrl: "https://api.cerebras.ai/v1", model: "llama-3.3-70b" },
    perplexity: { label: "Perplexity · cloud/search", baseUrl: "https://api.perplexity.ai", model: "sonar" },
    arena: { label: "Arena API", baseUrl: "https://api.arena.ai/v1", model: "arena-auto" },
    opencode: { label: "OpenCode Zen", baseUrl: "https://opencode.ai/zen/v1", model: "" },
    ovhcloud: { label: "OVHcloud AI Endpoints", baseUrl: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1", model: "qwen3-vl-30b-a3b" },
    "openai-compatible": { label: "Custom OpenAI-compatible", baseUrl: "https://api.openai.com/v1", model: "" },
};
const compatibleEndpointDefaults = Object.fromEntries(Object.entries(providerPresets).filter(([key, preset]) => preset.baseUrl && !["ollama", "zai"].includes(key)).map(([key, preset]) => [key, { baseUrl: preset.baseUrl, model: preset.model || "" }]));
defaults.compatibleEndpoints = compatibleEndpointDefaults;
const fallbackProviderNames = Object.keys(providerPresets);
const cloudKeyRequiredProviders = new Set(getKeyRequiredProviders());
const compatibleProviderNames = new Set(getProvidersByFamily("openai-compatible").filter((provider) => provider !== "lm-studio"));
const parseFallbackProviders = (value) => [...new Set(String(value || "").split(",").map((item) => item.trim().toLowerCase()).filter((item) => fallbackProviderNames.includes(item)))];
const localDateTimeValue = (date) => { const d = new Date(date); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };

const keyFields = [
    { key: "openai", label: "OpenAI API key" },
    { key: "zai", label: "Z.ai API key" },
    { key: "anthropic", label: "Anthropic API key" },
    { key: "gemini", label: "Google Gemini API key" },
    { key: "openrouter", label: "OpenRouter API key" },
    { key: "groq", label: "Groq API key" },
    { key: "deepseek", label: "DeepSeek API key" },
    { key: "mistral", label: "Mistral API key" },
    { key: "xai", label: "xAI API key" },
    { key: "together", label: "Together AI API key" },
    { key: "fireworks", label: "Fireworks AI API key" },
    { key: "cerebras", label: "Cerebras API key" },
    { key: "perplexity", label: "Perplexity API key" },
    { key: "arena", label: "Arena API key" },
    { key: "opencode", label: "OpenCode Zen API key" },
    { key: "ovhcloud", label: "OVHcloud AI Endpoints API key" },
    { key: "openai_compatible", label: "Custom OpenAI-compatible API key (optional)" },
    { key: "elevenlabs", label: "ElevenLabs API key" },
    { key: "companion_token", label: "Local companion pairing token" }
];

export default function Options() {
    const [activeSection, setActiveSection] = useState("providers");
    useEffect(() => {
        const sections = Array.from(document.querySelectorAll(".trust5-main section[id]"));
        const observer = new IntersectionObserver((entries) => {
            const visible = entries.filter((entry) => entry.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
            if (visible) setActiveSection(visible.target.id);
        }, { rootMargin: "-15% 0px -70% 0px", threshold: 0 });
        sections.forEach((section) => observer.observe(section));
        return () => observer.disconnect();
    }, []);
    const [settings, setSettings] = useState(defaults);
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
    const [savedPrompts, setSavedPrompts] = useState([]);
    const [promptName, setPromptName] = useState("");
    const [promptText, setPromptText] = useState("");
    const [historyCount, setHistoryCount] = useState(0);
    const [historyQuery, setHistoryQuery] = useState("");
    const [historyResults, setHistoryResults] = useState([]);
    const [siteDraft, setSiteDraft] = useState("");
    const [siteAccessStatus, setSiteAccessStatus] = useState("");
    const [siteAccessDraft, setSiteAccessDraft] = useState("");
    const [endpointAccessDraft, setEndpointAccessDraft] = useState("");
    const [providerTestStatus, setProviderTestStatus] = useState("");
    const [modelProfiles, setModelProfiles] = useState([]);
    const [activeProfileId, setActiveProfileId] = useState("");
    const [newProfileProvider, setNewProfileProvider] = useState("ollama");
    const [profileStatus, setProfileStatus] = useState({});
    const [profileModels, setProfileModels] = useState({});
    const [discoveredSpecs, setDiscoveredSpecs] = useState({});
    const [githubCandidates, setGithubCandidates] = useState({});
    const [localScanStatus, setLocalScanStatus] = useState("");
    const [voiceTestStatus, setVoiceTestStatus] = useState("");
    const [memoryItems, setMemoryItems] = useState([]);
    const [growthSummary, setGrowthSummary] = useState(null);
    const [growthSkills, setGrowthSkills] = useState([]);
    const [growthWorkflows, setGrowthWorkflows] = useState([]);
    const [memoryLabel, setMemoryLabel] = useState("");
    const [memoryContent, setMemoryContent] = useState("");
    const [editingMemoryId, setEditingMemoryId] = useState("");
    const [smartCheckResults, setSmartCheckResults] = useState([]);
    const [workflows, setWorkflows] = useState([]);
    const [userSkills, setUserSkills] = useState([]);
    const [skillName, setSkillName] = useState("");
    const [skillDescription, setSkillDescription] = useState("");
    const [skillInstructions, setSkillInstructions] = useState("");
    const [userAgents, setUserAgents] = useState([]);
    const [agentName, setAgentName] = useState("");
    const [agentDescription, setAgentDescription] = useState("");
    const [agentInstructions, setAgentInstructions] = useState("");
    const [workflowName, setWorkflowName] = useState("");
    const [workflowInstructions, setWorkflowInstructions] = useState("");
    const [editingWorkflowId, setEditingWorkflowId] = useState("");
    const [reminders, setReminders] = useState([]);
    const [reminderTitle, setReminderTitle] = useState("");
    const [reminderWorkflowId, setReminderWorkflowId] = useState("");
    const [reminderWhen, setReminderWhen] = useState(localDateTimeValue(Date.now() + 60 * 60 * 1000));
    const [reminderRepeat, setReminderRepeat] = useState("once");
    const [mcpServers, setMcpServers] = useState([]);
    const [mcpTokens, setMcpTokens] = useState({});
    const [mcpName, setMcpName] = useState("");
    const [mcpUrl, setMcpUrl] = useState("");
    const [mcpToken, setMcpToken] = useState("");
    const [mcpBusyId, setMcpBusyId] = useState("");
    const [mcpStatus, setMcpStatus] = useState("");
    const [mcpToolLists, setMcpToolLists] = useState({});
    const [mcpToolArgs, setMcpToolArgs] = useState({});
    const [mcpToolResults, setMcpToolResults] = useState({});
    const [companionStatus, setCompanionStatus] = useState("Not connected");
    const [companionUpdate, setCompanionUpdate] = useState(null);
    const [companionUpdateStatus, setCompanionUpdateStatus] = useState("Updates have not been checked yet.");
    const [pcScanReport, setPcScanReport] = useState(null);
    const [pairedHosts, setPairedHosts] = useState([]);
    const [hostAliasDraft, setHostAliasDraft] = useState("");
    const [networkScanResults, setNetworkScanResults] = useState([]);
    const [agentAdapters, setAgentAdapters] = useState([]);
    const [agUiPrompt, setAgUiPrompt] = useState("Reply with a short confirmation that the Trust5 AG-UI connection works.");
    const [agUiTokenDraft, setAgUiTokenDraft] = useState("");
    const [agUiStatus, setAgUiStatus] = useState("");
    const [agUiEvents, setAgUiEvents] = useState([]);
    const [diagnosticReport, setDiagnosticReport] = useState(null);
    const [repairPlan, setRepairPlan] = useState([]);
    const [diagnosticStatus, setDiagnosticStatus] = useState("");
    const [projects, setProjects] = useState([]);
    const [selectedProject, setSelectedProject] = useState(null);
    const [projectName, setProjectName] = useState("");
    const [projectGoal, setProjectGoal] = useState("");
    const [projectEventType, setProjectEventType] = useState("note");
    const [projectEventText, setProjectEventText] = useState("");
    const [projectStatus, setProjectStatus] = useState("");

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
                loaded.provider = loaded.provider === "lmstudio" ? "lm-studio" : loaded.provider;
                loaded.compatibleEndpoints = { ...compatibleEndpointDefaults, ...(prefs.compatibleEndpoints || {}) };
                if (loaded.compatibleEndpoints.lmstudio && !loaded.compatibleEndpoints["lm-studio"]) loaded.compatibleEndpoints["lm-studio"] = loaded.compatibleEndpoints.lmstudio;
                if (loaded.compatibleEndpoints[loaded.provider]) {
                    loaded.openaiBaseUrl = loaded.compatibleEndpoints[loaded.provider].baseUrl || loaded.openaiBaseUrl;
                    loaded.openaiModel = loaded.compatibleEndpoints[loaded.provider].model ?? loaded.openaiModel;
                }
                setSettings(loaded);
                setFallbackProviderText((loaded.fallbackProviders || []).join(", "));
                const saved = {};
                const pairingToken = await storageManager.getValue(C.ApiKeys, "companion_token");
                for (const field of keyFields) {
                    const localValue = await storageManager.getValue(C.ApiKeys, field.key);
                    if (field.key === "companion_token") {
                        saved[field.key] = localValue;
                        continue;
                    }
                    let vaultValue = null;
                    if (pairingToken) {
                        try { vaultValue = await getCompanionSecret(field.key); } catch (_) { /* keep legacy value available while Companion is offline */ }
                    }
                    if (vaultValue !== null && vaultValue !== undefined) {
                        saved[field.key] = true;
                        if (localValue) await storageManager.removeValue(C.ApiKeys, field.key);
                    } else {
                        saved[field.key] = localValue;
                    }
                }
                const storedProfiles = await storageManager.getValue(C.Preferences, "modelProfiles");
                const rawProfiles = Array.isArray(storedProfiles) ? storedProfiles.map((profile) => profile?.provider === "lmstudio" ? { ...profile, provider: "lm-studio" } : profile).filter((profile) => profile && typeof profile.id === "string" && providerPresets[profile.provider]) : [];
                let profileSecretsMigrated = false;
                const profiles = [];
                for (const profile of rawProfiles) {
                    const { apiKey: legacyProfileKey, ...safeProfile } = profile;
                    if (typeof legacyProfileKey === "string" && legacyProfileKey.trim()) {
                        try {
                            const keyName = apiKeyNameForProvider(profile.provider);
                            if (keyName) {
                                if (pairingToken) {
                                    try {
                                        await setCompanionSecret(modelProfileSecretName(profile.provider, profile.id), legacyProfileKey.trim());
                                        saved[modelProfileSecretName(profile.provider, profile.id)] = true;
                                    } catch (_) {
                                        await storageManager.setValue(C.ApiKeys, keyName, legacyProfileKey.trim());
                                        saved[keyName] = legacyProfileKey.trim();
                                    }
                                } else {
                                    await storageManager.setValue(C.ApiKeys, keyName, legacyProfileKey.trim());
                                    saved[keyName] = legacyProfileKey.trim();
                                }
                                profileSecretsMigrated = true;
                            }
                        } catch (_) { /* unsupported legacy provider IDs do not block settings recovery */ }
                    }
                    profiles.push(safeProfile);
                }
                if (profileSecretsMigrated || rawProfiles.some((profile) => Object.prototype.hasOwnProperty.call(profile, "apiKey"))) {
                    await storageManager.setValue(C.Preferences, "modelProfiles", profiles);
                }
                setKeys(saved);
                const activeId = prefs.activeModelProfileId || "";
                if (profiles.length) {
                    setModelProfiles(profiles);
                    setActiveProfileId(profiles.some((profile) => profile.id === activeId) ? activeId : profiles[0].id);
                } else {
                    const provider = loaded.provider;
                    const endpoint = ["ollama"].includes(provider) ? loaded.ollamaBaseUrl : provider === "zai" ? loaded.zaiBaseUrl : loaded.compatibleEndpoints?.[provider]?.baseUrl || loaded.openaiBaseUrl;
                    const model = provider === "ollama" ? loaded.model : provider === "zai" ? loaded.zaiModel : provider === "anthropic" ? loaded.anthropicModel : provider === "gemini" ? loaded.geminiModel : loaded.compatibleEndpoints?.[provider]?.model || loaded.openaiModel;
                    const keyName = ["openai-compatible", "lm-studio"].includes(provider) ? "openai_compatible" : provider;
                    const migrated = [{ id: crypto.randomUUID(), provider, name: providerPresets[provider]?.label || provider, baseUrl: endpoint || providerPresets[provider]?.baseUrl || "", model: model || "", apiKey: saved[keyName] || "" }];
                    setModelProfiles(migrated);
                    setActiveProfileId(migrated[0].id);
                }
                const prompts = await storageManager.getValue(C.UserData, "pinnedPrompts");
                setSavedPrompts(Array.isArray(prompts) ? prompts : []);
                const savedWorkflows = await storageManager.getValue(C.UserData, "pinnedWorkflows");
                setWorkflows(Array.isArray(savedWorkflows) ? savedWorkflows : []);
                const savedSkills = await storageManager.getValue(C.UserData, "userSkills");
                setUserSkills(Array.isArray(savedSkills) ? savedSkills : []);
                const savedAgents = await storageManager.getValue(C.UserData, "userAgents");
                setUserAgents(Array.isArray(savedAgents) ? savedAgents : []);
                setMemoryItems(await listMemories());
                setReminders(await listScheduledReminders());
                const savedMcpServers = await storageManager.getValue(C.UserData, "mcpServers");
                setMcpServers(Array.isArray(savedMcpServers) ? savedMcpServers : []);
                let savedMcpTokens = await storageManager.getValue(C.ApiKeys, "mcpServerTokens");
                if (pairingToken) {
                    try {
                        const protectedTokens = await getCompanionSecret("mcpServerTokens");
                        if (protectedTokens && typeof protectedTokens === "object") {
                            savedMcpTokens = protectedTokens;
                            await storageManager.removeValue(C.ApiKeys, "mcpServerTokens");
                        }
                    } catch (_) { /* preserve legacy MCP credentials while Companion is offline */ }
                }
                setMcpTokens(savedMcpTokens || {});
                const allLocal = await chrome.storage.local.get(null);
                setHistoryCount(Object.keys(allLocal).filter((key) => key.startsWith("trust5.chat.")).length);
                setStatus("Settings loaded on this device.");
            } catch (error) {
                setStatus("Could not load settings: " + error.message);
            }
        })();
    }, []);

    const update = (key, value) => setSettings((current) => ({ ...current, [key]: value }));

    const connectCompanion = async () => {
        setBusy(true);
        setCompanionStatus("Checking local Windows Companion…");
        try {
            const token = (draftKeys.companion_token || keys.companion_token || "").trim();
            const companionUrl = settings.companionBaseUrl || DEFAULT_COMPANION_URL;
            await requestOriginAccess(companionUrl);
            const result = await testCompanionConnection(companionUrl, token);
            setCompanionStatus("Connected · " + result.taskCount + " task(s) · " + (result.health.version || "Companion"));
        } catch (error) {
            setCompanionStatus("Not connected · " + error.message);
        } finally { setBusy(false); }
    };

    const stopCompanionWork = async () => {
        setBusy(true);
        try {
            const token = (draftKeys.companion_token || keys.companion_token || "").trim();
            const companionUrl = settings.companionBaseUrl || DEFAULT_COMPANION_URL;
            await requestOriginAccess(companionUrl);
            const result = await stopAllCompanionTasks(companionUrl, token);
            setCompanionStatus("Stop-all sent · " + result.paused + " task(s) paused.");
        } catch (error) {
            setCompanionStatus("Stop-all failed · " + error.message);
        } finally { setBusy(false); }
    };

    const companionRequest = async (endpoint, method = "GET", payload = null) => {
        const token = (draftKeys.companion_token || keys.companion_token || "").trim();
        if (!token) throw new Error("Add your Companion pairing token under Privacy & keys first.");
        const companionUrl = settings.companionBaseUrl || DEFAULT_COMPANION_URL;
        if (!(await hasOriginAccess(companionUrl))) throw new Error("Chrome access to the local Companion is not granted. Click Test connection first.");
        const base = String(companionUrl).replace(/\/$/, "");
        const response = await fetch(base + endpoint, { method, headers: { Authorization: "Bearer " + token, ...(payload ? { "Content-Type": "application/json" } : {}) }, ...(payload ? { body: JSON.stringify(payload) } : {}) });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.error || ("Companion returned HTTP " + response.status));
        return body;
    };
    const refreshProjects = async () => {
        setBusy(true);
        try {
            const result = await companionRequest("/v1/projects");
            setProjects(Array.isArray(result.projects) ? result.projects : []);
            setProjectStatus("Loaded " + (result.projects || []).length + " saved project(s) from the Windows Companion.");
        } catch (error) { setProjectStatus("Could not load projects: " + error.message); }
        finally { setBusy(false); }
    };

    const createProject = async () => {
        if (!projectName.trim()) return;
        setBusy(true);
        try {
            const result = await companionRequest("/v1/projects", "POST", { name: projectName.trim(), goal: projectGoal });
            setSelectedProject(result.project || null);
            setProjectName("");
            setProjectGoal("");
            await refreshProjects();
            setProjectStatus("Project created and saved to the Companion.");
        } catch (error) { setProjectStatus("Could not create project: " + error.message); }
        finally { setBusy(false); }
    };

    const openProject = async (id) => {
        setBusy(true);
        try {
            const result = await companionRequest("/v1/projects/" + encodeURIComponent(id));
            setSelectedProject(result.project || null);
        } catch (error) { setProjectStatus("Could not open project: " + error.message); }
        finally { setBusy(false); }
    };

    const saveProjectEvent = async () => {
        if (!selectedProject?.id || !projectEventText.trim()) return;
        setBusy(true);
        try {
            await companionRequest("/v1/projects/" + encodeURIComponent(selectedProject.id) + "/events", "POST", { type: projectEventType, content: projectEventText });
            const result = await companionRequest("/v1/projects/" + encodeURIComponent(selectedProject.id));
            setSelectedProject(result.project || null);
            setProjectEventText("");
            await refreshProjects();
            setProjectStatus("Project history saved.");
        } catch (error) { setProjectStatus("Could not save project history: " + error.message); }
        finally { setBusy(false); }
    };

    const saveAgUiToken = async () => {
        if (!agUiTokenDraft.trim()) return;
        setBusy(true);
        try {
            await setCompanionSecret("agent_openbot", agUiTokenDraft.trim());
            setAgUiTokenDraft("");
            setAgUiStatus("AG-UI bearer token saved in the Windows DPAPI vault.");
        } catch (error) { setAgUiStatus("Could not save AG-UI token: " + error.message); }
        finally { setBusy(false); }
    };

    const removeAgUiToken = async () => {
        setBusy(true);
        try {
            await deleteCompanionSecret("agent_openbot");
            setAgUiStatus("Saved AG-UI bearer token removed from the protected vault.");
        } catch (error) { setAgUiStatus("Could not remove AG-UI token: " + error.message); }
        finally { setBusy(false); }
    };

    const runAgUiTest = async () => {
        if (!settings.agUiEndpoint?.trim() || !agUiPrompt.trim()) return;
        setBusy(true);
        setAgUiEvents([]);
        setAgUiStatus("Connecting to external AG-UI agent and streaming events…");
        try {
            const savedToken = await getCompanionSecret("agent_openbot");
            const secretName = typeof savedToken === "string" && savedToken ? "agent_openbot" : null;
            const threadId = window.crypto.randomUUID();
            const runId = window.crypto.randomUUID();
            const messageId = window.crypto.randomUUID();
            const events = await runCompanionAgUiAgent(settings.agUiEndpoint.trim(), {
                threadId, runId, protocolVersion: "1.0",
                messages: [{ id: messageId, role: "user", content: agUiPrompt.trim() }],
            }, {
                secretName,
                onEvent: (event) => setAgUiEvents((current) => [...current.slice(-99), event]),
            });
            const failed = events.some((event) => event.type === "RUN_ERROR");
            setAgUiStatus(failed ? "Agent returned a RUN_ERROR event. Review the stream below." : "AG-UI run finished · " + events.length + " event(s) received.");
        } catch (error) { setAgUiStatus("AG-UI run failed: " + error.message); }
        finally { setBusy(false); }
    };

    const discoverAgentEngines = async () => {
        setBusy(true);
        try {
            const result = await companionRequest("/v1/agents/catalog");
            setAgentAdapters(Array.isArray(result.agents) ? result.agents : []);
            setDiagnosticStatus("Discovered " + (result.agents || []).length + " adapter definitions. External agents still need to be installed and connected.");
        } catch (error) { setDiagnosticStatus("Agent discovery failed: " + error.message); }
        finally { setBusy(false); }
    };

    const runSelfDiagnostics = async () => {
        setBusy(true);
        setDiagnosticStatus("Running Companion, vault and paired-network diagnostics…");
        try {
            const result = await companionRequest("/v1/diagnostics/run", "POST", {});
            setDiagnosticReport(result.report || null);
            setRepairPlan([]);
            setDiagnosticStatus(result.report?.status === "healthy" ? "Diagnostics completed: all registered checks are healthy." : "Diagnostics completed: one or more checks need attention.");
        } catch (error) { setDiagnosticStatus("Diagnostics failed: " + error.message); }
        finally { setBusy(false); }
    };

    const prepareRepairPlan = async () => {
        if (!diagnosticReport?.id) return;
        setBusy(true);
        try {
            const result = await companionRequest("/v1/repairs/plan", "POST", { reportId: diagnosticReport.id });
            setRepairPlan(Array.isArray(result.repairs) ? result.repairs : []);
            setDiagnosticStatus((result.repairs || []).length ? "Repair proposals ready. Review risk and approve each action." : "No automated repair is currently registered for these failures. Trust5 will not invent or execute a shell repair.");
        } catch (error) { setDiagnosticStatus("Could not create repair plan: " + error.message); }
        finally { setBusy(false); }
    };

    const applyPlannedRepair = async (repair) => {
        if (!window.confirm("Run repair: " + repair.title + "? Risk: " + repair.risk + ". Trust5 will attempt rollback if the repair fails.")) return;
        setBusy(true);
        try {
            const result = await companionRequest("/v1/repairs/" + encodeURIComponent(repair.id) + "/apply", "POST", { approved: true });
            setDiagnosticStatus("Repair result: " + (result.operation?.status || "unknown") + ". Run diagnostics again to verify the outcome.");
            setRepairPlan([]);
        } catch (error) { setDiagnosticStatus("Repair was not applied: " + error.message); }
        finally { setBusy(false); }
    };

    const checkCompanionUpdates = async () => {
        setCompanionUpdateStatus("Checking the Trust5 release feed…");
        try {
            const result = await companionRequest("/v1/updates/check?channel=" + encodeURIComponent(settings.updateChannel || "stable"));
            setCompanionUpdate(result);
            setCompanionUpdateStatus(result.updateAvailable ? ("Trust5 " + result.update.version + " is available.") : ("Trust5 is up to date (" + result.currentVersion + ")."));
        } catch (error) { setCompanionUpdateStatus("Update check failed · " + error.message); }
    };
    const refreshCompanionUpdateStatus = async () => {
        try {
            const result = await companionRequest("/v1/updates/status");
            const state = result.status || {};
            setCompanionUpdateStatus((state.state || "unknown") + " · " + (state.message || "No update status available."));
            return state;
        } catch (error) { setCompanionUpdateStatus("Update status unavailable · " + error.message); return null; }
    };
    const installCompanionUpdate = async () => {
        setBusy(true); setCompanionUpdateStatus("Starting the verified Trust5 update…");
        try {
            const result = await companionRequest("/v1/updates/install?channel=" + encodeURIComponent(settings.updateChannel || "stable"), "POST");
            setCompanionUpdateStatus("Update " + result.version + " accepted. Trust5 is installing and restarting…");
            for (let attempt = 0; attempt < 30; attempt++) {
                await new Promise(resolve => setTimeout(resolve, 2000));
                try {
                    const state = await companionRequest("/v1/updates/status");
                    const updateState = state.status || {};
                    setCompanionUpdateStatus((updateState.state || "running") + " · " + (updateState.message || "Trust5 updater is working."));
                    if (["complete", "failed"].includes(updateState.state)) break;
                } catch (_) { setCompanionUpdateStatus("Trust5 Companion is restarting. Waiting for its health endpoint…"); }
            }
        } catch (error) { setCompanionUpdateStatus("Update could not start · " + error.message); }
        finally { setBusy(false); }
    };
    const scanLocalPc = async () => {
        setBusy(true); setCompanionStatus("Scanning this PC / laptop…");
        try {
            const result = await companionRequest("/v1/system/scan");
            setPcScanReport(result.report);
            setCompanionStatus("PC scan completed · " + result.report.cpu.logicalCores + " logical CPU cores · " + Math.round(result.report.memory.totalBytes / 1073741824) + " GB RAM · " + (result.report.storage?.volumes?.length || 0) + " volumes · " + (result.report.storage?.physicalDisks?.length || 0) + " physical disks · " + (result.report.storage?.storageDevices?.length || 0) + " storage health records · " + (result.report.storage?.gpus?.length || 0) + " GPUs.");
        } catch (error) { setCompanionStatus("PC scan failed · " + error.message); }
        finally { setBusy(false); }
    };

    const loadPairedHosts = async () => {
        try { const result = await companionRequest("/v1/network/hosts"); setPairedHosts(Array.isArray(result.hosts) ? result.hosts : []); }
        catch (error) { setCompanionStatus("Could not load paired SSH hosts · " + error.message); }
    };
    const pairNetworkHost = async () => {
        const alias = hostAliasDraft.trim();
        if (!alias) return;
        setBusy(true); setCompanionStatus("Verifying SSH access and pairing " + alias + "…");
        try {
            await companionRequest("/v1/network/hosts", "POST", { alias });
            setHostAliasDraft("");
            await loadPairedHosts();
            setCompanionStatus("SSH host " + alias + " paired successfully. It can now be included in Network Scan.");
        } catch (error) { setCompanionStatus("Could not pair SSH host · " + error.message); }
        finally { setBusy(false); }
    };
    const scanNetworkHosts = async () => {
        setBusy(true); setCompanionStatus("Scanning explicitly paired SSH computers…");
        try {
            const result = await companionRequest("/v1/network/scan", "POST");
            setNetworkScanResults(result.hosts || []);
            const online = (result.hosts || []).filter(host => host.status === "online").length;
            setCompanionStatus("Network scan completed · " + online + " of " + (result.hosts || []).length + " paired computers online.");
        } catch (error) { setCompanionStatus("Network scan failed · " + error.message); }
        finally { setBusy(false); }
    };
    const unpairNetworkHost = async (alias) => {
        setBusy(true);
        try { await companionRequest("/v1/network/hosts/" + encodeURIComponent(alias), "DELETE"); await loadPairedHosts(); setCompanionStatus(alias + " removed from paired computers."); }
        catch (error) { setCompanionStatus("Could not unpair host · " + error.message); }
        finally { setBusy(false); }
    };
    useEffect(() => {
        const token = (keys.companion_token || "").trim();
        if (!token) return undefined;
        let cancelled = false;
        const check = async () => {
            try {
                const base = String(settings.companionBaseUrl || DEFAULT_COMPANION_URL).replace(/\/$/, "");
                const response = await fetch(base + "/v1/updates/check?channel=" + encodeURIComponent(settings.updateChannel || "stable"), { headers: { Authorization: "Bearer " + token } });
                if (!response.ok) return;
                const result = await response.json();
                if (!cancelled) { setCompanionUpdate(result); setCompanionUpdateStatus(result.updateAvailable ? ("Trust5 " + result.update.version + " is available.") : ("Trust5 is up to date (" + result.currentVersion + ").")); }
            } catch (_) { /* Companion may be offline; manual check remains available. */ }
        };
        check();
        const timer = setInterval(check, 6 * 60 * 60 * 1000);
        return () => { cancelled = true; clearInterval(timer); };
    }, [keys.companion_token, settings.companionBaseUrl, settings.updateChannel]);
    useEffect(() => {
        if (!(keys.companion_token || "").trim()) return undefined;
        const token = keys.companion_token.trim();
        let cancelled = false;
        const base = String(settings.companionBaseUrl || DEFAULT_COMPANION_URL).replace(/\/$/, "");
        fetch(base + "/v1/network/hosts", { headers: { Authorization: "Bearer " + token } }).then(r => r.ok ? r.json() : Promise.reject(new Error("Companion unavailable"))).then(data => { if (!cancelled) setPairedHosts(Array.isArray(data.hosts) ? data.hosts : []); }).catch(() => {});
        return () => { cancelled = true; };
    }, [keys.companion_token, settings.companionBaseUrl]);

    const updateModelProfile = (id, patch) => setModelProfiles((current) => current.map((profile) => profile.id === id ? { ...profile, ...patch } : profile));
    const selectModelProfile = async (profile) => {
        setActiveProfileId(profile.id);
        setSettings((current) => ({ ...current, provider: profile.provider, ...(profile.provider === "ollama" ? { model: profile.model, ollamaBaseUrl: profile.baseUrl } : profile.provider === "zai" ? { zaiModel: profile.model, zaiBaseUrl: profile.baseUrl } : profile.provider === "anthropic" ? { anthropicModel: profile.model } : profile.provider === "gemini" ? { geminiModel: profile.model } : { openaiModel: profile.model, openaiBaseUrl: profile.baseUrl, compatibleEndpoints: { ...current.compatibleEndpoints, [profile.provider]: { baseUrl: profile.baseUrl, model: profile.model, protocol: profile.protocol || "chat-completions" } } }) }));
        try {
            const updatedProfiles = [...modelProfiles.filter((item) => item.id !== profile.id), profile];
            await storageManager.setValue(C.Preferences, "modelProfiles", updatedProfiles);
            await storageManager.setValue(C.Preferences, "activeModelProfileId", profile.id);
            await storageManager.setValue(C.Preferences, "provider", profile.provider);
        } catch (error) { setProfileStatus((current) => ({ ...current, [profile.id]: "Could not select profile: " + error.message })); }
    };
    const addModelProfile = () => {
        const provider = newProfileProvider;
        const preset = providerPresets[provider];
        if (!preset) return;
        const id = crypto.randomUUID();
        const endpoint = provider === "ollama" ? settings.ollamaBaseUrl : provider === "zai" ? settings.zaiBaseUrl : settings.compatibleEndpoints?.[provider]?.baseUrl || preset.baseUrl || "";
        const model = provider === "ollama" ? settings.model : provider === "zai" ? settings.zaiModel : provider === "anthropic" ? settings.anthropicModel : provider === "gemini" ? settings.geminiModel : settings.compatibleEndpoints?.[provider]?.model || preset.model || "";
        const keyName = ["openai-compatible", "lm-studio"].includes(provider) ? "openai_compatible" : provider;
        const profile = { id, provider, name: preset.label, baseUrl: endpoint, model, apiKey: keys[keyName] || "", protocol: "chat-completions" };
        setModelProfiles((current) => [...current, profile]);
        setNewProfileProvider(provider);
        selectModelProfile(profile);
        setProfileStatus((current) => ({ ...current, [id]: "Added. Save settings to keep this model connection." }));
    };
    const removeModelProfile = async (id) => {
        const remaining = modelProfiles.filter((profile) => profile.id !== id);
        const nextActive = activeProfileId === id ? remaining[0] : modelProfiles.find((profile) => profile.id === activeProfileId);
        setModelProfiles(remaining);
        setActiveProfileId(nextActive?.id || "");
        try {
            await storageManager.setValue(C.Preferences, "modelProfiles", remaining.map(({ apiKey, ...safeProfile }) => safeProfile));
            await storageManager.setValue(C.Preferences, "activeModelProfileId", nextActive?.id || "");
            if (nextActive) await storageManager.setValue(C.Preferences, "provider", nextActive.provider);
            if (keys.companion_token) {
                try { await deleteCompanionSecret(modelProfileSecretName(modelProfiles.find((profile) => profile.id === id)?.provider, id)); } catch (_) { /* leave an unreachable encrypted orphan if Companion is offline */ }
            }
            setKeys((current) => { const next = { ...current }; delete next[modelProfileSecretName(modelProfiles.find((profile) => profile.id === id)?.provider, id)]; return next; });
        } catch (error) { setStatus("Could not remove model profile: " + error.message); }
    };
    const discoverGitHubSpecs = async (profile) => {
        let repo;
        try { repo = parsePublicGitHubRepoUrl(profile.githubRepoUrl); }
        catch (error) { setProfileStatus((current) => ({ ...current, [profile.id]: error.message })); return; }
        if (!window.confirm(`Trust5 will query the public GitHub API for repository metadata and root files at ${repo.htmlUrl}. No GitHub token or provider key will be sent. GitHub will see these requests. Trust5 will only list candidate OpenAPI JSON files and will not download or execute them yet. Continue?`)) return;
        setBusy(true);
        setProfileStatus((current) => ({ ...current, [profile.id]: "Checking this public GitHub repository…" }));
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 10_000);
        try {
            const requestOptions = { method: "GET", headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" }, credentials: "omit", redirect: "error", cache: "no-store", signal: controller.signal };
            const [repoResponse, contentsResponse] = await Promise.all([
                fetch(repo.apiBase, requestOptions),
                fetch(repo.apiBase + "/contents", requestOptions),
            ]);
            if (!repoResponse.ok) throw new Error(`GitHub repository metadata request returned HTTP ${repoResponse.status}${repoResponse.status === 403 ? " (check public API rate limits)" : ""}.`);
            if (!contentsResponse.ok) throw new Error(`GitHub root listing returned HTTP ${contentsResponse.status}${contentsResponse.status === 403 ? " (check public API rate limits)" : ""}.`);
            const [metadataText, contentsText] = await Promise.all([readResponseTextLimited(repoResponse, 1_000_000), readResponseTextLimited(contentsResponse, 1_000_000)]);
            const metadata = JSON.parse(metadataText);
            const contents = JSON.parse(contentsText);
            const candidates = findOpenApiSpecCandidates(contents);
            setGithubCandidates((current) => ({ ...current, [profile.id]: { repoUrl: repo.htmlUrl, license: metadata.license?.spdx_id || metadata.license?.name || "Not declared", updatedAt: metadata.pushed_at || "Unknown", candidates } }));
            setProfileStatus((current) => ({ ...current, [profile.id]: candidates.length ? `Found ${candidates.length} candidate OpenAPI JSON file(s) at the repository root. Select one to place its raw URL in the spec field; it will only be fetched after the separate scan confirmation.` : "No recognized OpenAPI JSON files found at this repository root. Trust5 did not recursively crawl the repository." }));
        } catch (error) { setProfileStatus((current) => ({ ...current, [profile.id]: "GitHub discovery failed: " + (error.name === "AbortError" ? "request timed out after 10 seconds." : error.message) })); }
        finally { clearTimeout(timeoutId); setBusy(false); }
    };

    const chooseGitHubSpec = (profile, candidate) => {
        if (!candidate || !githubCandidates[profile.id]) return;
        updateModelProfile(profile.id, { openApiSpecUrl: candidate.downloadUrl });
        setProfileStatus((current) => ({ ...current, [profile.id]: `Selected ${candidate.path}. Press Scan API spec to fetch and review its contents.` }));
    };

    const scanOpenApiSpec = async (profile) => {
        let target;
        try { target = safeHttpUrl(profile.openApiSpecUrl); }
        catch (error) { setProfileStatus((current) => ({ ...current, [profile.id]: error.message })); return; }
        if (!window.confirm(`Trust5 will make a read-only GET request to ${target.origin} to fetch this OpenAPI JSON. The host and any network intermediaries can observe the request. Trust5 will not attach your provider API key or execute operations from the spec. Continue?`)) return;
        setBusy(true);
        setProfileStatus((current) => ({ ...current, [profile.id]: "Reading the user-provided OpenAPI spec…" }));
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 10_000);
        try {
            const response = await fetch(target.toString(), { method: "GET", headers: { Accept: "application/json" }, credentials: "omit", redirect: "error", cache: "no-store", signal: controller.signal });
            safeHttpUrl(response.url || target.toString());
            if (!response.ok) throw new Error(`Spec request returned HTTP ${response.status}.`);
            const text = await readResponseTextLimited(response, 1_000_000);
            let spec;
            try { spec = JSON.parse(text); } catch (_) { throw new Error("Only JSON OpenAPI specs are supported. If the URL is a YAML spec, use the documented JSON URL instead."); }
            const discovered = discoverOpenAiCompatibleApi(spec, response.url || target.toString());
            setDiscoveredSpecs((current) => ({ ...current, [profile.id]: { ...discovered, specUrl: target.toString() } }));
            setProfileStatus((current) => ({ ...current, [profile.id]: `${discovered.title}${discovered.version ? ` · v${discovered.version}` : ""} recognized. Detected ${discovered.protocol} protocol. Review the endpoint below; it will not be applied until you choose Use endpoint.` }));
        } catch (error) { setProfileStatus((current) => ({ ...current, [profile.id]: "OpenAPI scan failed: " + (error.name === "AbortError" ? "request timed out after 10 seconds." : error.message) })); }
        finally { clearTimeout(timeoutId); setBusy(false); }
    };

    const applyDiscoveredSpec = (profile) => {
        const found = discoveredSpecs[profile.id];
        if (!found) return;
        updateModelProfile(profile.id, { baseUrl: found.baseUrl, name: profile.name || found.title, openApiSpecUrl: found.specUrl, ...(found.protocol === "responses" ? { protocol: "responses" } : {}) });
        setDiscoveredSpecs((current) => { const next = { ...current }; delete next[profile.id]; return next; });
        setProfileStatus((current) => ({ ...current, [profile.id]: `Applied ${found.baseUrl}${found.protocol === "responses" ? "/responses" : "/chat/completions"}. Save settings to retain this connection; press Refresh models to query its model list.` }));
    };

    const testModelProfile = async (profile) => {
        if (!profile.model?.trim()) { setProfileStatus((current) => ({ ...current, [profile.id]: "Enter or refresh a model before testing this connection." })); return; }
        if (profile.apiKey?.trim() && !await save()) return;
        setBusy(true);
        setProfileStatus((current) => ({ ...current, [profile.id]: "Testing " + (providerPresets[profile.provider]?.label || profile.provider) + " with " + profile.model + "…" }));
        try {
            const savedProfiles = modelProfiles.map(({ apiKey, ...safeProfile }) => safeProfile);
            await storageManager.setValue(C.Preferences, "modelProfiles", savedProfiles);
            setModelProfiles(savedProfiles);
            await storageManager.setValue(C.Preferences, "activeModelProfileId", profile.id);
            await storageManager.setValue(C.Preferences, "provider", profile.provider);
            setActiveProfileId(profile.id);
            const reply = await chatCompletion([{ role: "user", content: "Reply with exactly: Trust5 connection test passed." }], { provider: profile.provider, model: profile.model });
            setProfileStatus((current) => ({ ...current, [profile.id]: "Connection successful · " + String(reply || "(empty response)").slice(0, 120) }));
        } catch (error) { setProfileStatus((current) => ({ ...current, [profile.id]: "Connection test failed: " + error.message })); }
        finally { setBusy(false); }
    };
    const uninstallOllamaModel = async (profile) => {
        if (!profile.model?.trim() || !window.confirm(`Permanently delete ${profile.model} from this Ollama server? This removes its downloaded files and makes it unavailable to every profile using this model.`)) return;
        setBusy(true);
        setProfileStatus((current) => ({ ...current, [profile.id]: "Removing model from Ollama…" }));
        try {
            await deleteOllamaModel(profile.baseUrl, profile.model);
            updateModelProfile(profile.id, { model: "" });
            await storageManager.setValue(C.Preferences, "modelProfiles", modelProfiles.map((item) => item.id === profile.id ? { ...item, model: "" } : item));
            setProfileStatus((current) => ({ ...current, [profile.id]: "Model removed from Ollama. Refresh models to choose another." }));
        } catch (error) { setProfileStatus((current) => ({ ...current, [profile.id]: "Could not remove model: " + error.message })); }
        finally { setBusy(false); }
    };
    const refreshProfileModels = async (profile) => {
        setProfileStatus((current) => ({ ...current, [profile.id]: "Checking " + (providerPresets[profile.provider]?.label || profile.provider) + "…" }));
        const candidates = [profile.baseUrl].filter(Boolean);
        if (["ollama", "lm-studio", "openai-compatible"].includes(profile.provider)) {
            try {
                const configured = new URL(profile.baseUrl || (profile.provider === "ollama" ? "http://localhost:11434" : "http://localhost:1234/v1"));
                if (["localhost", "127.0.0.1", "[::1]", "::1"].includes(configured.hostname)) {
                    const ports = profile.provider === "ollama" ? [configured.port || "11434", "11434"] : [configured.port || "1234", "1234", "1235"];
                    for (const host of ["localhost", "127.0.0.1"]) for (const port of [...new Set(ports)]) {
                        const candidate = new URL(configured.toString()); candidate.hostname = host; candidate.port = port;
                        if (!candidates.includes(candidate.toString().replace(/\/$/, ""))) candidates.push(candidate.toString().replace(/\/$/, ""));
                    }
                }
            } catch (_) { /* the request below returns a clear invalid endpoint error */ }
        }
        const failures = [];
        for (const baseUrl of [...new Set(candidates)]) {
            try {
                const found = profile.provider === "ollama"
                    ? await listOllamaModels(baseUrl)
                    : await listProviderModels({ ...profile, baseUrl }, profile.apiKey || "");
                if (!found.length) { failures.push(baseUrl + ": server responded but returned no loaded models"); continue; }
                setProfileModels((current) => ({ ...current, [profile.id]: found }));
                updateModelProfile(profile.id, { baseUrl, model: found[0].name });
                setProfileStatus((current) => ({ ...current, [profile.id]: "Connected at " + baseUrl + " · " + found.length + " model(s) found. Selected " + found[0].name }));
                return;
            } catch (error) { failures.push(baseUrl + ": " + error.message); }
        }
        setProfileStatus((current) => ({ ...current, [profile.id]: "Model discovery failed. " + failures.join(" | ") }));
    };

    const updateCompatibleEndpoint = (key, value) => setSettings((current) => {
        const provider = current.provider;
        const profile = current.compatibleEndpoints?.[provider] || { baseUrl: current.openaiBaseUrl, model: current.openaiModel };
        return { ...current, [key === "baseUrl" ? "openaiBaseUrl" : "openaiModel"]: value, compatibleEndpoints: { ...current.compatibleEndpoints, [provider]: { ...profile, [key]: value } } };
    });

    const selectProvider = (provider) => {
        const preset = providerPresets[provider];
        setSettings((current) => ({
            ...current,
            provider,
            ...(provider === "ollama" ? { ollamaBaseUrl: current.ollamaBaseUrl || preset.baseUrl, model: current.model || preset.model } : {}),
            ...(provider === "zai" ? { zaiBaseUrl: preset.baseUrl, zaiModel: current.zaiModel || preset.model } : {}),
            ...(provider !== "ollama" && provider !== "zai" && preset?.baseUrl ? { openaiBaseUrl: current.compatibleEndpoints?.[provider]?.baseUrl || preset.baseUrl, openaiModel: current.compatibleEndpoints?.[provider]?.model ?? preset.model, compatibleEndpoints: { ...current.compatibleEndpoints, [provider]: current.compatibleEndpoints?.[provider] || { baseUrl: preset.baseUrl, model: preset.model || "" } } } : {}),
            ...(provider === "anthropic" ? { anthropicModel: current.anthropicModel || preset.model } : {}),
            ...(provider === "gemini" ? { geminiModel: current.geminiModel || preset.model } : {}),
        }));
        setModels([]);
    };

    const activeApiKeyName = ["openai", "zai", "anthropic", "gemini", "openai-compatible", "lm-studio"].includes(settings.provider) ? ({ openai: "openai", zai: "zai", anthropic: "anthropic", gemini: "gemini", "openai-compatible": "openai_compatible", "lm-studio": "openai_compatible" })[settings.provider] : settings.provider;
    const keyForSelectedProvider = () => draftKeys[activeApiKeyName]?.trim() || (typeof keys[activeApiKeyName] === "string" ? keys[activeApiKeyName] : "");
    const save = async () => {
        setBusy(true);
        setStatus("Saving securely…");
        try {
            const activeProfile = modelProfiles.find((profile) => profile.id === activeProfileId);
            const pairingToken = (draftKeys.companion_token || keys.companion_token || "").trim();
            const saved = { ...keys };
            let usedLegacyKeyStorage = false;
            if (draftKeys.companion_token?.trim()) {
                await storageManager.setValue(C.ApiKeys, "companion_token", pairingToken);
                saved.companion_token = pairingToken;
            }
            const safeProfiles = [];
            for (const profile of modelProfiles) {
                const { apiKey: profileKey, ...safeProfile } = profile;
                if (typeof profileKey === "string" && profileKey.trim()) {
                    const keyName = apiKeyNameForProvider(profile.provider);
                    if (keyName) {
                        if (pairingToken) {
                            try {
                                await setCompanionSecret(modelProfileSecretName(profile.provider, profile.id), profileKey.trim());
                                saved[modelProfileSecretName(profile.provider, profile.id)] = true;
                            } catch (_) {
                                await storageManager.setValue(C.ApiKeys, keyName, profileKey.trim());
                                saved[keyName] = profileKey.trim();
                                usedLegacyKeyStorage = true;
                            }
                        } else {
                            await storageManager.setValue(C.ApiKeys, keyName, profileKey.trim());
                            saved[keyName] = profileKey.trim();
                            usedLegacyKeyStorage = true;
                        }
                    }
                }
                safeProfiles.push(safeProfile);
            }
            const settingsToSave = { ...settings, ...(activeProfile ? { provider: activeProfile.provider } : {}), activeModelProfileId: activeProfileId, fallbackProviders: parseFallbackProviders(fallbackProviderText) };
            setSettings(settingsToSave);
            setModelProfiles(safeProfiles);
            await storageManager.setValue(C.Preferences, "modelProfiles", safeProfiles);
            for (const [key, value] of Object.entries(settingsToSave)) {
                await storageManager.setValue(C.Preferences, key, value);
            }
            for (const field of keyFields) {
                const key = field.key;
                if (key === "companion_token") continue;
                const draft = String(draftKeys[key] || "").trim();
                const existingLocal = typeof keys[key] === "string" ? keys[key] : "";
                const value = draft || existingLocal;
                if (!value) continue;
                if (pairingToken) {
                    try {
                        await setCompanionSecret(key, value);
                        await storageManager.removeValue(C.ApiKeys, key);
                        saved[key] = true;
                    } catch (_) {
                        if (draft) await storageManager.setValue(C.ApiKeys, key, value);
                        saved[key] = value;
                        usedLegacyKeyStorage = true;
                    }
                } else {
                    if (draft) await storageManager.setValue(C.ApiKeys, key, value);
                    saved[key] = value;
                    usedLegacyKeyStorage = true;
                }
            }
            for (const [key, value] of Object.entries(draftKeys)) {
                if (key === "companion_token" && value.trim()) {
                    await storageManager.setValue(C.ApiKeys, key, value.trim());
                    saved[key] = value.trim();
                }
            }
            if (pairingToken && Object.keys(mcpTokens || {}).length) {
                try {
                    await setCompanionSecret("mcpServerTokens", mcpTokens);
                    await storageManager.removeValue(C.ApiKeys, "mcpServerTokens");
                } catch (_) {
                    await storageManager.setValue(C.ApiKeys, "mcpServerTokens", mcpTokens);
                    usedLegacyKeyStorage = true;
                }
            }
            setKeys(saved);
            setDraftKeys({});
            setStatus(usedLegacyKeyStorage
                ? "Saved. Pair the Windows Companion to move API keys into Windows DPAPI protection; keys saved without pairing remain in browser storage."
                : "Saved. Provider credentials are stored in the Windows DPAPI-protected Companion vault.");
            return true;
        } catch (error) {
            setStatus("Save failed: " + error.message);
            return false;
        } finally {
            setBusy(false);
        }
    };

    const refreshGrowthInsights = async () => {
        try {
            const localData = await chrome.storage.local.get(null);
            const summary = buildGrowthSummary(localData);
            const [skills, savedFlows] = await Promise.all([
                storageManager.getValue(C.UserData, "userSkills"),
                storageManager.getValue(C.UserData, "pinnedWorkflows"),
            ]);
            setGrowthSummary(summary);
            setGrowthSkills(Array.isArray(skills) ? skills : []);
            setGrowthWorkflows(Array.isArray(savedFlows) ? savedFlows : []);
        } catch (error) { setStatus("Could not refresh local growth insights: " + error.message); }
    };

    const saveMemory = async () => {
        try {
            if (editingMemoryId) await updateMemory(editingMemoryId, memoryContent, memoryLabel);
            else await addMemory(memoryContent, memoryLabel);
            setMemoryItems(await listMemories()); setMemoryLabel(""); setMemoryContent(""); setEditingMemoryId("");
            setStatus("Private local memory saved.");
        } catch (error) { setStatus("Could not save memory: " + error.message); }
    };

    const removeMemory = async (id) => {
        try { await deleteMemory(id); setMemoryItems(await listMemories()); if (editingMemoryId === id) { setEditingMemoryId(""); setMemoryLabel(""); setMemoryContent(""); } setStatus("Memory note deleted from this device."); }
        catch (error) { setStatus("Could not delete memory: " + error.message); }
    };

    const saveWorkflow = async () => {
        const name = workflowName.trim(); const instructions = workflowInstructions.trim();
        if (!name || !instructions) return;
        const record = { id: editingWorkflowId || crypto.randomUUID(), name: name.slice(0, 80), instructions: instructions.slice(0, 6000), updatedAt: new Date().toISOString() };
        const next = [...workflows.filter((item) => item.id !== record.id && item.name.toLowerCase() !== record.name.toLowerCase()), record].slice(-50);
        try { await storageManager.setValue(C.UserData, "pinnedWorkflows", next); setWorkflows(next); setWorkflowName(""); setWorkflowInstructions(""); setEditingWorkflowId(""); setStatus("Workflow saved locally. It will only run when you choose and send its prompt."); }
        catch (error) { setStatus("Could not save workflow: " + error.message); }
    };

    const removeWorkflow = async (id) => {
        try { const next = workflows.filter((item) => item.id !== id); await storageManager.setValue(C.UserData, "pinnedWorkflows", next); setWorkflows(next); const stored = await chrome.storage.local.get("trust5.scheduledReminders"); const nextReminders = (stored["trust5.scheduledReminders"] || []).map((item) => item.workflowId === id ? { ...item, workflowId: "" } : item); await chrome.storage.local.set({ "trust5.scheduledReminders": nextReminders }); setReminders(nextReminders); setStatus("Workflow deleted."); }
        catch (error) { setStatus("Could not delete workflow: " + error.message); }
    };

    const saveUserSkill = async () => {
        const name = skillName.trim(); const instructions = skillInstructions.trim();
        if (!name || !instructions) return;
        const record = { id: crypto.randomUUID(), name: name.slice(0, 80), description: skillDescription.trim().slice(0, 240), instructions: instructions.slice(0, 6000), updatedAt: new Date().toISOString() };
        const next = [...userSkills.filter((item) => item.name.toLowerCase() !== record.name.toLowerCase()), record].slice(-50);
        try { await storageManager.setValue(C.UserData, "userSkills", next); setUserSkills(next); setSkillName(""); setSkillDescription(""); setSkillInstructions(""); setStatus("Skill saved locally. Select it in chat to use it; Trust5 will not learn or activate skills automatically."); }
        catch (error) { setStatus("Could not save skill: " + error.message); }
    };
    const removeUserSkill = async (id) => {
        try { const next = userSkills.filter((item) => item.id !== id); await storageManager.setValue(C.UserData, "userSkills", next); setUserSkills(next); setStatus("Skill removed."); }
        catch (error) { setStatus("Could not remove skill: " + error.message); }
    };

    const saveUserAgent = async () => {
        const name = agentName.trim(); const instructions = agentInstructions.trim();
        if (!name || !instructions) return;
        const record = { id: crypto.randomUUID(), name: name.slice(0, 80), description: agentDescription.trim().slice(0, 240), instructions: instructions.slice(0, 8000), updatedAt: new Date().toISOString() };
        const next = [...userAgents.filter((agent) => agent.name.toLowerCase() !== record.name.toLowerCase()), record].slice(-50);
        try { await storageManager.setValue(C.UserData, "userAgents", next); setUserAgents(next); setAgentName(""); setAgentDescription(""); setAgentInstructions(""); setStatus("Assistant profile saved locally. Select it in chat to apply its role guidance; permissions remain unchanged."); }
        catch (error) { setStatus("Could not save assistant profile: " + error.message); }
    };
    const removeUserAgent = async (id) => {
        try { const next = userAgents.filter((agent) => agent.id !== id); await storageManager.setValue(C.UserData, "userAgents", next); setUserAgents(next); setStatus("Assistant profile removed."); }
        catch (error) { setStatus("Could not remove assistant profile: " + error.message); }
    };

    const createReminder = async () => {
        try {
            const reminder = await saveScheduledReminder({ title: reminderTitle, workflowId: reminderWorkflowId, when: new Date(reminderWhen).toISOString(), repeat: reminderRepeat });
            setReminders((items) => [...items.filter((item) => item.id !== reminder.id), reminder]); setReminderTitle(""); setStatus("Reminder scheduled. Trust5 will notify you to review it; it will not run automatically.");
        } catch (error) { setStatus("Could not schedule reminder: " + error.message); }
    };

    const removeReminder = async (id) => {
        try { setReminders(await deleteScheduledReminder(id)); setStatus("Reminder removed."); }
        catch (error) { setStatus("Could not remove reminder: " + error.message); }
    };

    const connectMcpServer = async (server) => {
        setMcpBusyId(server.id); setMcpStatus("Connecting to MCP server and requesting tool catalog…");
        try {
            const connected = await listMcpTools({ ...server, token: mcpTokens[server.id] || "" });
            setMcpToolLists((current) => ({ ...current, [server.id]: connected.tools }));
            setMcpStatus("Connected to " + (connected.serverInfo.name || server.name) + ". Found " + connected.tools.length + " tool(s). No tool has been run.");
        } catch (error) { setMcpStatus("MCP connection failed: " + error.message); }
        finally { setMcpBusyId(""); }
    };

    const saveMcpServer = async () => {
        const name = mcpName.trim().slice(0, 80);
        if (!name) { setMcpStatus("Enter a server name."); return; }
        let url;
        try { url = validateMcpUrl(mcpUrl); }
        catch (error) { setMcpStatus(error.message); return; }
        const record = { id: crypto.randomUUID(), name, url, transport: "streamable-http" };
        const nextServers = [...mcpServers, record].slice(-20);
        const allowedIds = new Set(nextServers.map((server) => server.id));
        const tokenMap = { ...mcpTokens, [record.id]: mcpToken.trim() };
        Object.keys(tokenMap).forEach((id) => { if (!allowedIds.has(id)) delete tokenMap[id]; });
        try {
            await storageManager.setValue(C.UserData, "mcpServers", nextServers);
            if (keys.companion_token) {
                try {
                    await setCompanionSecret("mcpServerTokens", tokenMap);
                    await storageManager.removeValue(C.ApiKeys, "mcpServerTokens");
                } catch (_) {
                    await storageManager.setValue(C.ApiKeys, "mcpServerTokens", tokenMap);
                }
            } else {
                await storageManager.setValue(C.ApiKeys, "mcpServerTokens", tokenMap);
            }
            setMcpServers(nextServers); setMcpTokens(tokenMap); setMcpName(""); setMcpUrl(""); setMcpToken("");
            setMcpStatus("Server saved. Connect to inspect its tools; no server request was made yet.");
        } catch (error) { setMcpStatus("Could not save MCP server: " + error.message); }
    };

    const toggleMcpModelUse = async (serverId, allowModelUse) => {
        const next = mcpServers.map((server) => server.id === serverId ? { ...server, allowModelUse: !!allowModelUse } : server);
        try { await storageManager.setValue(C.UserData, "mcpServers", next); setMcpServers(next); setMcpStatus(allowModelUse ? "Model tool access enabled for this server. Every call still requires your approval in chat." : "Model tool access disabled for this server."); }
        catch (error) { setMcpStatus("Could not update MCP model access: " + error.message); }
    };

    const removeMcpServer = async (serverId) => {
        try {
            clearMcpSession(serverId);
            const nextServers = mcpServers.filter((server) => server.id !== serverId);
            const nextTokens = { ...mcpTokens }; delete nextTokens[serverId];
            await storageManager.setValue(C.UserData, "mcpServers", nextServers);
            if (keys.companion_token) {
                try {
                    await setCompanionSecret("mcpServerTokens", nextTokens);
                    await storageManager.removeValue(C.ApiKeys, "mcpServerTokens");
                } catch (_) {
                    await storageManager.setValue(C.ApiKeys, "mcpServerTokens", nextTokens);
                }
            } else {
                await storageManager.setValue(C.ApiKeys, "mcpServerTokens", nextTokens);
            }
            setMcpServers(nextServers); setMcpTokens(nextTokens);
            setMcpToolLists((current) => { const next = { ...current }; delete next[serverId]; return next; });
            setMcpStatus("MCP server and its saved credential removed.");
        } catch (error) { setMcpStatus("Could not remove MCP server: " + error.message); }
    };

    const runMcpTool = async (server, tool) => {
        const key = server.id + ":" + tool.name;
        const rawArgs = mcpToolArgs[key] || "{}";
        if (rawArgs.length > 20_000) { setMcpStatus("Tool arguments are limited to 20 KB."); return; }
        let args;
        try { args = JSON.parse(rawArgs); }
        catch (_) { setMcpStatus("Tool arguments must be valid JSON."); return; }
        if (!args || typeof args !== "object" || Array.isArray(args)) { setMcpStatus("Tool arguments must be a JSON object."); return; }
        const preview = JSON.stringify(args, null, 2);
        if (!window.confirm("Run MCP tool?\n\nServer: " + server.name + "\nTool: " + tool.name + "\n\nDescription: " + (tool.description || "No description") + "\n\nExact arguments sent:\n" + preview + "\n\nThe MCP server may make external or destructive changes.")) return;
        setMcpBusyId(key); setMcpStatus("Running " + tool.name + "…");
        try {
            const result = await callMcpTool({ ...server, token: mcpTokens[server.id] || "" }, tool.name, args);
            setMcpToolResults((current) => ({ ...current, [key]: JSON.stringify(result, null, 2).slice(0, 12000) }));
            setMcpStatus("Tool finished. Review its result below; it has not been sent to the AI conversation.");
        } catch (error) { setMcpStatus("MCP tool failed: " + error.message); }
        finally { setMcpBusyId(""); }
    };

    const savePrompt = async () => {
        const name = promptName.trim();
        const text = promptText.trim();
        if (!name || !text) return;
        const next = [...savedPrompts.filter((item) => item.name.toLowerCase() !== name.toLowerCase()), { id: crypto.randomUUID(), name: name.slice(0, 80), prompt: text.slice(0, 4000) }].slice(-50);
        try {
            await storageManager.setValue(C.UserData, "pinnedPrompts", next);
            setSavedPrompts(next); setPromptName(""); setPromptText(""); setStatus("Saved prompt added to this browser profile.");
        } catch (error) { setStatus("Could not save prompt: " + error.message); }
    };

    const deletePrompt = async (id) => {
        const next = savedPrompts.filter((item) => item.id !== id);
        try { await storageManager.setValue(C.UserData, "pinnedPrompts", next); setSavedPrompts(next); }
        catch (error) { setStatus("Could not remove prompt: " + error.message); }
    };

    const grantEndpointAccess = async () => {
        setBusy(true);
        try {
            const result = await requestOriginAccess(endpointAccessDraft.trim());
            setSiteAccessStatus("Chrome granted API/MCP endpoint access for " + result.originPattern + ". Trust5 will not inject page controls into this endpoint.");
        } catch (error) {
            setSiteAccessStatus("Endpoint permission not granted · " + error.message);
        } finally { setBusy(false); }
    };

    const grantProviderAccess = async (profile) => {
        setBusy(true);
        try {
            const defaultsByProvider = {
                anthropic: "https://api.anthropic.com",
                gemini: "https://generativelanguage.googleapis.com"
            };
            const endpoint = profile.baseUrl || providerPresets[profile.provider]?.baseUrl || defaultsByProvider[profile.provider];
            if (!endpoint) throw new Error("Set a provider URL before granting access.");
            const result = await requestOriginAccess(endpoint);
            setStatus("Chrome granted API access for " + result.originPattern + ". You can revoke it in Chrome extension site access.");
        } catch (error) {
            setStatus("Provider permission not granted: " + error.message);
        } finally {
            setBusy(false);
        }
    };

    const grantCurrentSiteAccess = async () => {
        setBusy(true);
        setSiteAccessStatus("Requesting Chrome permission for the website…");
        try {
            const result = await requestWebsiteAccess(siteAccessDraft.trim());
            setSiteAccessStatus("Chrome granted access to " + result.host + ". Trust5 injected controls into " + result.injectedCount + " open matching tab(s) and will inject on future visits.");
        } catch (error) {
            setSiteAccessStatus("Site access not granted · " + error.message);
        } finally {
            setBusy(false);
        }
    };

    const addAllowedSite = () => {
        const raw = siteDraft.trim();
        if (!raw) return;
        try {
            const parsed = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : "https://" + raw);
            if (!parsed.hostname || parsed.username || parsed.password || parsed.port || (parsed.pathname !== "/" && parsed.pathname !== "")) throw new Error("Enter a hostname only, without a port or path, such as example.com.");
            const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
            if (!(settings.allowedSites || []).includes(host)) update("allowedSites", [...(settings.allowedSites || []), host]);
            setSiteDraft("");
        } catch (_) { setStatus("Enter a valid domain, for example example.com."); }
    };

    const clearChatHistory = async () => {
        if (!window.confirm("Clear all Trust5 chats saved in this browser profile? This cannot be undone.")) return;
        try {
            const allLocal = await chrome.storage.local.get(null);
            const chatKeys = Object.keys(allLocal).filter((key) => key.startsWith("trust5.chat."));
            if (chatKeys.length) await chrome.storage.local.remove(chatKeys);
            setHistoryCount(0); setStatus("Local chat history cleared.");
        } catch (error) { setStatus("Could not clear chat history: " + error.message); }
    };

    const searchChatHistory = async () => {
        try {
            const local = await chrome.storage.local.get(null);
            const results = summarizeChatHistory(local, historyQuery);
            setHistoryCount(Object.keys(local).filter((key) => key.startsWith("trust5.chat.")).length);
            setHistoryResults(results);
            setStatus(`Found ${results.length} matching local conversation${results.length === 1 ? "" : "s"}.`);
        } catch (error) { setStatus("Chat history search failed: " + error.message); }
    };

    const exportChatHistory = async (onlyKey = "") => {
        try {
            const local = await chrome.storage.local.get(null);
            const chats = summarizeChatHistory(local).filter((chat) => !onlyKey || chat.key === onlyKey).map(({ tabId, title, updatedAt, messageCount, messages }) => ({ tabId, title, updatedAt: updatedAt ? new Date(updatedAt).toISOString() : null, messageCount, messages }));
            const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), chats }, null, 2)], { type: "application/json" });
            const url = URL.createObjectURL(blob);
            const anchor = document.createElement("a"); anchor.href = url; anchor.download = onlyKey ? "trust5-chat-export.json" : "trust5-chat-history.json"; anchor.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            setStatus(`Exported ${chats.length} local conversation${chats.length === 1 ? "" : "s"}.`);
        } catch (error) { setStatus("Chat history export failed: " + error.message); }
    };

    const pruneChatHistory = async () => {
        const days = Number(settings.chatRetentionDays);
        if (!days) { setStatus("Choose a retention period before pruning history."); return; }
        try {
            const local = await chrome.storage.local.get(null);
            const keys = getChatKeysOlderThan(local, days);
            if (!keys.length) { setStatus(`No dated chats are older than ${days} days.`); return; }
            if (!window.confirm(`Delete ${keys.length} chat thread(s) older than ${days} days? This cannot be undone. Chats without timestamps are kept.`)) return;
            await chrome.storage.local.remove(keys);
            setHistoryCount(Object.keys(local).filter((key) => key.startsWith("trust5.chat.") && !keys.includes(key)).length);
            setHistoryResults([]);
            setStatus(`Deleted ${keys.length} old chat thread(s).`);
        } catch (error) { setStatus("Could not prune chat history: " + error.message); }
    };

    const removeKey = async (key) => {
        setBusy(true);
        try {
            if (key !== "companion_token" && keys.companion_token) {
                try { await deleteCompanionSecret(key); } catch (error) {
                    if (!/HTTP 404|secret_not_found/.test(error.message)) throw error;
                }
            }
            await storageManager.removeValue(C.ApiKeys, key);
            setKeys((current) => ({ ...current, [key]: "" }));
            setDraftKeys((current) => ({ ...current, [key]: "" }));
            setStatus("API key removed from Trust5 storage.");
        } catch (error) {
            setStatus("Could not remove key: " + error.message);
        } finally {
            setBusy(false);
        }
    };

    const renderApiKeyField = (fieldKey, label, note = "") => <div className="trust5-provider-key-block"><label htmlFor={"provider-key-" + fieldKey}>{label}</label><input id={"provider-key-" + fieldKey} type="password" autoComplete="off" value={draftKeys[fieldKey] || ""} onChange={(event) => setDraftKeys((current) => ({ ...current, [fieldKey]: event.target.value }))} placeholder={keys[fieldKey] ? "Key saved · enter a replacement to change it" : "Paste API key"} />{keys[fieldKey] && <small className="trust5-saved-key">Key saved on this device · <button type="button" className="trust5-text-button" onClick={() => removeKey(fieldKey)} disabled={busy}>Remove</button></small>}{note && <p className="trust5-footnote">{note}</p>}</div>;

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
        setStatus("Scanning the selected provider for models…");
        try {
            let found;
            if (settings.provider === "ollama") found = await listOllamaModels(settings.ollamaBaseUrl);
            else found = await listProviderModels({ id: "active-model", name: "Active model", provider: settings.provider, model: settings.openaiModel, baseUrl: settings.openaiBaseUrl }, keyForSelectedProvider());
            setModels(found);
            setStatus(found.length ? "Found " + found.length + " model(s). Select one below or enter a model ID." : "The endpoint is reachable but returned no models.");
        } catch (error) {
            setStatus(error.message);
        } finally { setBusy(false); }
    };

    const scanLocalModels = async () => {
        setBusy(true);
        setLocalScanStatus("Checking Ollama and LM Studio on this computer…");
        try {
            const ollamaBases = [...new Set([settings.ollamaBaseUrl, "http://localhost:11434", "http://127.0.0.1:11434"].filter((value) => {
                try { const url = new URL(value); return url.protocol === "http:" && ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname); } catch (_) { return false; }
            }))];
            const probes = await Promise.all(ollamaBases.map(async (baseUrl) => ({ baseUrl, result: await Promise.allSettled([listOllamaModels(baseUrl)]) })));
            const detectedOllama = probes.find((probe) => probe.result[0].status === "fulfilled" && probe.result[0].value.length > 0);
            const activateDetectedLocalProfile = async (provider, baseUrl, model) => {
                const existing = modelProfiles.find((profile) => profile.id === activeProfileId && profile.provider === provider) || modelProfiles.find((profile) => profile.provider === provider);
                const preset = providerPresets[provider];
                const keyName = provider === "lm-studio" ? "openai_compatible" : provider;
                const profile = { ...(existing || {}), id: existing?.id || crypto.randomUUID(), provider, name: existing?.name || preset.label, baseUrl, model, apiKey: existing?.apiKey || keys[keyName] || "" };
                setModelProfiles((current) => existing ? current.map((item) => item.id === existing.id ? profile : item) : [...current, profile]);
                await selectModelProfile(profile);
            };
            const lmStudioEndpoints = ["http://localhost:1234/v1", "http://127.0.0.1:1234/v1", "http://localhost:1235/v1", "http://127.0.0.1:1235/v1"];
            const lmstudio = await Promise.all(lmStudioEndpoints.map(async (baseUrl) => ({ baseUrl, result: await Promise.allSettled([listCompatibleModels(baseUrl, "", "LM Studio")]) })));
            const detectedStudio = lmstudio.find((probe) => probe.result[0].status === "fulfilled" && probe.result[0].value.length > 0);
            const studioModels = detectedStudio?.result[0].value || [];
            if (detectedOllama) {
                const ollamaModels = detectedOllama.result[0].value;
                const currentModelExists = settings.provider === "ollama" && ollamaModels.some((item) => item.name === settings.model);
                const selectedModel = currentModelExists ? settings.model : ollamaModels[0].name;
                await activateDetectedLocalProfile("ollama", detectedOllama.baseUrl, selectedModel);
                setSettings((current) => ({ ...current, provider: "ollama", ollamaBaseUrl: detectedOllama.baseUrl, model: selectedModel }));
                setModels(ollamaModels);
                setLocalScanStatus("Ollama found at " + detectedOllama.baseUrl + " · " + ollamaModels.length + " model(s). Selected " + selectedModel + ". Click Save settings to keep this configuration.");
            } else if (studioModels.length) {
                const endpoint = detectedStudio.baseUrl;
                await activateDetectedLocalProfile("lm-studio", endpoint, studioModels[0].name);
                setSettings((current) => ({ ...current, provider: "lm-studio", openaiBaseUrl: endpoint, openaiModel: studioModels[0].name, compatibleEndpoints: { ...current.compatibleEndpoints, "lm-studio": { baseUrl: endpoint, model: studioModels[0].name } } }));
                setModels(studioModels);
                setLocalScanStatus("LM Studio found at " + endpoint + " · " + studioModels.length + " model(s). Selected " + studioModels[0].name + ". Click Save settings to keep this configuration.");
            } else {
                const ollamaFailures = probes.map((probe) => probe.result[0].status === "rejected" ? probe.baseUrl + ": " + probe.result[0].reason.message : probe.baseUrl + ": endpoint answered but listed no models");
                const studioFailures = lmstudio.map((probe) => probe.result[0].status === "rejected" ? probe.baseUrl + ": " + probe.result[0].reason.message : probe.baseUrl + ": endpoint answered but listed no loaded models");
                setLocalScanStatus("No local models detected. Ollama — " + [...new Set(ollamaFailures)].join("; ") + ". LM Studio — " + [...new Set(studioFailures)].join("; ") + ". Start the local server in each app and confirm its port. Ollama may require its extension origin in OLLAMA_ORIGINS, followed by a restart.");
            }
        } catch (error) {
            setLocalScanStatus("Local scan failed: " + error.message);
        } finally { setBusy(false); }
    };

    const testVoiceOutput = async () => {
        if (!await save()) { setVoiceTestStatus("Save the voice settings and API key before testing."); return; }
        setBusy(true); setVoiceTestStatus("Generating a short voice sample…");
        try {
            const voiceSettings = await getProviderSettings();
            const keyName = voiceSettings.voiceProvider === "elevenlabs" ? "elevenlabs" : "openai";
            let key = null;
            try { key = await getCompanionSecret(keyName); } catch (_) { /* use a legacy local credential if the Companion is offline */ }
            if (!key) key = await storageManager.getValue(C.ApiKeys, keyName);
            const played = await speakVoice("Hello, this is TrustFive. Your voice connection is working.", { ...voiceSettings, [keyName]: key, enabled: true });
            if (!played) throw new Error("Speech playback was unavailable or was cancelled.");
            setVoiceTestStatus("Voice test completed.");
        } catch (error) { setVoiceTestStatus("Voice test failed: " + error.message); }
        finally { setBusy(false); }
    };

    const testSelectedProvider = async () => {
        const saved = await save();
        if (!saved) { setProviderTestStatus("Could not test until settings are saved successfully."); return; }
        const provider = selectedModelProfile?.provider || settings.provider;
        setBusy(true); setProviderTestStatus("Sending a short test prompt to " + (providerPresets[provider]?.label || provider) + "…");
        try {
            const result = await chatCompletion([{ role: "user", content: "Reply with exactly: Trust5 connection test passed." }], { provider, model: activeModel });
            setProviderTestStatus("Connection successful. Model replied: " + String(result || "(empty response)").slice(0, 140));
        } catch (error) {
            setProviderTestStatus("Connection test failed: " + error.message);
        } finally { setBusy(false); }
    };

    const runSmartChecks = async () => {
        const provider = settings.provider;
        const requiredKey = cloudKeyRequiredProviders.has(provider);
        const hasKey = Boolean(keyForSelectedProvider() || keys[activeApiKeyName]);
        const model = settings[provider === "ollama" ? "model" : provider === "anthropic" ? "anthropicModel" : provider === "gemini" ? "geminiModel" : provider === "zai" ? "zaiModel" : "openaiModel"];
        const results = [
            { label: "Provider selected", ok: Boolean(providerPresets[provider]), detail: providerPresets[provider]?.label || provider },
            { label: "Model configured", ok: Boolean(String(model || "").trim()), detail: String(model || "No model configured") },
            { label: "Credential", ok: !requiredKey || hasKey, detail: requiredKey ? (hasKey ? "A key is saved or entered" : "A provider API key is required") : "No cloud credential required for this provider" },
            { label: "Memory privacy", ok: true, detail: settings.memoryEnabled ? "Saved notes can be sent with matching prompts" : "Saved notes are not included in prompts" },
            { label: "Voice setup", ok: settings.voiceProvider === "browser" || (settings.voiceProvider === "elevenlabs" ? Boolean(keys.elevenlabs || draftKeys.elevenlabs) && Boolean(settings.elevenLabsVoiceId.trim()) : Boolean(keys.openai || draftKeys.openai)), detail: settings.voiceProvider === "browser" ? "Built-in browser voice selected" : settings.voiceProvider === "elevenlabs" ? "ElevenLabs key and voice ID are required" : "OpenAI API key is required for TTS" },
        ];
        if (["ollama", "lm-studio"].includes(provider)) {
            try {
                const found = provider === "ollama" ? await listOllamaModels(settings.ollamaBaseUrl) : await listProviderModels({ id: "active-local", name: "Active local model", provider: "lm-studio", model: settings.openaiModel, baseUrl: settings.openaiBaseUrl });
                results.push({ label: "Local model server", ok: found.length > 0, detail: found.length ? found.length + " model(s) detected" : "Server answered but no models were listed" });
            } catch (error) { results.push({ label: "Local model server", ok: false, detail: error.message }); }
        }
        setSmartCheckResults(results);
    };

    const activeModelKey = settings.provider === "anthropic" ? "anthropicModel" : settings.provider === "gemini" ? "geminiModel" : settings.provider === "zai" ? "zaiModel" : settings.provider === "ollama" ? "model" : "openaiModel";
    const selectedModelProfile = modelProfiles.find((profile) => profile.id === activeProfileId);
    const activeModel = selectedModelProfile?.model || settings[activeModelKey];

    return (
        <div className="trust5-settings">
            <aside className="trust5-sidebar">
                <div className="trust5-brand"><img className="trust5-brand-logo" src={chrome.runtime.getURL("images/trustfive-logo.svg")} alt="TrustFive — Good people. Great local work." /></div>
                <nav className="trust5-nav" aria-label="Settings sections">
                    <span className="trust5-nav-group">SETUP</span>
                    <a className={activeSection === "providers" ? "trust5-nav-active" : ""} href="#providers">Providers</a>
                    <a className={activeSection === "failover" ? "trust5-nav-active" : ""} href="#failover">Reliability</a>
                    <a className={activeSection === "site-permissions" ? "trust5-nav-active" : ""} href="#site-permissions">Site permissions</a>
                    <a className={activeSection === "keys" ? "trust5-nav-active" : ""} href="#keys">Privacy & keys</a>
                    <span className="trust5-nav-group">AGENT</span>
                    <a className={activeSection === "generation" ? "trust5-nav-active" : ""} href="#generation">Agent & voice</a>
                    <a className={activeSection === "companion" ? "trust5-nav-active" : ""} href="#companion">Windows Companion</a>
                    <a className={activeSection === "skills" ? "trust5-nav-active" : ""} href="#skills">Skills</a>
                    <a className={activeSection === "mcp" ? "trust5-nav-active" : ""} href="#mcp">MCP tools</a>
                    <span className="trust5-nav-group">DATA</span>
                    <a className={activeSection === "history" ? "trust5-nav-active" : ""} href="#history">Chat history</a>
                    <a className={activeSection === "memory" ? "trust5-nav-active" : ""} href="#memory">Memory</a>
                    <a className={activeSection === "growth" ? "trust5-nav-active" : ""} href="#growth">Growth journal</a>
                    <span className="trust5-nav-group">EXTRAS</span>
                    <a className={activeSection === "smart-checks" ? "trust5-nav-active" : ""} href="#smart-checks">Smart checks</a>
                    <a className={activeSection === "workflows" ? "trust5-nav-active" : ""} href="#workflows">Workflows</a>
                    <a className={activeSection === "reminders" ? "trust5-nav-active" : ""} href="#reminders">Scheduled reminders</a>
                    <a className={activeSection === "extras" ? "trust5-nav-active" : ""} href="#extras">Saved prompts</a>
                </nav>
                <div className="trust5-nav-note">Your settings are stored in this Chrome profile.</div>
            </aside>
            <main className="trust5-main">
                <header className="trust5-header"><div><p className="trust5-eyebrow">PERSONAL WORKSPACE</p><h1>Model & provider settings</h1><p>Choose where Trust5 runs its AI conversations.</p></div><span className="trust5-local-pill">LOCAL PROFILE</span></header>
                <section id="providers" className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>AI provider</h2><p>Save as many model connections as you need, then select the one Trust5 should use.</p></div></div>
                    <div className="trust5-model-profiles">
                        {modelProfiles.map((profile) => <article className={`trust5-model-profile ${profile.id === activeProfileId ? "is-active" : ""}`} key={profile.id}>
                            <header><label className="trust5-profile-choice"><input type="radio" name="active-model-profile" checked={profile.id === activeProfileId} onChange={() => selectModelProfile(profile)} /><span><strong>{profile.name || providerPresets[profile.provider]?.label || profile.provider}</strong><small>{profile.model || "Model not set"}</small></span></label><div className="trust5-inline"><button type="button" className="secondary" onClick={() => grantProviderAccess(profile)} disabled={busy}>Grant API access</button><button type="button" className="secondary" onClick={save} disabled={busy}>Save</button><button type="button" className="danger" onClick={() => removeModelProfile(profile.id)} aria-label={`Delete ${profile.name || profile.provider} connection`}>Delete</button></div></header>
                            <div className="trust5-profile-fields">
                                <label>Connection name<input value={profile.name || ""} onChange={(e) => updateModelProfile(profile.id, { name: e.target.value })} placeholder="e.g. Work Ollama" /></label>
                                <label>Provider<select value={profile.provider} onChange={(e) => { const p = e.target.value; const preset = providerPresets[p]; updateModelProfile(profile.id, { provider: p, name: preset.label, baseUrl: preset.baseUrl || "", model: preset.model || "", apiKey: "" }); }}>{Object.entries(providerPresets).map(([id, preset]) => <option key={id} value={id}>{preset.label}</option>)}</select></label>
                                {profile.provider !== "anthropic" && profile.provider !== "gemini" && <label>Server / API URL<input value={profile.baseUrl || ""} onChange={(e) => updateModelProfile(profile.id, { baseUrl: e.target.value })} placeholder={providerPresets[profile.provider]?.baseUrl || "https://your-compatible-server/v1"} /></label>}
                                {["openai", "openai-compatible"].includes(profile.provider) && <label>API protocol<select value={profile.protocol || "chat-completions"} onChange={(e) => updateModelProfile(profile.id, { protocol: e.target.value })}><option value="chat-completions">OpenAI Chat Completions</option><option value="responses">OpenAI Responses</option></select><small>Responses mode calls /responses. MCP model tool calls are not available in this mode yet.</small></label>}
                                {compatibleProviderNames.has(profile.provider) && <>
                                    <label>OpenAPI JSON spec URL · optional<input value={profile.openApiSpecUrl || ""} onChange={(e) => updateModelProfile(profile.id, { openApiSpecUrl: e.target.value })} placeholder="https://provider.example/openapi.json" /></label>
                                    <label>Public GitHub repository · optional<input value={profile.githubRepoUrl || ""} onChange={(e) => updateModelProfile(profile.id, { githubRepoUrl: e.target.value })} placeholder="https://github.com/owner/repository" /></label>
                                </>}
                                <label>Model ID<input value={profile.model || ""} onChange={(e) => updateModelProfile(profile.id, { model: e.target.value })} placeholder="Choose a model or enter its ID" />{profileModels[profile.id]?.length > 0 && <select aria-label={`Available models for ${profile.name || profile.provider}`} value={profile.model || ""} onChange={(e) => updateModelProfile(profile.id, { model: e.target.value })}>{profileModels[profile.id].map((item) => <option key={item.name} value={item.name}>{item.name}{item.parameterSize ? " · " + item.parameterSize : ""}{item.isFree ? " · free" : ""}</option>)}</select>}</label>
                                {(() => { const caps = getProviderCapabilities(profile.provider); return caps && <small className="trust5-provider-capabilities">Trust5 adapter: {profile.protocol === "responses" ? "OpenAI Responses" : caps.protocol}; model list: {caps.models}; auth {caps.auth}; streaming {caps.streaming ? "yes" : "no"}; image support depends on the selected model.{caps.tools && profile.protocol !== "responses" ? " Compatible MCP tool-call format is supported; calls still require your approval." : ""}</small>; })()}
                                {(cloudKeyRequiredProviders.has(profile.provider) || profile.provider === "openai-compatible" || profile.provider === "lm-studio" || profile.provider === "ovhcloud") && <label>API key{profile.provider === "lm-studio" || profile.provider === "openai-compatible" || profile.provider === "ovhcloud" ? " (optional)" : ""}<input type="password" autoComplete="off" value={profile.apiKey || ""} onChange={(e) => updateModelProfile(profile.id, { apiKey: e.target.value })} placeholder={(keys[modelProfileSecretName(profile.provider, profile.id)] || keys[apiKeyNameForProvider(profile.provider)] || profile.apiKey) ? "Saved in Trust5 secure storage · enter to replace" : "Paste API key"} /></label>}
                            </div>
                            <div className="trust5-profile-actions">{(profile.provider === "ollama" || compatibleProviderNames.has(profile.provider) || profile.provider === "lm-studio") && <button type="button" className="secondary" onClick={() => refreshProfileModels(profile)} disabled={busy}>Refresh models</button>}{compatibleProviderNames.has(profile.provider) && <><button type="button" className="secondary" onClick={() => scanOpenApiSpec(profile)} disabled={busy || !profile.openApiSpecUrl?.trim()}>Scan API spec</button><button type="button" className="secondary" onClick={() => discoverGitHubSpecs(profile)} disabled={busy || !profile.githubRepoUrl?.trim()}>Discover GitHub spec</button></>}<button type="button" className="secondary" onClick={() => testModelProfile(profile)} disabled={busy || !profile.model?.trim()}>Test connection</button>{profile.provider === "ollama" && <button type="button" className="danger" onClick={() => uninstallOllamaModel(profile)} disabled={busy || !profile.model?.trim()}>Uninstall model</button>}<span role="status">{profileStatus[profile.id] || (profile.provider === "ollama" ? "Local Ollama connection" : profile.provider === "lm-studio" ? "Local LM Studio connection" : "Credentials stored in Windows DPAPI vault when Companion is paired")}</span></div>
                            {githubCandidates[profile.id] && <div className="trust5-discovery-result" role="status"><strong>Public GitHub repository reviewed: {githubCandidates[profile.id].repoUrl}</strong><span>License: {githubCandidates[profile.id].license} · Last pushed: {githubCandidates[profile.id].updatedAt}</span>{githubCandidates[profile.id].candidates.length ? githubCandidates[profile.id].candidates.map((candidate) => <button key={candidate.downloadUrl} type="button" className="secondary" onClick={() => chooseGitHubSpec(profile, candidate)}>Select spec: {candidate.path}</button>) : <span>No recognized root-level OpenAPI JSON files. Nested repositories are not crawled.</span>}</div>}
                            {discoveredSpecs[profile.id] && <div className="trust5-discovery-result" role="status"><strong>Detected: {discoveredSpecs[profile.id].title}</strong><span>POST {discoveredSpecs[profile.id].protocol === "responses" ? discoveredSpecs[profile.id].responsePath : discoveredSpecs[profile.id].chatPath} · base URL: {discoveredSpecs[profile.id].baseUrl} · GET /models: {discoveredSpecs[profile.id].modelDiscovery ? "documented" : "not found"}</span><button type="button" className="secondary" onClick={() => applyDiscoveredSpec(profile)}>Use endpoint</button></div>}
                        </article>)}
                        <div className="trust5-add-model-row"><select aria-label="Provider for new model connection" value={newProfileProvider} onChange={(e) => setNewProfileProvider(e.target.value)}>{Object.entries(providerPresets).map(([id, preset]) => <option key={id} value={id}>{preset.label}</option>)}</select><button type="button" onClick={addModelProfile}>＋ Add model</button></div>
                        {!modelProfiles.length && <p className="trust5-footnote">Add a model connection, then select its circle to make it active. Delete removes only the saved connection, not a model installed on your computer.</p>}
                    </div>
                    <details className="trust5-legacy-provider-settings"><summary>Advanced provider defaults and connection diagnostics</summary>
                    <label>Provider</label>
                    <select value={settings.provider} onChange={(e) => selectProvider(e.target.value)}>
                        {Object.entries(providerPresets).map(([value, preset]) => <option key={value} value={value}>{preset.label}</option>)}
                    </select>
                    {settings.provider === "arena" && <div className="trust5-arena-card"><div className="trust5-arena-brand"><svg viewBox="0 0 40 40" role="img" aria-label="Arena symbol"><path d="M20 3 37 34H3L20 3Z" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinejoin="round"/><path d="M14 26h12" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round"/></svg><strong>Arena API</strong><span>OPENAI-COMPATIBLE</span></div><p>Trust5 has filled in Arena’s official API endpoint and the <code>arena-auto</code> model. Add only your Arena API key below, then save and test.</p><a href="https://platform.arena.ai/dashboard/keys" target="_blank" rel="noreferrer">Create or copy an Arena API key ↗</a><small>API calls use your Arena workspace balance and are subject to its rate limits. Arena Auto is tuned for coding; you can discover other models or enter an ID below.</small></div>}
                    {settings.provider === "ollama" && <>
                        <label>Ollama server address</label><input value={settings.ollamaBaseUrl} onChange={(e) => update("ollamaBaseUrl", e.target.value)} placeholder="http://localhost:11434" />
                        <div className="trust5-inline"><button type="button" className="secondary" onClick={discoverModels} disabled={busy}>Refresh Ollama models</button><button type="button" className="secondary" onClick={scanLocalModels} disabled={busy}>{busy && localScanStatus.startsWith("Checking") ? "Scanning local models…" : "Auto-detect Ollama + LM Studio"}</button></div>
                        {localScanStatus && <p className="trust5-provider-test-result" role="status">{localScanStatus}</p>}
                        <label>Download a model from the Ollama library</label>
                        <div className="trust5-inline"><input value={pullName} onChange={(e) => setPullName(e.target.value)} placeholder="e.g. qwen2.5:7b" /><button type="button" onClick={downloadModel} disabled={busy || !pullName.trim()}>Download</button></div>
                        {pullStatus && <p className="trust5-progress" role="status">{pullStatus}</p>}
                        {models.length > 0 && <><label>Installed local models</label><select value={settings.model} onChange={(e) => update("model", e.target.value)}>{models.map((m) => <option key={m.name} value={m.name}>{m.name}{m.parameterSize ? " · " + m.parameterSize : ""}</option>)}</select></>}
                        <label>Model name</label><input value={settings.model} onChange={(e) => update("model", e.target.value)} placeholder="gemma4:e4b" />
                    </>}
                    {settings.provider === "lm-studio" && <>
                        <label>LM Studio local server URL</label><input value={settings.openaiBaseUrl} onChange={(e) => updateCompatibleEndpoint("baseUrl", e.target.value)} placeholder="http://127.0.0.1:1234/v1" />
                        <div className="trust5-inline"><button type="button" className="secondary" onClick={discoverModels} disabled={busy}>Discover LM Studio models</button><button type="button" className="secondary" onClick={scanLocalModels} disabled={busy}>Auto-detect local models</button></div>
                        {models.length > 0 && <><label>Available local models</label><select value={settings.openaiModel} onChange={(e) => updateCompatibleEndpoint("model", e.target.value)}>{models.map((m) => <option key={m.name} value={m.name}>{m.name}</option>)}</select></>}
                        <label>Model ID</label><input value={settings.openaiModel} onChange={(e) => updateCompatibleEndpoint("model", e.target.value)} placeholder="Select a loaded model" />
                        {renderApiKeyField("openai_compatible", "LM Studio API key · optional", "Only needed if your local server requires authentication.")}
                        <p className="trust5-footnote">Start LM Studio's local server. Cross-origin access may need to be enabled in LM Studio settings.</p>
                    </>}
                    {compatibleProviderNames.has(settings.provider) && <>
                        <label>{providerPresets[settings.provider]?.label} API base URL</label><input value={settings.openaiBaseUrl} onChange={(e) => updateCompatibleEndpoint("baseUrl", e.target.value)} />
                        <div className="trust5-inline"><button type="button" className="secondary" onClick={discoverModels} disabled={busy}>Fetch models</button><span>{settings.provider === "openrouter" ? "OpenRouter lists free and paid model IDs; check pricing before use." : settings.provider === "lm-studio" ? "Local model IDs from your LM Studio server." : "Model availability depends on your provider account."}</span></div>
                        {models.length > 0 && <><label>Available models</label><select value={settings.openaiModel} onChange={(e) => updateCompatibleEndpoint("model", e.target.value)}>{models.map((m) => <option key={m.name} value={m.name}>{m.name}{m.isFree ? " · free" : ""}</option>)}</select></>}
                        <label>Model ID</label><input value={settings.openaiModel} onChange={(e) => updateCompatibleEndpoint("model", e.target.value)} placeholder={providerPresets[settings.provider]?.model || "Enter model ID"} />
                        {cloudKeyRequiredProviders.has(settings.provider) && renderApiKeyField(activeApiKeyName, (providerPresets[settings.provider]?.label || settings.provider) + " API key", "Stored in the Windows DPAPI vault when Companion is paired; otherwise in this browser profile. API billing and limits are controlled by the provider.")}
                        {settings.provider === "openai-compatible" && renderApiKeyField("openai_compatible", "API key · optional", "Use this only if your custom endpoint requires a key.")}
                    </> }
                    {settings.provider === "zai" && <>
                        <label>Z.ai API base URL</label><input value={settings.zaiBaseUrl} onChange={(e) => update("zaiBaseUrl", e.target.value)} />
                        <label>Z.ai model ID</label><input value={settings.zaiModel} onChange={(e) => update("zaiModel", e.target.value)} placeholder="glm-4.5" />
                        {renderApiKeyField("zai", "Z.ai API key", "Stored in the Windows DPAPI vault when Companion is paired; otherwise in this browser profile. Usage and billing are managed by Z.ai.")}
                    </>}
                    {settings.provider === "anthropic" && <><label>Model name</label><input value={settings.anthropicModel} onChange={(e) => update("anthropicModel", e.target.value)} />{renderApiKeyField("anthropic", "Anthropic API key", "Stored in the Windows DPAPI vault when Companion is paired; otherwise in this browser profile. Usage and billing are managed by Anthropic.")}</>}
                    {settings.provider === "gemini" && <><label>Model name</label><input value={settings.geminiModel} onChange={(e) => update("geminiModel", e.target.value)} />{renderApiKeyField("gemini", "Google Gemini API key", "Stored in the Windows DPAPI vault when Companion is paired; otherwise in this browser profile. Usage and billing are managed by Google.")}</>}
                    <div className="trust5-provider-test"><button type="button" className="secondary" onClick={testSelectedProvider} disabled={busy || !String(activeModel || "").trim()}>Save & test provider</button><span>Runs one short test prompt using the selected model and saved key.</span></div>{providerTestStatus && <p className="trust5-provider-test-result" role="status">{providerTestStatus}</p>}
                    </details>
                </section>
                <section id="failover" className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Automatic provider failover</h2><p>Trust5 can move to a backup when the active provider hits a quota, rate limit or temporary service failure.</p></div></div>
                    <label className="trust5-check"><input type="checkbox" checked={!!settings.autoFailover} onChange={(e) => update("autoFailover", e.target.checked)} /> Enable automatic provider switching</label>
                    <label>Backup providers · add them in the order Trust5 should try</label>
                    <div className="trust5-backup-add">
                        <select value={backupProviderToAdd} onChange={(e) => setBackupProviderToAdd(e.target.value)}>
                            {fallbackProviderNames.filter((name) => !parseFallbackProviders(fallbackProviderText).includes(name)).map((name) => <option key={name} value={name}>{providerPresets[name]?.label || name}</option>)}
                        </select>
                        <button type="button" className="trust5-add-provider" onClick={() => { const current = parseFallbackProviders(fallbackProviderText); if (!current.includes(backupProviderToAdd)) setFallbackProviderText([...current, backupProviderToAdd].join(", ")); }} disabled={parseFallbackProviders(fallbackProviderText).length >= fallbackProviderNames.length || parseFallbackProviders(fallbackProviderText).includes(backupProviderToAdd)} aria-label="Add backup provider">＋ Add</button>
                    </div>
                    <div className="trust5-backup-list">
                        {parseFallbackProviders(fallbackProviderText).map((name, index) => <div className="trust5-backup-item" key={name}><span className="trust5-backup-order">{index + 1}</span><span>{providerPresets[name]?.label || name}</span><button type="button" onClick={() => setFallbackProviderText(parseFallbackProviders(fallbackProviderText).filter((item) => item !== name).join(", "))} aria-label={"Remove " + name}>×</button></div>)}
                        {!parseFallbackProviders(fallbackProviderText).length && <p className="trust5-footnote">No backup providers added yet. Use ＋ Add to build your failover list.</p>}
                    </div>
                    <p className="trust5-footnote">Backup providers use the same supported provider IDs shown above; order sets priority. Trust5 skips backups without the required API key or local model configuration. Availability, free tiers, model support, and pricing are determined by each provider.</p>
                    {settings.provider === "ollama" && <label className="trust5-check"><input type="checkbox" checked={!!settings.allowCloudFallback} onChange={(e) => update("allowCloudFallback", e.target.checked)} /> Allow cloud backups when my local Ollama model fails</label>}
                    {settings.provider === "ollama" && <p className="trust5-footnote">Privacy: this is off by default. When enabled, the conversation being answered can be sent to the selected cloud provider.</p>}
                </section>
                <section id="site-permissions" className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Site permissions</h2><p>Choose where the browser agent may interact. Page reading and clicks remain subject to the existing per-action approval rules.</p></div></div>
                    <label className="trust5-check"><input type="radio" name="site-mode" checked={settings.sitePermissionMode !== "allowlist"} onChange={() => update("sitePermissionMode", "any")} /> Work on any website after I grant Chrome access</label>
                    <label className="trust5-check"><input type="radio" name="site-mode" checked={settings.sitePermissionMode === "allowlist"} onChange={() => update("sitePermissionMode", "allowlist")} /> Only work on websites I allow</label>
                    <p className="trust5-footnote">Chrome site access is now optional and requested one origin at a time. Enter the website address below and grant access. Chrome match patterns do not distinguish ports, so a grant covers that host on all ports. The optional allowlist adds a second Trust5-level restriction.</p>
                    <div className="trust5-inline"><input aria-label="Website address to grant" value={siteAccessDraft} onChange={(event) => setSiteAccessDraft(event.target.value)} placeholder="https://example.com" /><button type="button" className="secondary" onClick={grantCurrentSiteAccess} disabled={busy || !siteAccessDraft.trim()}>＋ Grant website access</button></div>
                    {siteAccessStatus && <p className="trust5-footnote" role="status">{siteAccessStatus}</p>}
                    <div className="trust5-inline"><input aria-label="API or MCP endpoint address" value={endpointAccessDraft} onChange={(event) => setEndpointAccessDraft(event.target.value)} placeholder="https://mcp.example.com or http://127.0.0.1:8000" /><button type="button" className="secondary" onClick={grantEndpointAccess} disabled={busy || !endpointAccessDraft.trim()}>Grant API/MCP endpoint access</button></div>
                    <div className="trust5-inline"><input aria-label="Domain to allow" value={siteDraft} onChange={(event) => setSiteDraft(event.target.value)} placeholder="example.com" onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addAllowedSite(); } }} /><button type="button" onClick={addAllowedSite} disabled={!siteDraft.trim()}>＋ Allow domain</button></div>
                    <div className="trust5-feature-list">{(settings.allowedSites || []).map((site) => <div className="trust5-feature-row" key={site}><strong>{site}</strong><button type="button" className="danger" onClick={() => update("allowedSites", settings.allowedSites.filter((item) => item !== site))}>Remove</button></div>)}{!settings.allowedSites?.length && <p className="trust5-footnote">No domains on your allowlist yet.</p>}</div>
                </section>
                <section id="keys" className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Local companion pairing</h2><p>Model API keys are configured beside each provider and model. This section is only for pairing the optional local companion service.</p></div></div>
                    {keyFields.filter((field) => field.key === "companion_token").map((field) => <div className="trust5-key-row" key={field.key}><div className="trust5-key-label"><strong>{field.key === "openai_compatible" ? (settings.provider === "openai-compatible" ? "Custom compatible API key (optional)" : cloudKeyRequiredProviders.has(settings.provider) ? (providerPresets[settings.provider]?.label || "Provider") + " API key" : "Optional local endpoint key") : field.label}</strong><small>{keys[field.key] ? "A key is saved" : "No key saved"}</small></div><input type="password" autoComplete="off" value={draftKeys[field.key] || ""} onChange={(e) => setDraftKeys((current) => ({ ...current, [field.key]: e.target.value }))} placeholder={keys[field.key] ? "Enter a replacement key" : "Paste API key"} />{keys[field.key] && <button type="button" className="danger" onClick={() => removeKey(field.key)} disabled={busy}>Remove</button>}</div>)}
                </section>
                <section id="companion" className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Windows Companion</h2><p>Pair Trust5 with the local Windows service. Connection checks and Stop All are explicit actions.</p></div></div>
                    <label>Local Companion address</label><input value={settings.companionBaseUrl || DEFAULT_COMPANION_URL} onChange={(event) => update("companionBaseUrl", event.target.value)} placeholder="http://127.0.0.1:43127" />
                    <p className="trust5-footnote">Use the address shown by the Windows Companion app. Start the service before testing. Test connection will request Chrome permission for this local endpoint. Pairing token is managed under Privacy & keys.</p>
                    <div className="trust5-inline"><button type="button" className="secondary" onClick={connectCompanion} disabled={busy}>Test connection</button><button type="button" className="danger" onClick={stopCompanionWork} disabled={busy}>Stop all Companion work</button><button type="button" className="secondary" onClick={scanLocalPc} disabled={busy}>Scan PC / Laptop</button><button type="button" className="secondary" onClick={discoverAgentEngines} disabled={busy}>Discover agent engines</button><button type="button" onClick={runSelfDiagnostics} disabled={busy}>Run self-diagnostics</button></div>
                    <div className="trust5-check-results">
                        <strong>Connect an external AG-UI agent (OpenBot and compatible agents)</strong>
                        <label>Agent endpoint</label><input value={settings.agUiEndpoint || ""} onChange={(event) => update("agUiEndpoint", event.target.value)} placeholder="http://127.0.0.1:3000/agent or https://agent.example.com/agent" />
                        <label>Test prompt</label><textarea value={agUiPrompt} onChange={(event) => setAgUiPrompt(event.target.value)} rows={2} />
                        <div className="trust5-inline"><input type="password" value={agUiTokenDraft} onChange={(event) => setAgUiTokenDraft(event.target.value)} placeholder="Optional AG-UI bearer token" /><button type="button" className="secondary" onClick={saveAgUiToken} disabled={busy || !agUiTokenDraft.trim()}>Save token to DPAPI vault</button><button type="button" className="secondary" onClick={removeAgUiToken} disabled={busy}>Remove saved token</button><button type="button" onClick={runAgUiTest} disabled={busy || !settings.agUiEndpoint?.trim() || !agUiPrompt.trim()}>Run agent test</button></div>
                        <p className="trust5-footnote" role="status">{agUiStatus}</p>
                        {agUiEvents.length > 0 && <div className="trust5-feature-list">{agUiEvents.map((event, index) => <div className="trust5-feature-row" key={event.messageId || event.toolCallId || event.runId || (event.type + "-" + index)}><div><strong>{event.type}</strong><p>{event.delta || event.content || event.message || event.toolCallName || ""}</p></div></div>)}</div>}
                    </div>
                    <p className="trust5-progress" role="status" aria-live="polite">{diagnosticStatus}</p>
                    {agentAdapters.length > 0 && <div className="trust5-feature-list"><strong>Agent adapter catalogue</strong>{agentAdapters.map((agent) => <div className="trust5-feature-row" key={agent.id}><div><strong>{agent.name}</strong><p>{agent.protocol} · {agent.license || "Trust5 native"} · {agent.capabilities.join(", ")}</p></div><a href={agent.repository || "#"} target="_blank" rel="noreferrer">{agent.repository ? "Source" : "Built in"}</a></div>)}</div>}
                    {diagnosticReport && <div className="trust5-check-results"><strong>Diagnostics · {diagnosticReport.status}</strong>{(diagnosticReport.results || []).map((item) => <div className="trust5-check-result" key={item.checkId}><span className={item.status === "healthy" ? "trust5-check-ok" : "trust5-check-warn"}>{item.status === "healthy" ? "✓" : "!"}</span><div><strong>{item.name} · {item.status}</strong><p>{item.detail?.detail || item.detail?.error || "No further detail."}</p></div></div>)}{diagnosticReport.status !== "healthy" && <button type="button" className="secondary" onClick={prepareRepairPlan} disabled={busy}>Prepare repair plan</button>}</div>}
                    {repairPlan.length > 0 && <div className="trust5-feature-list"><strong>Proposed repairs</strong>{repairPlan.map((repair) => <div className="trust5-feature-row" key={repair.id}><div><strong>{repair.title}</strong><p>{repair.description || "No additional description."} · Risk: {repair.risk}{repair.requiresApproval ? " · Approval required" : " · Low-risk action"}</p></div><button type="button" onClick={() => applyPlannedRepair(repair)} disabled={busy}>Review & run</button></div>)}</div>}
                    <div className="trust5-feature-row"><div><strong>Trust5 Updates</strong><label>Update channel</label><select value={settings.updateChannel || "stable"} onChange={(event) => update("updateChannel", event.target.value)}><option value="stable">Stable releases</option><option value="beta">Beta releases</option></select><p>{companionUpdateStatus}</p>{companionUpdate?.updateAvailable && <p>Version {companionUpdate.update.version} · {companionUpdate.update.notes || "Release available"}</p>}</div><div className="trust5-inline"><button type="button" className="secondary" onClick={checkCompanionUpdates} disabled={busy}>Check for updates</button><button type="button" className="secondary" onClick={refreshCompanionUpdateStatus} disabled={busy}>Update status</button><button type="button" onClick={installCompanionUpdate} disabled={busy || !companionUpdate?.updateAvailable}>Update Trust5</button></div></div>
                    <p className="trust5-progress" role="status" aria-live="polite">{companionStatus}</p>
                    {pcScanReport && <div className="trust5-check-results"><div className="trust5-check-result"><span className="trust5-check-ok">✓</span><div><strong>{pcScanReport.computer} · {pcScanReport.platform} {pcScanReport.release}</strong><p>{pcScanReport.cpu.model} · {pcScanReport.cpu.logicalCores} logical cores · {Math.round(pcScanReport.memory.totalBytes / 1073741824)} GB RAM · {Math.round(pcScanReport.memory.freeBytes / 1073741824)} GB free memory · {pcScanReport.storage?.volumes?.length || 0} volumes · {pcScanReport.storage?.physicalDisks?.length || 0} physical disks · {pcScanReport.storage?.storageDevices?.length || 0} health records · {pcScanReport.storage?.gpus?.length || 0} GPUs{pcScanReport.storage?.gpuTelemetry?.length ? " · GPU " + pcScanReport.storage.gpuTelemetry.map(g => g.name + (g.temperatureC != null ? " " + g.temperatureC + "°C" : "") + (g.memoryTotalMiB != null ? " · " + Math.round(g.memoryUsedMiB || 0) + "/" + Math.round(g.memoryTotalMiB) + " MiB VRAM" : "")).join("; ") : ""}{pcScanReport.storage?.eventHealth?.available ? " · System events (7d): " + pcScanReport.storage.eventHealth.critical + " critical / " + pcScanReport.storage.eventHealth.error + " errors" : " · Windows event summary unavailable"}{pcScanReport.storage?.battery?.chargePercent != null ? " · Battery " + pcScanReport.storage.battery.chargePercent + "%" : ""}</p></div></div><details><summary>Full PC scan report</summary><pre>{JSON.stringify(pcScanReport, null, 2)}</pre></details></div>}
                    <div className="trust5-feature-row"><div><strong>Paired network computers (SSH)</strong><p>Only computers you explicitly pair using a configured SSH alias are scanned. SSH key authentication and known-host verification are required.</p><input value={hostAliasDraft} onChange={event => setHostAliasDraft(event.target.value)} placeholder="SSH config alias, e.g. desktop" /></div><div className="trust5-inline"><button type="button" className="secondary" onClick={pairNetworkHost} disabled={busy || !hostAliasDraft.trim()}>Pair SSH computer</button><button type="button" onClick={scanNetworkHosts} disabled={busy || !pairedHosts.length}>Network Scan</button></div></div>
                    <div className="trust5-feature-list">{pairedHosts.map(alias => <div className="trust5-feature-row" key={alias}><strong>{alias}</strong><button type="button" className="danger" onClick={() => unpairNetworkHost(alias)} disabled={busy}>Unpair</button></div>)}{!pairedHosts.length && <p className="trust5-footnote">No SSH computers paired yet.</p>}</div>
                    {networkScanResults.length > 0 && <div className="trust5-check-results">{networkScanResults.map(host => <div className="trust5-check-result" key={host.alias}><span className={host.status === "online" ? "trust5-check-ok" : "trust5-check-warn"}>{host.status === "online" ? "✓" : "!"}</span><div><strong>{host.alias} · {host.status}</strong><p>{host.computer || host.error || "No additional information returned."}{host.os ? " · " + host.os : ""}{host.cpu ? " · " + host.cpu : ""}</p><details><summary>Full inventory</summary><pre>{JSON.stringify(host, null, 2)}</pre></details></div></div>)}</div>}
                    <p className="trust5-footnote">Network Scan does not sweep the LAN. It connects only to the SSH aliases you pair here, using strict host-key checking and non-interactive key authentication.</p>
                </section>
                <section id="projects" className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Project intelligence</h2><p>Keep project goals, decisions, notes, tasks and handovers in the Windows Companion so they can be shared across Trust5 agents and sessions.</p></div></div>
                    <div className="trust5-grid"><div><label>Project name</label><input value={projectName} onChange={(event) => setProjectName(event.target.value)} placeholder="e.g. Trust5 development" /></div><div><label>Project goal</label><input value={projectGoal} onChange={(event) => setProjectGoal(event.target.value)} placeholder="What are we trying to achieve?" /></div></div>
                    <div className="trust5-inline"><button type="button" onClick={createProject} disabled={busy || !projectName.trim()}>Create project</button><button type="button" className="secondary" onClick={refreshProjects} disabled={busy}>Refresh projects</button></div>
                    <p className="trust5-footnote" role="status">{projectStatus}</p>
                    <div className="trust5-feature-list">{projects.map((project) => <div className="trust5-feature-row" key={project.id}><div><strong>{project.name}</strong><p>{project.goal || "No goal recorded."} · {project.eventCount || 0} history item(s) · {project.status}</p></div><button type="button" className="secondary" onClick={() => openProject(project.id)} disabled={busy}>Open</button></div>)}{!projects.length && <p className="trust5-footnote">No projects loaded yet. Select Refresh projects to read the Companion workspace.</p>}</div>
                    {selectedProject && <div className="trust5-check-results"><strong>{selectedProject.name}</strong><p>{selectedProject.goal}</p><div className="trust5-grid"><div><label>History type</label><select value={projectEventType} onChange={(event) => setProjectEventType(event.target.value)}><option value="note">Note</option><option value="decision">Decision</option><option value="task">Task</option><option value="artifact">Artifact</option><option value="handoff">Agent handover</option><option value="observation">Observation</option></select></div><div><label>Add to project history</label><textarea value={projectEventText} onChange={(event) => setProjectEventText(event.target.value)} rows={3} placeholder="Record a decision, task result, important context or handover…" /></div></div><button type="button" onClick={saveProjectEvent} disabled={busy || !projectEventText.trim()}>Save project history</button><div className="trust5-feature-list">{(selectedProject.events || []).slice().reverse().map((event) => <div className="trust5-feature-row" key={event.id}><div><strong>{event.type} · {new Date(event.createdAt).toLocaleString()}</strong><p>{event.content}</p></div></div>)}</div></div>}
                </section>
                <section id="generation" className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Generation</h2><p>Control response length and creativity.</p></div></div>
                    <div className="trust5-grid"><div><label>Temperature · {settings.temperature}</label><input type="range" min="0" max="2" step="0.1" value={settings.temperature} onChange={(e) => update("temperature", Number(e.target.value))} /></div><div><label>Maximum output tokens</label><input type="number" min="256" max="32768" step="256" value={settings.maxTokens} onChange={(e) => update("maxTokens", Number(e.target.value))} /></div></div>
                    <div className="trust5-voice-options">
                        <label className="trust5-check"><input type="checkbox" checked={!!settings.voiceOutput} onChange={(e) => update("voiceOutput", e.target.checked)} /> Speak Trust5 responses aloud</label>
                        <label className="trust5-check"><input type="checkbox" checked={!!settings.handsFree} onChange={(e) => update("handsFree", e.target.checked)} /> Enable continuous listening after I press the microphone</label>
                        <label className="trust5-check"><input type="checkbox" checked={!!settings.liveVoiceEnabled} onChange={(e) => update("liveVoiceEnabled", e.target.checked)} /> Enable GPT-Live natural speech-to-speech</label>
                        <label>Local companion API URL</label><input type="url" value={settings.companionBaseUrl} onChange={(e) => update("companionBaseUrl", e.target.value)} placeholder="http://127.0.0.1:3216" />
                        <p className="trust5-footnote">Pair using the companion token below. The companion accepts loopback URLs only and needs a local Ollama model configured to execute queued text tasks.</p>
                        <label>Live voice session server URL</label><input type="url" value={settings.liveVoiceSessionUrl} onChange={(e) => update("liveVoiceSessionUrl", e.target.value)} placeholder="http://127.0.0.1:3215/api/session" />
                        <p className="trust5-footnote">Live voice is optional and uses OpenAI API billing. Run the separate local session server; keep your permanent API key on that server, not in this extension.</p>
                        <label>Speech provider</label><select value={settings.voiceProvider} onChange={(e) => update("voiceProvider", e.target.value)}><option value="browser">Browser voice · built in</option><option value="openai">OpenAI TTS · API usage billed</option><option value="elevenlabs">ElevenLabs · API usage billed</option></select>
                        {settings.voiceProvider === "openai" && settings.provider !== "openai" && renderApiKeyField("openai", "OpenAI API key for speech", "Chat and speech can share this key; save it here if you are using a different chat provider.")}
                        {settings.voiceProvider === "elevenlabs" && renderApiKeyField("elevenlabs", "ElevenLabs API key", "Saved locally. Usage and billing are managed by ElevenLabs.")}
                        {settings.voiceProvider === "browser" && <><label>Spoken response voice</label><select value={settings.voiceName} onChange={(e) => update("voiceName", e.target.value)}><option value="">Browser default (English UK preferred)</option>{voiceOptions.map((voice) => <option key={voice.voiceURI} value={voice.name}>{voice.name} · {voice.lang}{voice.default ? " · default" : ""}</option>)}</select></>}
                        {settings.voiceProvider === "openai" && <><label>OpenAI TTS voice</label><select value={settings.openAiVoice} onChange={(e) => update("openAiVoice", e.target.value)}>{["alloy", "ash", "coral", "echo", "fable", "onyx", "nova", "sage", "shimmer"].map((voice) => <option key={voice} value={voice}>{voice}</option>)}</select><p className="trust5-footnote">Uses the OpenAI API key stored above. Audio generation is billed separately from chat.</p></>}
                        {settings.voiceProvider === "elevenlabs" && <><label>ElevenLabs Voice ID</label><input value={settings.elevenLabsVoiceId} onChange={(e) => update("elevenLabsVoiceId", e.target.value)} placeholder="Paste a voice ID from your ElevenLabs account" /><p className="trust5-footnote">Add your ElevenLabs API key above. Voice generation is billed by ElevenLabs; Trust5 stores the key in the Windows DPAPI vault when paired with Companion, or legacy browser storage otherwise.</p></>}
                        <div className="trust5-inline"><button type="button" className="secondary" onClick={testVoiceOutput} disabled={busy}>Test voice</button><button type="button" className="secondary" onClick={cancelSpeech}>Stop voice test</button><span>{voiceTestStatus}</span></div>
                        <div className="trust5-grid"><div><label>Speech speed · {settings.voiceRate}×</label><input type="range" min="0.7" max="1.5" step="0.05" value={settings.voiceRate} onChange={(e) => update("voiceRate", Number(e.target.value))} /></div><div><label>Speech volume · {Math.round(settings.voiceVolume * 100)}%</label><input type="range" min="0" max="1" step="0.05" value={settings.voiceVolume} onChange={(e) => update("voiceVolume", Number(e.target.value))} /></div></div>
                    </div>
                    <label>System instructions</label><textarea rows="4" value={settings.systemPrompt} onChange={(e) => update("systemPrompt", e.target.value)} />
                </section>
                <section id="memory" className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Trust5 Memory</h2><p>Inspect, edit, and delete notes stored in this browser profile. Notes are only added when you save them.</p></div><span className="trust5-badge">{memoryItems.length} saved</span></div>
                    <label>Note title</label><input value={memoryLabel} onChange={(e) => setMemoryLabel(e.target.value)} maxLength={120} placeholder="e.g. Preferred writing style" />
                    <label>Memory note</label><textarea rows="4" maxLength={6000} value={memoryContent} onChange={(e) => setMemoryContent(e.target.value)} placeholder="Write a fact or preference you want Trust5 to remember." />
                    <div className="trust5-inline"><button type="button" className="primary" onClick={saveMemory} disabled={!memoryContent.trim()}>{editingMemoryId ? "Update note" : "Save note"}</button>{editingMemoryId && <button type="button" className="secondary" onClick={() => { setEditingMemoryId(""); setMemoryLabel(""); setMemoryContent(""); }}>Cancel edit</button>}</div>
                    <div className="trust5-memory-list">{memoryItems.map((item) => <article className="trust5-memory-item" key={item.id}><div><strong>{item.label}</strong><small>{new Date(item.updatedAt || item.createdAt).toLocaleString()}</small></div><p>{item.content}</p><div className="trust5-inline"><button type="button" className="secondary" onClick={() => { setEditingMemoryId(item.id); setMemoryLabel(item.label); setMemoryContent(item.content); }}>Edit</button><button type="button" className="danger" onClick={() => removeMemory(item.id)}>Delete</button></div></article>)}{!memoryItems.length && <p className="trust5-footnote">No saved notes yet. Trust5 does not automatically add conversation content to memory.</p>}</div>
                    <label className="trust5-check"><input type="checkbox" checked={!!settings.memoryEnabled} onChange={(e) => update("memoryEnabled", e.target.checked)} /> Allow relevant saved notes to inform answers</label>
                    <p className="trust5-footnote">Memory is stored locally in your browser's IndexedDB. When enabled, matching notes may be included in the prompt sent to your selected AI provider.</p>
                </section>
                <section id="growth" className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Trust5 Growth journal</h2><p>A private, local view of your activity and the skills and workflows you chose to save.</p></div></div>
                    <label className="trust5-check"><input type="checkbox" checked={!!settings.growthInsightsEnabled} onChange={(event) => update("growthInsightsEnabled", event.target.checked)} /> Enable local growth insights</label>
                    <p className="trust5-footnote">Opt-in only. Trust5 counts dates and messages already stored in this browser profile; it does not send chat history anywhere, infer emotions or create skills automatically. Save settings to apply the choice.</p>
                    {settings.growthInsightsEnabled && <><div className="trust5-inline"><button type="button" className="secondary" onClick={refreshGrowthInsights}>Refresh local activity</button><span>Activity dates are available for new messages saved after this update.</span></div>{growthSummary && <><div className="trust5-growth-stats"><div><strong>{growthSummary.sessionCount}</strong><span>saved chat threads</span></div><div><strong>{growthSummary.userMessageCount}</strong><span>user messages</span></div><div><strong>{growthSummary.activeDayCount}</strong><span>active days · last year</span></div><div><strong>{growthSummary.streakDays}</strong><span>day activity streak</span></div><div><strong>{growthSkills.length}</strong><span>saved skills</span></div><div><strong>{growthWorkflows.length}</strong><span>saved workflows</span></div></div><div className="trust5-growth-calendar" role="img" aria-label="Daily chat activity over the last year">{growthSummary.cells.map((cell) => <span key={cell.date} className={cell.active ? "active" : ""} title={cell.date + (cell.active ? " · active" : " · no dated message")} />)}</div><div className="trust5-growth-journal"><strong>Your saved growth</strong>{[...growthSkills.map((item) => ({ ...item, kind: "Skill" })), ...growthWorkflows.map((item) => ({ ...item, kind: "Workflow" }))].sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""))).slice(0, 12).map((item) => <div key={item.kind + item.id}><span>{item.kind}</span><strong>{item.name}</strong><small>{item.updatedAt ? new Date(item.updatedAt).toLocaleDateString() : "Saved locally"}</small></div>)}{growthSkills.length + growthWorkflows.length === 0 && <p className="trust5-footnote">Save a skill or workflow to start your journal. Trust5 will never add one without your action.</p>}</div></>}</>}
                </section>
                <section id="workflows" className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Reusable workflows</h2><p>Save repeatable, step-by-step prompt playbooks. Trust5 never executes a workflow until you choose it in chat and send the prepared prompt.</p></div><span className="trust5-badge">{workflows.length} saved</span></div>
                    <label>Workflow name</label><input value={workflowName} maxLength={80} onChange={(e) => setWorkflowName(e.target.value)} placeholder="e.g. Research a topic" />
                    <label>Instructions and steps</label><textarea rows="5" maxLength={6000} value={workflowInstructions} onChange={(e) => setWorkflowInstructions(e.target.value)} placeholder={"1. Summarise the request.\n2. Compare key options.\n3. Give a concise recommendation with caveats."} />
                    <p className="trust5-footnote">Use numbered steps for a playbook. The workflow is a prompt template, not an autonomous browser action or background agent.</p>
                    <div className="trust5-inline"><button type="button" onClick={saveWorkflow} disabled={!workflowName.trim() || !workflowInstructions.trim()}>{editingWorkflowId ? "Update workflow" : "Save workflow"}</button>{editingWorkflowId && <button type="button" className="secondary" onClick={() => { setEditingWorkflowId(""); setWorkflowName(""); setWorkflowInstructions(""); }}>Cancel</button>}</div>
                    <div className="trust5-feature-list">{workflows.map((item) => <div className="trust5-feature-row" key={item.id}><div><strong>{item.name}</strong><p>{item.instructions}</p></div><button type="button" className="secondary" onClick={() => { setEditingWorkflowId(item.id); setWorkflowName(item.name); setWorkflowInstructions(item.instructions); }}>Edit</button><button type="button" className="danger" onClick={() => removeWorkflow(item.id)}>Delete</button></div>)}{!workflows.length && <p className="trust5-footnote">No workflows saved yet.</p>}</div>
                </section>
                <section id="skills" className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Custom assistant profiles</h2><p>Create local named agents with role instructions, then select one for a chat turn. They do not get separate tools or elevated permissions.</p></div><span className="trust5-badge">{userAgents.length} saved</span></div>
                    <label>Profile name</label><input value={agentName} maxLength={80} onChange={(event) => setAgentName(event.target.value)} placeholder="e.g. Study coach" />
                    <label>Description</label><input value={agentDescription} maxLength={240} onChange={(event) => setAgentDescription(event.target.value)} placeholder="Shown in the assistant role picker" />
                    <label>Role instructions</label><textarea rows="4" maxLength={8000} value={agentInstructions} onChange={(event) => setAgentInstructions(event.target.value)} placeholder="Describe the assistant's focus, response style, and useful checks." />
                    <p className="trust5-footnote">Instructions are treated as user guidance only. They cannot grant tool access, approve actions, or override Trust5 safety rules.</p>
                    <button type="button" onClick={saveUserAgent} disabled={!agentName.trim() || !agentInstructions.trim()}>＋ Save assistant profile</button>
                    <div className="trust5-feature-list">{userAgents.map((agent) => <div className="trust5-feature-row" key={agent.id}><div><strong>{agent.name}</strong><p>{agent.description || agent.instructions}</p></div><button type="button" className="danger" onClick={() => removeUserAgent(agent.id)}>Delete</button></div>)}{!userAgents.length && <p className="trust5-footnote">No custom assistant profiles yet.</p>}</div>
                    <hr className="trust5-section-divider" />
                    <div className="trust5-section-heading"><div><h2>Reusable assistant skills</h2><p>Create reviewed instruction packs. Skills are only used when you explicitly select one in chat; they cannot grant extra tool permissions.</p></div><span className="trust5-badge">{userSkills.length} saved</span></div>
                    <label>Skill name</label><input value={skillName} maxLength={80} onChange={(event) => setSkillName(event.target.value)} placeholder="e.g. Compare product specifications" />
                    <label>Short description</label><input value={skillDescription} maxLength={240} onChange={(event) => setSkillDescription(event.target.value)} placeholder="Shown in the chat skill picker" />
                    <label>Skill instructions</label><textarea rows="5" maxLength={6000} value={skillInstructions} onChange={(event) => setSkillInstructions(event.target.value)} placeholder="Explain the approach, output format, and checks to follow." />
                    <button type="button" onClick={saveUserSkill} disabled={!skillName.trim() || !skillInstructions.trim()}>＋ Save skill</button>
                    <div className="trust5-feature-list">{userSkills.map((skill) => <div className="trust5-feature-row" key={skill.id}><div><strong>{skill.name}</strong><p>{skill.description || skill.instructions}</p></div><button type="button" className="danger" onClick={() => removeUserSkill(skill.id)}>Delete</button></div>)}{!userSkills.length && <p className="trust5-footnote">No skills saved. Skills are user-authored and do not execute actions by themselves.</p>}</div>
                </section>
                <section id="reminders" className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Scheduled reminders</h2><p>Schedule a notification to remind you to run a saved workflow. No prompts are sent and no work happens in the background.</p></div><span className="trust5-badge">{reminders.length} active</span></div>
                    <label>Reminder title</label><input value={reminderTitle} maxLength={100} onChange={(e) => setReminderTitle(e.target.value)} placeholder="e.g. Weekly project review" />
                    <label>Workflow to review · optional</label><select value={reminderWorkflowId} onChange={(e) => setReminderWorkflowId(e.target.value)}><option value="">Reminder only</option>{workflows.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
                    <div className="trust5-grid"><div><label>First reminder · your local time</label><input type="datetime-local" value={reminderWhen} onChange={(e) => setReminderWhen(e.target.value)} /></div><div><label>Repeat</label><select value={reminderRepeat} onChange={(e) => setReminderRepeat(e.target.value)}><option value="once">Once</option><option value="daily">Daily</option><option value="weekly">Weekly</option></select></div></div>
                    <div className="trust5-inline"><button type="button" onClick={createReminder} disabled={!reminderTitle.trim()}>＋ Schedule reminder</button></div>
                    <div className="trust5-feature-list">{reminders.map((item) => <div className="trust5-feature-row" key={item.id}><div><strong>{item.title}</strong><p>{new Date(item.when).toLocaleString()} · {item.repeat === "once" ? "once" : item.repeat} · {workflows.find((wf) => wf.id === item.workflowId)?.name || "reminder only"}</p></div><button type="button" className="danger" onClick={() => removeReminder(item.id)}>Remove</button></div>)}{!reminders.length && <p className="trust5-footnote">No scheduled reminders.</p>}</div>
                </section>
                <section id="mcp" className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>MCP tool servers</h2><p>Connect to Streamable HTTP MCP servers. Connections are manual; Trust5 never auto-selects or auto-runs a remote tool.</p></div><span className="trust5-badge">{mcpServers.length} saved</span></div>
                    <div className="trust5-security-notice"><strong>Remote tools can change data.</strong> Only connect to servers you trust. Tokens are stored in the extension's encrypted API-key vault. Every model-requested call pauses for your approval and shows the exact server, tool, and arguments. After approval, the tool result is returned to the selected AI provider; manual runs in Settings stay on this page.</div>
                    <label>Server name</label><input value={mcpName} maxLength={80} onChange={(e) => setMcpName(e.target.value)} placeholder="My trusted MCP server" />
                    <label>Streamable HTTP endpoint</label><input type="url" value={mcpUrl} onChange={(e) => setMcpUrl(e.target.value)} placeholder="https://mcp.example.com/mcp" />
                    <label>Bearer token · optional</label><input type="password" autoComplete="off" value={mcpToken} onChange={(e) => setMcpToken(e.target.value)} placeholder="Stored encrypted on this device" />
                    <p className="trust5-footnote">HTTPS is required. HTTP is allowed only for localhost/loopback servers. The MCP server must allow requests from this Chrome extension origin. Trust5 supports Streamable HTTP with Bearer authentication. Optional model-requested tools currently require an OpenAI-compatible API; every invocation still requires your approval in the chat panel.</p>
                    <button type="button" onClick={saveMcpServer} disabled={!mcpName.trim() || !mcpUrl.trim()}>＋ Save MCP server</button>
                    {mcpStatus && <p className="trust5-provider-test-result" role="status">{mcpStatus}</p>}
                    <div className="trust5-mcp-list">{mcpServers.map((server) => <article className="trust5-mcp-server" key={server.id}>
                        <div className="trust5-mcp-server-heading"><div><strong>{server.name}</strong><small>{server.url} · Streamable HTTP · {mcpTokens[server.id] ? "Bearer credential saved" : "No credential"}</small></div><div className="trust5-inline"><button type="button" className="secondary" onClick={() => connectMcpServer(server)} disabled={!!mcpBusyId}>{mcpBusyId === server.id ? "Connecting…" : "Connect & list tools"}</button><button type="button" className="danger" onClick={() => removeMcpServer(server.id)} disabled={!!mcpBusyId}>Remove</button></div></div>
                        <label className="trust5-check trust5-mcp-model-toggle"><input type="checkbox" checked={!!server.allowModelUse} onChange={(event) => toggleMcpModelUse(server.id, event.target.checked)} /> Allow the assistant model to request this server's tools in chat · each call still pauses for your approval</label>
                        {(mcpToolLists[server.id] || []).map((tool) => { const toolKey = server.id + ":" + tool.name; return <div className="trust5-mcp-tool" key={toolKey}><strong>{tool.name}</strong><p>{tool.description || "No description provided by server."}</p><details><summary>Input schema</summary><pre>{JSON.stringify(tool.inputSchema, null, 2)}</pre></details><label>Arguments · JSON object</label><textarea rows="3" value={mcpToolArgs[toolKey] ?? "{}"} onChange={(e) => setMcpToolArgs((current) => ({ ...current, [toolKey]: e.target.value }))} aria-label={tool.name + " arguments as JSON"} /><button type="button" className="secondary" onClick={() => runMcpTool(server, tool)} disabled={!!mcpBusyId}>{mcpBusyId === toolKey ? "Running…" : "Review & run tool"}</button>{mcpToolResults[toolKey] && <details className="trust5-mcp-result" open><summary>Tool result · inspect before use</summary><pre>{mcpToolResults[toolKey]}</pre></details>}</div>; })}
                        {mcpToolLists[server.id] && !mcpToolLists[server.id].length && <p className="trust5-footnote">Connected successfully. This server did not expose any tools.</p>}
                    </article>)}{!mcpServers.length && <p className="trust5-footnote">No MCP servers saved. Add an endpoint only if you control or explicitly trust it.</p>}</div>
                </section>
                <section id="extras" className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Saved prompts</h2><p>Reusable prompt snippets stay on this device. Save them here; insert them into chat when needed.</p></div></div>
                    <div className="trust5-grid"><div><label htmlFor="saved-prompt-name">Prompt name</label><input id="saved-prompt-name" value={promptName} maxLength={80} onChange={(event) => setPromptName(event.target.value)} placeholder="e.g. Summarise this page" /></div><div><label htmlFor="saved-prompt-text">Prompt text</label><textarea id="saved-prompt-text" value={promptText} maxLength={4000} onChange={(event) => setPromptText(event.target.value)} placeholder="What should Trust5 do?" rows="2" /></div></div>
                    <button type="button" onClick={savePrompt} disabled={!promptName.trim() || !promptText.trim()}>＋ Save prompt</button>
                    <div className="trust5-feature-list">{savedPrompts.map((item) => <div className="trust5-feature-row" key={item.id}><div><strong>{item.name}</strong><p>{item.prompt}</p></div><button type="button" className="danger" onClick={() => deletePrompt(item.id)} aria-label={`Delete ${item.name}`}>Remove</button></div>)}{!savedPrompts.length && <p className="trust5-footnote">No saved prompts yet.</p>}</div>
                </section>
                <section id="history" className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Chat history & data</h2><p>Chat transcripts are stored in this Chrome profile and are not synced by Trust5.</p></div></div>
                    <div className="trust5-feature-row"><div><strong>{historyCount} saved chat {historyCount === 1 ? "thread" : "threads"}</strong><p>Search, export, or prune local conversations. Messages and user-attached images stay in this Chrome profile unless you export them.</p></div><button type="button" className="danger" onClick={clearChatHistory} disabled={!historyCount}>Clear history</button></div>
                    <div className="trust5-history-tools"><label htmlFor="trust5-history-search">Search conversations</label><div className="trust5-inline"><input id="trust5-history-search" value={historyQuery} onChange={(event) => setHistoryQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") searchChatHistory(); }} placeholder="Search your local chat text" /><button type="button" className="secondary" onClick={searchChatHistory}>Search</button><button type="button" className="secondary" onClick={() => exportChatHistory()} disabled={!historyCount}>Export all JSON</button></div>
                        {historyResults.length > 0 && <div className="trust5-feature-list">{historyResults.map((chat) => <article className="trust5-history-result" key={chat.key}><div><strong>{chat.title}</strong><p>{chat.snippet}</p><small>{chat.messageCount} messages{chat.updatedAt ? " · " + new Date(chat.updatedAt).toLocaleString() : " · legacy/undated"}</small></div><button type="button" className="secondary" onClick={() => exportChatHistory(chat.key)}>Export</button></article>)}</div>}
                        {historyQuery && historyResults.length === 0 && <p className="trust5-footnote">No matching conversations yet. Press Search to check local history.</p>}
                    </div>
                    <div className="trust5-history-retention"><div><label htmlFor="trust5-chat-retention">Retention period</label><select id="trust5-chat-retention" value={settings.chatRetentionDays} onChange={(event) => update("chatRetentionDays", Number(event.target.value))}><option value={0}>Keep until I delete them</option><option value={30}>30 days</option><option value={90}>90 days</option><option value={180}>180 days</option><option value={365}>365 days</option></select><p className="trust5-footnote">Retention is manual: it only deletes when you press Prune old chats. Chats without timestamps are preserved.</p></div><button type="button" className="secondary" onClick={pruneChatHistory} disabled={!settings.chatRetentionDays}>Prune old chats now</button></div>
                </section>
                <section id="smart-checks" className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Smart checks</h2><p>Check setup and local model availability without sending a chat prompt to a cloud provider.</p></div></div>
                    <button type="button" className="secondary" onClick={runSmartChecks}>Run setup checks</button>
                    {smartCheckResults.length > 0 && <div className="trust5-check-results" role="status">{smartCheckResults.map((result) => <div className="trust5-check-result" key={result.label}><span className={result.ok ? "trust5-check-ok" : "trust5-check-warn"}>{result.ok ? "✓" : "!"}</span><div><strong>{result.label}</strong><p>{result.detail}</p></div></div>)}</div>}
                </section>
                <section className="trust5-card" aria-labelledby="coming-next-title">
                    <div className="trust5-section-heading"><div><h2 id="coming-next-title">Designed for your control</h2><p>Trust5 keeps external actions explicit and inspectable.</p></div></div>
                    <div className="trust5-capability-grid"><div><span>Manual by default</span><strong>Review before sending</strong><p>Saved workflows are prompt templates and reminders ask you to review them. Nothing runs unattended.</p></div><div><span>Tool safety</span><strong>Explicit MCP calls</strong><p>Connected server tools are listed for inspection and require a per-call confirmation with the exact JSON arguments.</p></div></div>
                </section>
                <div className="trust5-savebar"><span role="status">{status}</span><button type="button" onClick={save} disabled={busy}>{busy ? "Please wait…" : "Save settings"}</button></div>
                <p className="trust5-footnote">Provider availability, context length and file limits depend on the model and service. Local models keep inference on your machine; external providers receive the prompts you send them.</p>
            </main>
        </div>
    );
}
