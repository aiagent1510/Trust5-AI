import React, { useEffect, useRef, useState } from "react";
import "./Options.css";
import "./FreeApiDirectory.css";
import storageManager from "../services/storage/storageManager";
import { StorageCategoryEnum as C } from "../services/storage/enums";
import profileBackupUtils from "../services/storage/profileBackupUtils.cjs";
const { createProfileBackup, prepareProfileRestore, applyProfileRestore } = profileBackupUtils;
import { listOllamaModels, listCompatibleModels, pullOllamaModel, deleteOllamaModel, chatCompletion, getProviderSettings } from "../services/ai/providerRouter";
import { speak as speakVoice, cancelSpeech } from "../services/voice/voiceManager";
import { listMemories, addMemory, updateMemory, deleteMemory } from "../services/memory/memoryStore";
import { listScheduledReminders, listScheduledRoutineRuns, saveScheduledReminder, deleteScheduledReminder } from "../services/work/reminderScheduler";
import { listMcpTools, callMcpTool, clearMcpSession, validateMcpUrl } from "../services/work/mcpClient";
import { buildGrowthSummary } from "../services/work/growthInsights.cjs";
import openApiDiscovery from "../services/ai/openApiDiscovery.cjs";
import providerCapabilities from "../services/ai/providerCapabilities.cjs";
import githubApiDiscovery from "../services/ai/githubApiDiscovery.cjs";
import providerOriginPermission from "../services/ai/providerOriginPermission.cjs";
import releaseFeed from "../services/updates/releaseFeed.cjs";
import downloadVerifier from "../services/updates/downloadVerifier.cjs";
import freeApiDirectory from "../services/ai/freeApiDirectory.cjs";
import providerEndpoint from "../services/ai/providerEndpoint.cjs";
import modelCapabilityTest from "../services/ai/modelCapabilityTest.cjs";
import modelIntelligence from "../services/ai/modelIntelligence.cjs";
const { safeHttpUrl, readResponseTextLimited, discoverOpenAiCompatibleApi } = openApiDiscovery;
const { getProviderCapabilities, getProvidersByFamily, getKeyRequiredProviders } = providerCapabilities;
const { parsePublicGitHubRepoUrl, findOpenApiSpecCandidates } = githubApiDiscovery;
const { requestProviderOriginPermission, requestProviderOriginsPermission } = providerOriginPermission;
const { API_URL: TRUST5_RELEASES_API, selectRelease, getReleaseAsset, isUpdateAvailable } = releaseFeed;
const { fetchVerifiedAsset } = downloadVerifier;
const { testModelCapabilities } = modelCapabilityTest;
const { classifyTaskIntent, rankModelCandidates } = modelIntelligence;
const { DEFAULT_FREE_API_SOURCE, fetchFreeApiDirectory } = freeApiDirectory;
const { resolveProviderEndpoint } = providerEndpoint;
import { summarizeChatHistory, getChatKeysOlderThan } from "../services/work/chatHistory.cjs";
import { extractDocumentFile } from "../services/files/documentIngestion";
import { createProject, listProjects, updateProject, deleteProject, addProjectFile, listProjectFiles, deleteProjectFile, getActiveProjectId, setActiveProjectId } from "../services/projects/projectStore";
import { getGoal, setGoal } from "../services/goal/goalStore";
import { getCompanionProfileSnapshot, putCompanionProfileSnapshot, requestCompanionHostPermission, getCompanionHealth, getCompanionDiagnostics, savePlatformProfileBackup, loadPlatformProfileBackup, requestCompanionUpdate } from "../services/work/companionClient";
import profileSyncCrypto from "../services/storage/profileSync.cjs";
const { encryptProfileSnapshot, decryptProfileSnapshot } = profileSyncCrypto;

const defaults = {
    provider: "ollama",
    autoFailover: false,
    autoModelRouting: false,
    profileSyncEnabled: false,
    profileSyncUpdatedAt: "",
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
    updateChannel: "stable",
    updateChecksEnabled: false,
    chatRetentionDays: 0,
    companionBaseUrl: "http://127.0.0.1:3216",
    companionApiMode: "legacy",
    sitePermissionMode: "any",
    allowedSites: []
};

const providerPresets = {
    ollama: { label: "Ollama · local", baseUrl: "http://127.0.0.1:11434", model: "gemma4:e4b", kind: "local", summary: "Local/self-hosted" },
    lmstudio: { label: "LM Studio · local", baseUrl: "http://127.0.0.1:1234/v1", model: "", kind: "local", summary: "Local/self-hosted" },
    openai: { label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", summary: "https://api.openai.com/v1" },
    anthropic: { label: "Anthropic Claude", model: "claude-3-7-sonnet-20250219", summary: "Official provider endpoint" },
    gemini: { label: "Google Gemini", model: "gemini-2.5-flash", summary: "Official provider endpoint" },
    zai: { label: "Z.ai · GLM", baseUrl: "https://api.z.ai/api/paas/v4", model: "glm-4.5", summary: "https://api.z.ai/api/paas/v4" },
    openrouter: { label: "OpenRouter · cloud/free models", baseUrl: "https://openrouter.ai/api/v1", model: "openrouter/free", summary: "https://openrouter.ai/api/v1" },
    groq: { label: "Groq · cloud", baseUrl: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile", summary: "https://api.groq.com/openai/v1" },
    deepseek: { label: "DeepSeek · cloud", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", summary: "https://api.deepseek.com/v1" },
    mistral: { label: "Mistral AI · cloud", baseUrl: "https://api.mistral.ai/v1", model: "mistral-small-latest", summary: "https://api.mistral.ai/v1" },
    xai: { label: "xAI · Grok", baseUrl: "https://api.x.ai/v1", model: "grok-3-mini", summary: "https://api.x.ai/v1" },
    together: { label: "Together AI · cloud", baseUrl: "https://api.together.xyz/v1", model: "meta-llama/Llama-3.3-70B-Instruct-Turbo", summary: "https://api.together.xyz/v1" },
    fireworks: { label: "Fireworks AI · cloud", baseUrl: "https://api.fireworks.ai/inference/v1", model: "accounts/fireworks/models/llama-v3p3-70b-instruct", summary: "https://api.fireworks.ai/inference/v1" },
    cerebras: { label: "Cerebras · cloud", baseUrl: "https://api.cerebras.ai/v1", model: "llama-3.3-70b", summary: "https://api.cerebras.ai/v1" },
    perplexity: { label: "Perplexity · cloud/search", baseUrl: "https://api.perplexity.ai", model: "sonar", summary: "https://api.perplexity.ai" },
    arena: { label: "Arena API", baseUrl: "https://api.arena.ai/v1", model: "arena-auto", summary: "https://api.arena.ai/v1" },
    opencode: { label: "OpenCode Zen", baseUrl: "https://opencode.ai/zen/v1", model: "", summary: "https://opencode.ai/zen/v1" },
    ovhcloud: { label: "OVHcloud AI Endpoints", baseUrl: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1", model: "qwen3-vl-30b-a3b", summary: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1" },
    huggingface: { label: "Hugging Face Inference · cloud", baseUrl: "https://router.huggingface.co/v1", model: "", summary: "https://router.huggingface.co/v1" },
    "openai-compatible": { label: "Custom OpenAI-compatible", baseUrl: "https://api.openai.com/v1", model: "", summary: "Custom OpenAI-compatible endpoint" },
};
const compatibleEndpointDefaults = Object.fromEntries(Object.entries(providerPresets).filter(([key, preset]) => preset.baseUrl && !["ollama", "zai"].includes(key)).map(([key, preset]) => [key, { baseUrl: preset.baseUrl, model: preset.model || "" }]));
defaults.compatibleEndpoints = compatibleEndpointDefaults;
const fallbackProviderNames = Object.keys(providerPresets);
const cloudKeyRequiredProviders = new Set(getKeyRequiredProviders());
const compatibleProviderNames = new Set(getProvidersByFamily("openai-compatible").filter((provider) => provider !== "lmstudio"));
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
    { key: "huggingface", label: "Hugging Face API token" },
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
    const [settingsLoaded, setSettingsLoaded] = useState(false);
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
    const [updateStatus, setUpdateStatus] = useState("");
    const [availableRelease, setAvailableRelease] = useState(null);
    const [releaseHistory, setReleaseHistory] = useState([]);
    const [updateBusy, setUpdateBusy] = useState(false);
    const [updateDownloaded, setUpdateDownloaded] = useState("");
    const [savedPrompts, setSavedPrompts] = useState([]);
    const [promptName, setPromptName] = useState("");
    const [promptText, setPromptText] = useState("");
    const [historyCount, setHistoryCount] = useState(0);
    const [historyQuery, setHistoryQuery] = useState("");
    const [historyResults, setHistoryResults] = useState([]);
    const [siteDraft, setSiteDraft] = useState("");
    const [providerTestStatus, setProviderTestStatus] = useState("");
    const [modelProfiles, setModelProfiles] = useState([]);
    const [activeProfileId, setActiveProfileId] = useState("");
    const [newProfileProvider, setNewProfileProvider] = useState("ollama");
    const [providerPickerOpen, setProviderPickerOpen] = useState(false);
    const [profileStatus, setProfileStatus] = useState({});
    const [profileModels, setProfileModels] = useState({});
    const [freeApiProviders, setFreeApiProviders] = useState([]);
    const [freeApiQuery, setFreeApiQuery] = useState("");
    const [providerCatalogQuery, setProviderCatalogQuery] = useState("");
    const [freeApiStatus, setFreeApiStatus] = useState("");
    const [freeApiBusy, setFreeApiBusy] = useState(false);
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
    const [routineRuns, setRoutineRuns] = useState([]);
    const [reminderExecutionMode, setReminderExecutionMode] = useState("notify");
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
    const [companionStatus, setCompanionStatus] = useState("");
    const [hostDiagnostics, setHostDiagnostics] = useState(null);
    const [diagnosticsStatus, setDiagnosticsStatus] = useState("");
    const [profileVaultStatus, setProfileVaultStatus] = useState("");
    const [mcpToolLists, setMcpToolLists] = useState({});
    const [mcpToolArgs, setMcpToolArgs] = useState({});
    const [mcpToolResults, setMcpToolResults] = useState({});
    const [projects, setProjects] = useState([]);
    const [activeProject, setActiveProject] = useState(null);
    const [projectFiles, setProjectFiles] = useState([]);
    const [projectName, setProjectName] = useState("");
    const [projectInstructions, setProjectInstructions] = useState("");
    const [projectStatus, setProjectStatus] = useState("");
    const [assistantGoal, setAssistantGoal] = useState("");
    const [rankingTask, setRankingTask] = useState("");
    const [rankingResults, setRankingResults] = useState([]);
    const [rankingStatus, setRankingStatus] = useState("");
    const [rankingBusy, setRankingBusy] = useState(false);
    const rankingAbortRef = useRef(null);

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
                loaded.compatibleEndpoints = { ...compatibleEndpointDefaults, ...(prefs.compatibleEndpoints || {}) };
                if (loaded.compatibleEndpoints[loaded.provider]) {
                    loaded.openaiBaseUrl = loaded.compatibleEndpoints[loaded.provider].baseUrl || loaded.openaiBaseUrl;
                    loaded.openaiModel = loaded.compatibleEndpoints[loaded.provider].model ?? loaded.openaiModel;
                }
                setSettings(loaded);
                setFallbackProviderText((loaded.fallbackProviders || []).join(", "));
                const saved = {};
                for (const field of keyFields) {
                    saved[field.key] = await storageManager.getValue(C.ApiKeys, field.key);
                }
                setKeys(saved);
                const storedProfiles = await storageManager.getValue(C.ApiKeys, "modelProfiles");
                const profiles = Array.isArray(storedProfiles) ? storedProfiles.filter((profile) => profile && typeof profile.id === "string" && providerPresets[profile.provider]) : [];
                const activeId = prefs.activeModelProfileId || "";
                if (profiles.length) {
                    setModelProfiles(profiles);
                    setActiveProfileId(profiles.some((profile) => profile.id === activeId) ? activeId : profiles[0].id);
                } else {
                    const provider = loaded.provider;
                    const endpoint = ["ollama"].includes(provider) ? loaded.ollamaBaseUrl : provider === "zai" ? loaded.zaiBaseUrl : loaded.compatibleEndpoints?.[provider]?.baseUrl || loaded.openaiBaseUrl;
                    const model = provider === "ollama" ? loaded.model : provider === "zai" ? loaded.zaiModel : provider === "anthropic" ? loaded.anthropicModel : provider === "gemini" ? loaded.geminiModel : loaded.compatibleEndpoints?.[provider]?.model || loaded.openaiModel;
                    const keyName = ["openai-compatible", "lmstudio"].includes(provider) ? "openai_compatible" : provider;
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
                setRoutineRuns(await listScheduledRoutineRuns(true));
                const savedMcpServers = await storageManager.getValue(C.UserData, "mcpServers");
                setMcpServers(Array.isArray(savedMcpServers) ? savedMcpServers : []);
                setMcpTokens(await storageManager.getValue(C.ApiKeys, "mcpServerTokens"));
                const allLocal = await chrome.storage.local.get(null);
                setHistoryCount(Object.keys(allLocal).filter((key) => key.startsWith("trust5.chat.")).length);
                setStatus("Settings loaded on this device.");
                setSettingsLoaded(true);
            } catch (error) {
                setStatus("Could not load settings: " + error.message);
                setSettingsLoaded(true);
            }
        })();
    }, []);

    const update = (key, value) => setSettings((current) => ({ ...current, [key]: value }));
    const updateCompanionMode = (mode) => setSettings((current) => ({
        ...current,
        companionApiMode: mode,
        ...(mode === "platform" ? { profileSyncEnabled: false } : {}),
        companionBaseUrl: ["http://127.0.0.1:3216", "http://127.0.0.1:43127"].includes(current.companionBaseUrl)
            ? (mode === "platform" ? "http://127.0.0.1:43127" : "http://127.0.0.1:3216")
            : current.companionBaseUrl,
    }));

    const updateModelProfile = (id, patch) => setModelProfiles((current) => current.map((profile) => profile.id === id ? { ...profile, ...patch } : profile));
    const selectModelProfile = async (profile) => {
        setActiveProfileId(profile.id);
        setSettings((current) => ({ ...current, provider: profile.provider, ...(profile.provider === "ollama" ? { model: profile.model, ollamaBaseUrl: profile.baseUrl } : profile.provider === "zai" ? { zaiModel: profile.model, zaiBaseUrl: profile.baseUrl } : profile.provider === "anthropic" ? { anthropicModel: profile.model } : profile.provider === "gemini" ? { geminiModel: profile.model } : { openaiModel: profile.model, openaiBaseUrl: profile.baseUrl, compatibleEndpoints: { ...current.compatibleEndpoints, [profile.provider]: { baseUrl: profile.baseUrl, model: profile.model, protocol: profile.protocol || "chat-completions" } } }) }));
        try {
            const updatedProfiles = [...modelProfiles.filter((item) => item.id !== profile.id), profile];
            await storageManager.setValue(C.ApiKeys, "modelProfiles", updatedProfiles);
            await storageManager.setValue(C.Preferences, "activeModelProfileId", profile.id);
            await storageManager.setValue(C.Preferences, "provider", profile.provider);
        } catch (error) { setProfileStatus((current) => ({ ...current, [profile.id]: "Could not select profile: " + error.message })); }
    };
    const addModelProfile = (providerOverride) => {
        const provider = providerOverride || newProfileProvider;
        setNewProfileProvider(provider);
        const preset = providerPresets[provider];
        if (!preset) return;
        const id = crypto.randomUUID();
        const endpoint = provider === "ollama" ? settings.ollamaBaseUrl : provider === "zai" ? settings.zaiBaseUrl : settings.compatibleEndpoints?.[provider]?.baseUrl || preset.baseUrl || "";
        const model = provider === "ollama" ? settings.model : provider === "zai" ? settings.zaiModel : provider === "anthropic" ? settings.anthropicModel : provider === "gemini" ? settings.geminiModel : settings.compatibleEndpoints?.[provider]?.model || preset.model || "";
        const keyName = ["openai-compatible", "lmstudio"].includes(provider) ? "openai_compatible" : provider;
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
            await storageManager.setValue(C.ApiKeys, "modelProfiles", remaining);
            await storageManager.setValue(C.Preferences, "activeModelProfileId", nextActive?.id || "");
            if (nextActive) await storageManager.setValue(C.Preferences, "provider", nextActive.provider);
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
            await requestProviderOriginPermission(repo.apiBase);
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
            await requestProviderOriginPermission(target.toString());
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
        setBusy(true);
        setProfileStatus((current) => ({ ...current, [profile.id]: "Requesting Chrome permission for " + (profile.baseUrl || providerPresets[profile.provider]?.baseUrl || "the configured provider") + "…" }));
        try {
            const providerUrl = profile.baseUrl || providerPresets[profile.provider]?.baseUrl || ({ anthropic: "https://api.anthropic.com", gemini: "https://generativelanguage.googleapis.com" }[profile.provider]);
            if (providerUrl) await requestProviderOriginPermission(providerUrl);
            setProfileStatus((current) => ({ ...current, [profile.id]: "Testing " + (providerPresets[profile.provider]?.label || profile.provider) + " with " + profile.model + "…" }));
            const savedProfiles = [...modelProfiles.filter((item) => item.id !== profile.id), profile];
            await storageManager.setValue(C.ApiKeys, "modelProfiles", savedProfiles);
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
            await storageManager.setValue(C.ApiKeys, "modelProfiles", modelProfiles.map((item) => item.id === profile.id ? { ...item, model: "" } : item));
            setProfileStatus((current) => ({ ...current, [profile.id]: "Model removed from Ollama. Refresh models to choose another." }));
        } catch (error) { setProfileStatus((current) => ({ ...current, [profile.id]: "Could not remove model: " + error.message })); }
        finally { setBusy(false); }
    };
    const refreshProfileModels = async (profile) => {
        setProfileStatus((current) => ({ ...current, [profile.id]: "Checking " + (providerPresets[profile.provider]?.label || profile.provider) + "…" }));
        const candidates = [profile.baseUrl].filter(Boolean);
        if (["ollama", "lmstudio", "openai-compatible"].includes(profile.provider)) {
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
                await requestProviderOriginPermission(baseUrl);
                const found = profile.provider === "ollama"
                    ? await listOllamaModels(baseUrl)
                    : await listCompatibleModels(baseUrl, profile.apiKey, providerPresets[profile.provider]?.label || profile.provider);
                if (!found.length) { failures.push(baseUrl + ": server responded but returned no loaded models"); continue; }
                setProfileModels((current) => ({ ...current, [profile.id]: found }));
                updateModelProfile(profile.id, { baseUrl, model: found[0].name });
                setProfileStatus((current) => ({ ...current, [profile.id]: "Connected at " + baseUrl + " · " + found.length + " model(s) found. Selected " + found[0].name }));
                return;
            } catch (error) { failures.push(baseUrl + ": " + error.message); }
        }
        setProfileStatus((current) => ({ ...current, [profile.id]: "Model discovery failed. " + failures.join(" | ") }));
    };

    const loadFreeApiDirectory = async () => {
        setFreeApiBusy(true);
        setFreeApiStatus("Requesting access to the public provider directory…");
        try {
            await requestProviderOriginPermission(DEFAULT_FREE_API_SOURCE);
            const directory = await fetchFreeApiDirectory();
            setFreeApiProviders(directory.providers);
            setFreeApiStatus("Loaded " + directory.providers.length + " provider entries. The directory is community-maintained metadata; verify current pricing, terms and model availability with each provider.");
        } catch (error) {
            setFreeApiStatus("Could not load the provider directory: " + error.message);
        } finally { setFreeApiBusy(false); }
    };

    const addLocalFreeRouterProfile = (router) => {
        const endpoint = router.endpoint;
        const existing = modelProfiles.find((profile) => profile.provider === "openai-compatible" && String(profile.baseUrl || "").replace(/\/$/, "") === endpoint);
        if (existing) {
            selectModelProfile(existing);
            setProfileStatus((current) => ({ ...current, [existing.id]: "Selected your existing local router connection. Verify its local API key and refresh its model list before use." }));
            return;
        }
        const profile = { id: crypto.randomUUID(), provider: "openai-compatible", name: router.name, baseUrl: endpoint, model: "", apiKey: "", protocol: "chat-completions", localRouter: router.id };
        setModelProfiles((current) => [...current, profile]);
        selectModelProfile(profile);
        setProfileStatus((current) => ({ ...current, [profile.id]: "Added local OpenAI-compatible router. Enter the key from its local dashboard if required, fetch models, then test the connection. Trust5 does not install or operate this third-party router." }));
    };

    const addFreeApiProviderProfile = (provider) => {
        const existing = modelProfiles.find((profile) => profile.directoryProviderId === provider.id);
        if (existing) {
            selectModelProfile(existing);
            setProfileStatus((current) => ({ ...current, [existing.id]: "Selected existing provider profile. Verify the provider terms and refresh its model list before use." }));
            return;
        }
        const profile = {
            id: crypto.randomUUID(), provider: "openai-compatible",
            name: provider.name + " · directory suggestion",
            baseUrl: provider.baseUrl, model: provider.models[0] || "", apiKey: "",
            protocol: "chat-completions", directoryProviderId: provider.id,
            directorySource: provider.source, directoryLastVerified: provider.lastVerified,
        };
        setModelProfiles((current) => [...current, profile]);
        selectModelProfile(profile);
        setProfileStatus((current) => ({ ...current, [profile.id]: "Added as a custom OpenAI-compatible profile. Review the endpoint, add a key only if required, refresh models, then explicitly test the connection." }));
    };

    const visibleProviderCatalog = Object.entries(providerPresets).filter(([id, preset]) => {
        const query = providerCatalogQuery.trim().toLowerCase();
        return !query || (id + " " + preset.label + " " + (preset.baseUrl || "") + " " + (preset.model || "")).toLowerCase().includes(query);
    }).slice(0, 20);

    const visibleFreeApiProviders = freeApiProviders.filter((provider) => {
        const query = freeApiQuery.trim().toLowerCase();
        return !query || [provider.name, provider.bestFor, provider.freeTier, ...provider.models].join(" ").toLowerCase().includes(query);
    }).slice(0, 30);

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

    const activeApiKeyName = ["openai", "zai", "anthropic", "gemini", "openai-compatible", "lmstudio"].includes(settings.provider) ? ({ openai: "openai", zai: "zai", anthropic: "anthropic", gemini: "gemini", "openai-compatible": "openai_compatible", lmstudio: "openai_compatible" })[settings.provider] : settings.provider;
    const keyForSelectedProvider = () => draftKeys[activeApiKeyName]?.trim() || keys[activeApiKeyName] || "";
    const backupPlatformProfile = async () => {
        if (settings.companionApiMode !== "platform") return;
        if (!window.confirm("Save the currently stored Trust5 preferences and provider credentials to the paired Windows Companion's DPAPI-protected vault? This backup excludes the Companion pairing token, local endpoint selection, chat history, projects and Knowledge Library. Continue?")) return;
        setBusy(true); setProfileVaultStatus("Preparing encrypted profile backup…");
        try {
            const [preferences, apiKeys] = await Promise.all([storageManager.getCategoryValues(C.Preferences), storageManager.getCategoryValues(C.ApiKeys)]);
            const backup = createProfileBackup(preferences, apiKeys);
            const result = await savePlatformProfileBackup(backup);
            setProfileVaultStatus(result.result?.saved ? "Encrypted Windows DPAPI backup saved. " + result.result.bytes + " bytes." : "Backup request completed.");
        } catch (error) { setProfileVaultStatus("Could not create DPAPI backup: " + error.message); }
        finally { setBusy(false); }
    };

    const restorePlatformProfile = async () => {
        if (settings.companionApiMode !== "platform") return;
        if (!window.confirm("Restore saved Trust5 preferences and provider credentials from this Windows user's DPAPI vault? This replaces matching saved settings and provider keys. The local Companion pairing and endpoint are preserved. The vault does not contain chats, projects or Knowledge Library files. Continue?")) return;
        setBusy(true); setProfileVaultStatus("Reading secure profile vault…");
        try {
            const response = await loadPlatformProfileBackup();
            const backup = response.backup;
            const [localPreferences, localApiKeys] = await Promise.all([storageManager.getCategoryValues(C.Preferences), storageManager.getCategoryValues(C.ApiKeys)]);
            const changes = prepareProfileRestore(backup, localPreferences, localApiKeys);
            await applyProfileRestore(changes, (category, key, value) => storageManager.setValue(category === "Preferences" ? C.Preferences : C.ApiKeys, key, value));
            setProfileVaultStatus("Profile restored from Windows DPAPI. Reloading Settings…");
            window.location.reload();
        } catch (error) {
            setProfileVaultStatus(error.message.startsWith("Profile restore failed:") ? error.message : "Restore failed: " + error.message);
        } finally { setBusy(false); }
    };

    const checkTrust5Updates = async () => {
        setUpdateBusy(true); setUpdateStatus("Requesting access to the official Trust5 release feed…");
        try {
            await requestProviderOriginPermission(TRUST5_RELEASES_API);
            setUpdateStatus("Checking GitHub releases for the " + (settings.updateChannel === "beta" ? "beta" : "stable") + " channel…");
            const response = await fetch(TRUST5_RELEASES_API, { headers: { Accept: "application/vnd.github+json" }, cache: "no-store", credentials: "omit" });
            if (!response.ok) throw new Error("GitHub release check returned HTTP " + response.status + ".");
            const body = await response.text();
            if (body.length > 2_000_000) throw new Error("Release metadata exceeded the safe response limit.");
            const releases = JSON.parse(body);
            const channel = settings.updateChannel === "beta" ? "beta" : "stable";
            const release = selectRelease(releases, channel);
            setReleaseHistory(releases.filter((item) => item && !item.draft && (channel === "beta" || !item.prerelease) && typeof item.tag_name === "string").sort((a, b) => { try { return releaseFeed.compareVersions(b.tag_name, a.tag_name); } catch (_) { return 0; } }).slice(0, 10));
            const installed = chrome.runtime.getManifest().version;
            if (!release) { setAvailableRelease(null); chrome.storage.local.remove("trust5GitHubUpdateAvailable"); setUpdateStatus("No Trust5 " + (settings.updateChannel === "beta" ? "beta" : "stable") + " releases have been published yet."); }
            else if (!isUpdateAvailable(installed, release)) { setAvailableRelease(null); chrome.storage.local.remove("trust5GitHubUpdateAvailable"); setUpdateStatus("You have the latest published " + (settings.updateChannel === "beta" ? "beta" : "stable") + " release (installed extension version " + installed + ")."); }
            else {
                setAvailableRelease(release);
                chrome.storage.local.set({ trust5GitHubUpdateAvailable: { version: release.tag_name, name: String(release.name || release.tag_name).slice(0, 200), publishedAt: String(release.published_at || ""), releaseUrl: String(release.html_url || ""), notes: String(release.body || "").slice(0, 2000) } });
                setUpdateStatus("Trust5 " + release.tag_name + " is available. Review release notes and verify package SHA-256 before downloading.");
            }
        } catch (error) { setAvailableRelease(null); setUpdateStatus("Update check failed: " + error.message); }
        finally { setUpdateBusy(false); }
    };

    const toggleUpdateChecks = async (enabled) => {
        if (enabled) {
            try { await requestProviderOriginPermission(TRUST5_RELEASES_API); }
            catch (error) { setUpdateStatus("Automatic checks were not enabled: " + error.message); return; }
        }
        update("updateChecksEnabled", enabled);
        setUpdateStatus(enabled ? "Save settings to schedule a daily release check. You can disable it at any time." : "Automatic release checks will stop after you save settings.");
    };

    const downloadVerifiedUpdate = async (component) => {
        if (!availableRelease || updateBusy) return;
        setUpdateBusy(true); setUpdateDownloaded("");
        try {
            const asset = getReleaseAsset(availableRelease, component);
            if (!asset) throw new Error(component === "extension" ? "This release has no Chrome extension package." : "This release has no Windows Companion package.");
            const downloadOrigins = ["https://github.com/*", "https://objects.githubusercontent.com/*", "https://release-assets.githubusercontent.com/*"];
            const granted = await new Promise((resolve, reject) => chrome.permissions.request({ origins: downloadOrigins }, (ok) => {
                const error = chrome.runtime.lastError;
                if (error) return reject(new Error(error.message));
                if (!ok) return reject(new Error("Chrome did not grant the release download hosts."));
                resolve(true);
            }));
            if (!granted) throw new Error("Release download permission was not granted.");
            const { bytes, sha256 } = await fetchVerifiedAsset(asset);
            const actual = sha256;
            const url = URL.createObjectURL(new Blob([bytes], { type: "application/zip" }));
            const link = document.createElement("a"); link.href = url; link.download = asset.name; document.body.appendChild(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
            setUpdateDownloaded(component);
            setUpdateStatus("Verified " + asset.name + " · SHA-256 " + actual + ". Download saved; follow the platform-specific install steps below.");
        } catch (error) { setUpdateStatus("Update download stopped: " + error.message); }
        finally { setUpdateBusy(false); }
    };

    const installCompanionUpdate = async () => {
        if (!availableRelease || updateBusy) return;
        setUpdateBusy(true);
        try {
            const before = await getCompanionHealth();
            if (!before?.ok) throw new Error("The Windows Companion must be connected before it can be updated.");
            if (settings.companionApiMode !== "platform") throw new Error("Switch Windows Companion API mode to Platform before using the in-app updater.");
            setUpdateStatus("Starting the authenticated Windows updater. The Companion will verify the release, restart, and reconnect…");
            const accepted = await requestCompanionUpdate(settings.updateChannel === "beta" ? "beta" : "stable");
            if (!accepted?.accepted) throw new Error("The Companion did not accept the update request.");
            let observedStop = false;
            const deadline = Date.now() + 180000;
            while (Date.now() < deadline) {
                await new Promise((resolve) => setTimeout(resolve, 2000));
                try {
                    const health = await getCompanionHealth();
                    if (!health?.ok) continue;
                    let companionAdvanced = false;
                    try { companionAdvanced = !!(health.version && before.version && releaseFeed.compareVersions(health.version, before.version) > 0); } catch (_) { }
                    if (companionAdvanced) {
                        setUpdateStatus("Windows Companion updated to " + health.version + " and passed its restart health check. Its separate user-data vault and pairing settings were not replaced.");
                        return;
                    }
                    if (observedStop && health.version === before.version) {
                        setUpdateStatus("The Companion restarted but is still on " + before.version + ". The previous version remains active; review the updater log and retry after resolving the issue.");
                        return;
                    }
                } catch (_) { observedStop = true; }
            }
            setUpdateStatus("The update was requested, but Trust5 could not confirm a stop-and-reconnect cycle within three minutes. Check Windows Task Scheduler and the Companion updater before retrying.");
        } catch (error) { setUpdateStatus("Companion update was not started: " + error.message); }
        finally { setUpdateBusy(false); }
    };

    const scanLocalHost = async () => {
        setDiagnosticsStatus("Reading resource metrics from your paired local Companion…");
        try {
            const report = await getCompanionDiagnostics();
            setHostDiagnostics(report);
            setDiagnosticsStatus("Local health check finished. No files, processes, installed apps, or network devices were enumerated.");
        } catch (error) { setHostDiagnostics(null); setDiagnosticsStatus("Local scan failed: " + error.message); }
    };

    const pairAndVerifyCompanion = async () => {
        setCompanionStatus("Requesting Chrome permission for the local Companion…");
        try {
            // Start the origin permission request synchronously from this button gesture.
            await requestCompanionHostPermission(settings.companionBaseUrl);
            const saved = await save();
            if (!saved) { setCompanionStatus("Save settings and the pairing token before connecting."); return; }
            const health = await getCompanionHealth();
            setCompanionStatus(health.platformCompanion
                ? "Trust5 Platform Companion connected. " + (health.executorConfigured ? "The configured OpenAI-compatible worker is ready; queued tasks persist while the host is available." : "Pairing works; configure its AI model endpoint before starting the worker.")
                : "Legacy Companion connected. " + (health.executorConfigured ? "Local worker is configured. " : "Pairing works; configure a local Ollama model for Companion tasks. ") + (health.workspaceEnabled ? "Scoped code proposal/review/rollback is enabled." : "Code workspace is disabled until TRUST5_WORKSPACE_ROOT is configured."));
        } catch (error) { setCompanionStatus("Companion connection failed: " + error.message); }
    };

    const save = async () => {
        setBusy(true);
        setStatus("Saving securely…");
        try {
            const activeProfile = modelProfiles.find((profile) => profile.id === activeProfileId);
            const settingsToSave = { ...settings, ...(activeProfile ? { provider: activeProfile.provider } : {}), activeModelProfileId: activeProfileId, fallbackProviders: parseFallbackProviders(fallbackProviderText), ...(settings.profileSyncEnabled ? { profileSyncUpdatedAt: new Date().toISOString() } : {}) };
            setSettings(settingsToSave);
            await storageManager.setValue(C.ApiKeys, "modelProfiles", modelProfiles);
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
            if (settingsToSave.profileSyncEnabled) {
                try {
                    const token = await storageManager.getValue(C.ApiKeys, "companion_token");
                    const [preferences, apiKeys] = await Promise.all([storageManager.getCategoryValues(C.Preferences), storageManager.getCategoryValues(C.ApiKeys)]);
                    delete apiKeys.companion_token;
                    const snapshot = { version: 1, updatedAt: settingsToSave.profileSyncUpdatedAt, categories: { preferences, apiKeys } };
                    const encrypted = await encryptProfileSnapshot(snapshot, token, settingsToSave.profileSyncUpdatedAt);
                    await putCompanionProfileSnapshot(encrypted);
                    setStatus("Settings and provider keys saved locally and synced as an encrypted snapshot to your local Companion.");
                } catch (syncError) {
                    setStatus("Settings were saved locally, but Companion sync failed: " + syncError.message + " Retry Save after reconnecting the Companion.");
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

    const restoreProfileSync = async () => {
        if (!window.confirm("Restore the encrypted settings and API-key snapshot from the paired local Companion? This replaces the current preferences and provider keys in this Chrome profile.")) return;
        try {
            const token = await storageManager.getValue(C.ApiKeys, "companion_token");
            const encrypted = await getCompanionProfileSnapshot();
            if (!encrypted || encrypted.empty) throw new Error("No encrypted snapshot exists on the paired Companion yet. Save once with sync enabled to create one.");
            const snapshot = await decryptProfileSnapshot(encrypted, token);
            for (const [storageKey, values] of Object.entries(snapshot.categories || {})) {
                const category = storageKey === "preferences" ? C.Preferences : storageKey === "apiKeys" ? C.ApiKeys : null;
                if (!category || !values || typeof values !== "object") continue;
                for (const [key, value] of Object.entries(values)) {
                    if (category === C.ApiKeys && key === "companion_token") continue;
                    await storageManager.setValue(category, key, value);
                }
            }
            setProjectStatus("Encrypted settings restored. Reloading the settings page…");
            window.location.reload();
        } catch (error) { setProjectStatus("Could not restore encrypted settings: " + error.message); }
    };

    const pullNewerProfileSync = async () => {
        if (!settings.profileSyncEnabled || !keys.companion_token) return;
        try {
            const envelope = await getCompanionProfileSnapshot();
            if (!envelope || envelope.empty) return;
            const snapshot = await decryptProfileSnapshot(envelope, keys.companion_token);
            const current = await storageManager.getCategoryValues(C.Preferences);
            const localTime = Date.parse(current.profileSyncUpdatedAt || "") || 0;
            const remoteTime = Date.parse(snapshot.updatedAt || "") || 0;
            if (remoteTime <= localTime) return;
            for (const [storageKey, values] of Object.entries(snapshot.categories || {})) {
                const category = storageKey === "preferences" ? C.Preferences : storageKey === "apiKeys" ? C.ApiKeys : null;
                if (!category || !values || typeof values !== "object") continue;
                for (const [key, value] of Object.entries(values)) {
                    if (category === C.ApiKeys && key === "companion_token") continue;
                    await storageManager.setValue(category, key, value);
                }
            }
            setStatus("Restored a newer encrypted settings snapshot from the paired Companion. Reloading…");
            window.location.reload();
        } catch (error) {
            setStatus("Could not pull encrypted Companion settings; this device’s local settings were left unchanged: " + error.message);
        }
    };
    useEffect(() => {
        if (settingsLoaded && settings.profileSyncEnabled) pullNewerProfileSync();
    }, [settingsLoaded]);

    const evaluateModelProfiles = async () => {
        if (!modelProfiles.length || rankingBusy) return;
        const controller = new AbortController();
        rankingAbortRef.current = controller;
        setRankingBusy(true);
        setRankingResults([]);
        setRankingStatus("Requesting access to the saved provider hosts. Each eligible profile receives small text, tool and synthetic-image tests.");
        try {
            const profiles = modelProfiles.slice(0, 12);
            const endpoints = profiles.map((profile) => resolveProviderEndpoint(settings, profile));
            await requestProviderOriginsPermission(endpoints);
            const intent = classifyTaskIntent(rankingTask);
            const candidates = [];
            for (const [index, profile] of profiles.entries()) {
                if (controller.signal.aborted) throw new DOMException("Model evaluation cancelled.", "AbortError");
                setRankingStatus("Testing " + (profile.name || profile.provider) + " (" + (index + 1) + "/" + profiles.length + ")…");
                const keyName = ["openai-compatible", "lmstudio"].includes(profile.provider) ? "openai_compatible" : profile.provider;
                const key = profile.apiKey || draftKeys[keyName]?.trim() || keys[keyName] || "";
                let evidence;
                const started = Date.now();
                try { evidence = await testModelCapabilities(profile, key, { signal: controller.signal }); }
                catch (error) {
                    if (error.name === "AbortError") throw error;
                    evidence = { provider: profile.provider, model: profile.model, results: { text: "fail", tools: "fail", vision: "fail" }, overall: "fail", latencyMs: Date.now() - started, errors: { test: error.message }, testedAt: new Date().toISOString() };
                }
                const capabilities = Object.fromEntries(["text", "tools", "vision"].map((capability) => [capability, evidence.results[capability] === "pass"]));
                const local = profile.provider === "ollama" || modelIntelligence.isLocalModelEndpoint(profile.provider, profile.baseUrl);
                candidates.push({ id: profile.id, name: profile.name || profile.model, provider: profile.provider, model: profile.model, baseUrl: profile.baseUrl, local, capabilities, health: { successRate: evidence.overall === "pass" ? 1 : evidence.overall === "partial" ? 0.5 : 0, sampleCount: 1, latencyMs: evidence.latencyMs, lastCheckedAt: Date.now() }, taskTypes: [], evidence: { ...evidence, errors: undefined } });
            }
            const ranked = rankModelCandidates(candidates, { requiredCapabilities: intent.requiredCapabilities, taskType: intent.type, preferLocal: true });
            setRankingResults(ranked);
            await storageManager.setValue(C.Preferences, "modelIntelligenceResults", ranked);
            setRankingStatus("Evaluation complete for " + intent.type + ". The best eligible model is listed first; no provider was switched automatically.");
        } catch (error) { setRankingStatus(error.name === "AbortError" ? "Evaluation cancelled." : "Evaluation failed: " + error.message); }
        finally { if (rankingAbortRef.current === controller) rankingAbortRef.current = null; setRankingBusy(false); }
    };
    const cancelModelEvaluation = () => rankingAbortRef.current?.abort();

    const refreshProjects = async (selectId = activeProject?.id || "") => {
        try {
            const [items, activeId] = await Promise.all([listProjects(), getActiveProjectId()]);
            setProjects(items);
            const selected = items.find((item) => item.id === (selectId || activeId)) || null;
            setActiveProject(selected);
            setProjectName(selected?.name || "");
            setProjectInstructions(selected?.instructions || "");
            setProjectFiles(selected ? await listProjectFiles(selected.id) : []);
        } catch (error) { setProjectStatus("Project storage error: " + error.message); }
    };
    useEffect(() => {
        refreshProjects();
        getGoal().then(setAssistantGoal).catch((error) => setProjectStatus("Could not load goal: " + error.message));
        storageManager.getValue(C.Preferences, "modelIntelligenceResults").then((items) => setRankingResults(Array.isArray(items) ? items : [])).catch(() => {});
    }, []);
    const saveProject = async () => {
        try {
            const record = activeProject
                ? await updateProject(activeProject.id, { name: projectName, instructions: projectInstructions })
                : await createProject(projectName, projectInstructions);
            await setActiveProjectId(record.id);
            await refreshProjects(record.id);
            setProjectStatus("Project saved locally and selected for chat context.");
        } catch (error) { setProjectStatus("Could not save project: " + error.message); }
    };
    const selectProject = async (id) => {
        try { await setActiveProjectId(id); await refreshProjects(id); setProjectStatus(id ? "Project context enabled for new chat turns." : "Project context cleared."); }
        catch (error) { setProjectStatus(error.message); }
    };
    const handleProjectFiles = async (event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (!file || !activeProject) return;
        try {
            const text = await extractDocumentFile(file);
            await addProjectFile(activeProject.id, file.name, text);
            await refreshProjects(activeProject.id);
            setProjectStatus("Added “" + file.name + "” to the active project. Text is stored locally.");
        } catch (error) { setProjectStatus("Could not add project file: " + error.message); }
    };
    const removeProject = async () => {
        if (!activeProject || !window.confirm("Delete this project and its locally stored project files?")) return;
        try { await deleteProject(activeProject.id); await setActiveProjectId(""); await refreshProjects(""); setProjectStatus("Project and its files deleted."); }
        catch (error) { setProjectStatus("Could not delete project: " + error.message); }
    };
    const saveAssistantGoal = async () => {
        try { setAssistantGoal(await setGoal(assistantGoal)); setProjectStatus("Persistent goal saved locally and will be included in new chat requests."); }
        catch (error) { setProjectStatus("Could not save goal: " + error.message); }
    };

    const saveModelProfileAndContinue = async () => {
        const saved = await save();
        if (!saved) return;
        const preset = providerPresets[newProfileProvider];
        if (!preset) return;
        const nextProfile = {
            id: crypto.randomUUID(), provider: newProfileProvider,
            name: (preset.label || newProfileProvider) + " connection",
            baseUrl: newProfileProvider === "ollama" ? settings.ollamaBaseUrl : newProfileProvider === "zai" ? settings.zaiBaseUrl : settings.compatibleEndpoints?.[newProfileProvider]?.baseUrl || preset.baseUrl || "",
            model: newProfileProvider === "ollama" ? settings.model : newProfileProvider === "zai" ? settings.zaiModel : settings.compatibleEndpoints?.[newProfileProvider]?.model || preset.model || "",
            apiKey: "", protocol: "chat-completions",
        };
        try {
            const nextProfiles = [...modelProfiles, nextProfile];
            await storageManager.setValue(C.ApiKeys, "modelProfiles", nextProfiles);
            setModelProfiles(nextProfiles);
            setProfileStatus((current) => ({ ...current, [nextProfile.id]: "Ready to configure. Save this connection when complete." }));
            setStatus("Saved current settings and added the next model connection row.");
            requestAnimationFrame(() => document.getElementById("model-profile-" + nextProfile.id)?.scrollIntoView({ behavior: "smooth", block: "center" }));
        } catch (error) { setStatus("Settings saved, but the next profile could not be created: " + error.message); }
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
            const reminder = await saveScheduledReminder({ title: reminderTitle, workflowId: reminderWorkflowId, when: new Date(reminderWhen).toISOString(), repeat: reminderRepeat, executionMode: reminderExecutionMode });
            setReminders((items) => [...items.filter((item) => item.id !== reminder.id), reminder]); setReminderTitle(""); setStatus(reminderExecutionMode === "text-only" ? "Background text-only routine scheduled. It will use the configured Companion model and cannot access apps, files, browser, desktop, or connectors." : "Reminder scheduled. Trust5 will notify you to review it; it will not run automatically.");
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
            await storageManager.setValue(C.ApiKeys, "mcpServerTokens", tokenMap);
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
            await storageManager.setValue(C.ApiKeys, "mcpServerTokens", nextTokens);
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

    const addAllowedSite = () => {
        const raw = siteDraft.trim();
        if (!raw) return;
        try {
            const parsed = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : "https://" + raw);
            if (!parsed.hostname || parsed.username || parsed.password || (parsed.pathname !== "/" && parsed.pathname !== "")) throw new Error("Enter a domain only, such as example.com.");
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
            const provider = selectedModelProfile?.provider || settings.provider;
            const endpoint = resolveProviderEndpoint(settings, selectedModelProfile);
            await requestProviderOriginPermission(endpoint);
            let found;
            if (provider === "ollama") found = await listOllamaModels(endpoint);
            else found = await listCompatibleModels(endpoint, selectedModelProfile?.apiKey || keyForSelectedProvider(), providerPresets[provider]?.label || "Provider");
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
                const keyName = provider === "lmstudio" ? "openai_compatible" : provider;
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
                await activateDetectedLocalProfile("lmstudio", endpoint, studioModels[0].name);
                setSettings((current) => ({ ...current, provider: "lmstudio", openaiBaseUrl: endpoint, openaiModel: studioModels[0].name, compatibleEndpoints: { ...current.compatibleEndpoints, lmstudio: { baseUrl: endpoint, model: studioModels[0].name } } }));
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
            const key = await storageManager.getValue(C.ApiKeys, keyName);
            await speakVoice("Hello, this is TrustFive. Your voice connection is working.", { ...voiceSettings, [keyName]: key, enabled: true });
            setVoiceTestStatus("Voice test completed.");
        } catch (error) { setVoiceTestStatus("Voice test failed: " + error.message); }
        finally { setBusy(false); }
    };

    const testSelectedProvider = async () => {
        const provider = selectedModelProfile?.provider || settings.provider;
        setBusy(true);
        try {
            await requestProviderOriginPermission(resolveProviderEndpoint(settings, selectedModelProfile));
            const saved = await save();
            if (!saved) { setProviderTestStatus("Could not test until settings are saved successfully."); return; }
            setBusy(true);
            setProviderTestStatus("Sending a short test prompt to " + (providerPresets[provider]?.label || provider) + "…");
            const result = await chatCompletion([{ role: "user", content: "Reply with exactly: Trust5 connection test passed." }], { provider, model: activeModel });
            setProviderTestStatus("Connection successful. Model replied: " + String(result || "(empty response)").slice(0, 140));
        } catch (error) {
            setProviderTestStatus("Connection test failed: " + error.message);
        } finally { setBusy(false); }
    };

    const runSmartChecks = async () => {
        const provider = settings.provider;
        const requiredKey = cloudKeyRequiredProviders.has(provider);
        const hasKey = Boolean(keyForSelectedProvider());
        const model = settings[provider === "ollama" ? "model" : provider === "anthropic" ? "anthropicModel" : provider === "gemini" ? "geminiModel" : provider === "zai" ? "zaiModel" : "openaiModel"];
        const results = [
            { label: "Provider selected", ok: Boolean(providerPresets[provider]), detail: providerPresets[provider]?.label || provider },
            { label: "Model configured", ok: Boolean(String(model || "").trim()), detail: String(model || "No model configured") },
            { label: "Credential", ok: !requiredKey || hasKey, detail: requiredKey ? (hasKey ? "A key is saved or entered" : "A provider API key is required") : "No cloud credential required for this provider" },
            { label: "Memory privacy", ok: true, detail: settings.memoryEnabled ? "Saved notes can be sent with matching prompts" : "Saved notes are not included in prompts" },
            { label: "Voice setup", ok: settings.voiceProvider === "browser" || (settings.voiceProvider === "elevenlabs" ? Boolean(keys.elevenlabs || draftKeys.elevenlabs) && Boolean(settings.elevenLabsVoiceId.trim()) : Boolean(keys.openai || draftKeys.openai)), detail: settings.voiceProvider === "browser" ? "Built-in browser voice selected" : settings.voiceProvider === "elevenlabs" ? "ElevenLabs key and voice ID are required" : "OpenAI API key is required for TTS" },
        ];
        if (["ollama", "lmstudio"].includes(provider)) {
            try {
                const found = provider === "ollama" ? await listOllamaModels(settings.ollamaBaseUrl) : await listCompatibleModels(settings.openaiBaseUrl, keyForSelectedProvider(), "LM Studio");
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
                <div className="trust5-brand"><img className="trust5-brand-icon" src="../images/icon128.png" alt="" /><div><strong>Trust5</strong><small>AI assistant</small></div></div>
                <nav className="trust5-nav" aria-label="Settings sections">
                    <span className="trust5-nav-group">SETUP</span>
                    <a className={activeSection === "updates" ? "trust5-nav-active" : ""} href="#updates">Updates</a>
                    <a className={activeSection === "providers" ? "trust5-nav-active" : ""} href="#providers">Providers</a>
                    <a className={activeSection === "intelligence" ? "trust5-nav-active" : ""} href="#intelligence">Intelligence engine</a>
                    <a className={activeSection === "failover" ? "trust5-nav-active" : ""} href="#failover">Reliability</a>
                    <a className={activeSection === "site-permissions" ? "trust5-nav-active" : ""} href="#site-permissions">Site permissions</a>
                    <a className={activeSection === "keys" ? "trust5-nav-active" : ""} href="#keys">Privacy & keys</a>
                    <span className="trust5-nav-group">AGENT</span>
                    <a className={activeSection === "generation" ? "trust5-nav-active" : ""} href="#generation">Agent & voice</a>
                    <a className={activeSection === "skills" ? "trust5-nav-active" : ""} href="#skills">Skills</a>
                    <a className={activeSection === "mcp" ? "trust5-nav-active" : ""} href="#mcp">MCP tools</a>
                    <span className="trust5-nav-group">DATA</span>
                    <a className={activeSection === "history" ? "trust5-nav-active" : ""} href="#history">Chat history</a>
                    <a className={activeSection === "memory" ? "trust5-nav-active" : ""} href="#memory">Memory</a>
                    <a className={activeSection === "growth" ? "trust5-nav-active" : ""} href="#growth">Growth journal</a>
                    <span className="trust5-nav-group">EXTRAS</span>
                    <a className={activeSection === "smart-checks" ? "trust5-nav-active" : ""} href="#smart-checks">Smart checks</a>
                    <a className={activeSection === "projects" ? "trust5-nav-active" : ""} href="#projects">Projects & goals</a>
                    <a className={activeSection === "workflows" ? "trust5-nav-active" : ""} href="#workflows">Workflows</a>
                    <a className={activeSection === "reminders" ? "trust5-nav-active" : ""} href="#reminders">Scheduled reminders</a>
                    <a className={activeSection === "extras" ? "trust5-nav-active" : ""} href="#extras">Saved prompts</a>
                </nav>
                <div className="trust5-nav-note">Your settings are stored in this Chrome profile.</div>
            </aside>
            <main className="trust5-main">
                <header className="trust5-header"><div><p className="trust5-eyebrow">PERSONAL WORKSPACE</p><h1>Model & provider settings</h1><p>Choose where Trust5 runs its AI conversations.</p></div><span className="trust5-local-pill">LOCAL PROFILE</span></header>
                <section id="updates" className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Trust5 updates</h2><p>Check official GitHub releases, review notes, and download individual components only after confirming their published SHA-256 digest and package size. Your settings and local data remain separate from release downloads.</p></div></div>
                    <label>Release channel <select value={settings.updateChannel || "stable"} onChange={(event) => update("updateChannel", event.target.value)}><option value="stable">Stable releases</option><option value="beta">Beta releases (includes stable)</option></select></label>
                    <label className="trust5-check"><input type="checkbox" checked={!!settings.updateChecksEnabled} onChange={(event) => toggleUpdateChecks(event.target.checked)} /> Check official releases daily and notify me when a newer version is available</label>
                    <div className="trust5-inline"><button type="button" className="secondary" disabled={updateBusy} onClick={checkTrust5Updates}>{updateBusy ? "Checking…" : "Check for updates"}</button><span role="status">{updateStatus}</span></div>
                    {availableRelease && <article className="trust5-feature-row"><div><strong>{availableRelease.name || availableRelease.tag_name}</strong><p>{availableRelease.published_at ? new Date(availableRelease.published_at).toLocaleString() : "Release date unavailable"} · Installed extension {chrome.runtime.getManifest().version}</p><div className="trust5-footnote" style={{ whiteSpace: "pre-wrap" }}>{String(availableRelease.body || "No release notes supplied.").slice(0, 12000)}</div><p className="trust5-footnote">Chrome extensions cannot replace their own files: Store-managed installs update through Chrome, and unpacked installs require Chrome’s extension controls. For a paired current Platform Companion, Trust5 can request its separate Windows updater, which verifies the release package, restarts the Companion, health-checks it, and attempts rollback. The first updater bootstrap still requires the official Windows package and a manual PowerShell run.</p></div></article>}
                    {availableRelease && <div className="trust5-inline"><button type="button" disabled={updateBusy} onClick={() => downloadVerifiedUpdate("extension")}>{updateBusy ? "Working…" : "Download verified Chrome package"}</button><button type="button" className="secondary" disabled={updateBusy} onClick={() => downloadVerifiedUpdate("companion")}>Download verified Companion ZIP</button>{settings.companionApiMode === "platform" && keys.companion_token && <button type="button" disabled={updateBusy} onClick={installCompanionUpdate}>{updateBusy ? "Updating Companion…" : "Update Companion & restart"}</button>}</div>}
                    {updateDownloaded === "extension" && <p className="trust5-footnote">For unpacked development builds: open chrome://extensions, enable Developer mode, use the unpacked/reload controls, and select the extracted official package. Store-managed installations must update through the Chrome Web Store.</p>}
                    {releaseHistory.length > 0 && <div className="trust5-feature-list"><strong>Recent {settings.updateChannel === "beta" ? "beta and stable" : "stable"} release history</strong>{releaseHistory.map((item) => <details key={item.tag_name}><summary>{item.name || item.tag_name} · {item.published_at ? new Date(item.published_at).toLocaleDateString() : "date unavailable"}</summary><div className="trust5-footnote" style={{ whiteSpace: "pre-wrap" }}>{String(item.body || "No release notes supplied.").slice(0, 12000)}</div></details>)}</div>}
                    <p className="trust5-footnote">Release history is shown here when a release is available. Automatic checks are optional and require explicit permission for GitHub’s official API host. No Trust5 releases are published yet, so update availability and verified downloads cannot be exercised until maintainers publish tagged releases with assets, exact sizes, and SHA-256 metadata.</p>
                </section>
                <section id="intelligence" className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Trust5 Intelligence Engine</h2><p>Run opt-in live capability checks on saved models. Evaluation sends three short prompts per profile, including a synthetic image; provider usage charges may apply.</p></div></div>
                    <label>Describe the job to rank for</label><textarea rows="3" maxLength={1600} value={rankingTask} onChange={(event) => setRankingTask(event.target.value)} placeholder="e.g. Review screenshots and debug a React app" />
                    <div className="trust5-inline"><button type="button" onClick={evaluateModelProfiles} disabled={rankingBusy || !modelProfiles.length}>{rankingBusy ? "Testing profiles…" : "Evaluate saved models"}</button>{rankingBusy && <button type="button" className="secondary" onClick={cancelModelEvaluation}>Cancel tests</button>}<span>{rankingStatus}</span></div>
                    <label className="trust5-check"><input type="checkbox" checked={!!settings.autoModelRouting} onChange={(event) => update("autoModelRouting", event.target.checked)} /> Allow automatic routing using recent tested model results (save settings to apply)</label>
                    <p className="trust5-footnote">Automatic routing is intended for ordinary text prompts only. It must not send image/screen-capture requests to another provider, and it will not send local/private-endpoint requests to the cloud. Evidence expires after seven days.</p>
                    <div className="trust5-feature-list">{rankingResults.map((item, index) => <article className="trust5-feature-row" key={item.id || item.name}><div><strong>#{index + 1} {item.name} · {item.score}/100 {item.eligible ? "· eligible" : "· missing " + (item.missingCapabilities || []).join(", ")}</strong><p>{item.provider} / {item.model} · {item.local ? "local/private" : "cloud"} · text {item.capabilities?.text ? "✓" : "✗"} · tools {item.capabilities?.tools ? "✓" : "✗"} · vision {item.capabilities?.vision ? "✓" : "✗"}</p><small>{item.reasons?.join(" · ")}</small></div>{item.eligible && <button type="button" className="secondary" onClick={() => { const profile = modelProfiles.find((entry) => entry.id === item.id); if (profile) selectModelProfile(profile); }}>Use this model</button>}</article>)}{!rankingResults.length && <p className="trust5-footnote">No evaluation results yet. Results are saved locally when tests finish.</p>}</div>
                </section>
                <section id="providers" className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>AI provider</h2><p>Save as many model connections as you need, then select the one Trust5 should use.</p></div></div>
                        <div className="trust5-provider-picker-wrap">
                            <button type="button" className={`trust5-provider-picker-trigger ${providerPickerOpen ? "is-open" : ""}`} aria-expanded={providerPickerOpen} aria-controls="trust5-provider-picker" onClick={() => setProviderPickerOpen((open) => !open)}>
                                <span className="trust5-provider-picker-plus">＋</span><span className="trust5-provider-picker-selection"><small>ADD A CONNECTION</small><strong>{providerPresets[newProfileProvider]?.label || "Choose a provider"}</strong></span><span className="trust5-provider-picker-chevron" aria-hidden="true">{providerPickerOpen ? "⌃" : "⌄"}</span>
                            </button>
                            {providerPickerOpen && <div className="trust5-provider-picker" id="trust5-provider-picker">
                                <div className="trust5-provider-picker-heading"><div><strong>Choose a connection</strong><small>Each preset uses a Trust5 provider adapter. Confirm availability and pricing with cloud providers.</small></div><button type="button" className="trust5-picker-close" aria-label="Close provider list" onClick={() => setProviderPickerOpen(false)}>×</button></div>
                                <div className="trust5-provider-picker-groups">
                                    {[{ title: "LOCAL · SELF-HOSTED", ids: Object.keys(providerPresets).filter((id) => providerPresets[id].kind === "local") }, { title: "CLOUD · CHECK CURRENT PRICING", ids: Object.keys(providerPresets).filter((id) => providerPresets[id].kind !== "local") }].map((group) => <section key={group.title}><h4>{group.title}</h4>{group.ids.map((id) => { const preset = providerPresets[id]; return <button type="button" key={id} className={`trust5-provider-picker-option ${newProfileProvider === id ? "is-selected" : ""}`} onClick={() => { setNewProfileProvider(id); setProviderPickerOpen(false); addModelProfile(id); }}><span className="trust5-provider-option-copy"><strong>{preset.label}</strong><small>{preset.summary || preset.baseUrl || "Official provider endpoint"}{preset.model ? ` · default model: ${preset.model}` : ""}</small><small>Supports the Trust5 adapter listed in Settings.</small></span><span className="trust5-provider-option-add">＋ Add connection</span></button>; })}</section>)}
                                </div>
                            </div>}
                        </div>
                    <details className="trust5-free-api-directory">
                        <summary>Browse community-listed free API tiers</summary>
                        <p>Loads provider metadata from the MIT-licensed <a href="https://github.com/nejib1/Free-LLM" target="_blank" rel="noreferrer">Free-LLM public catalog</a>. Entries and free-tier claims are community-maintained, may be stale or future-dated, and are not a guarantee or endorsement. Verify the provider’s official terms, privacy policy, pricing and current model access. Trust5 does not send prompts or API keys while loading the catalog; provider calls happen only after you configure and explicitly test or use a profile.</p>
                        <button type="button" className="secondary" onClick={loadFreeApiDirectory} disabled={freeApiBusy}>{freeApiBusy ? "Loading directory…" : freeApiProviders.length ? "Refresh directory" : "Load provider directory"}</button>
                        {freeApiStatus && <p role="status">{freeApiStatus}</p>}
                        {freeApiProviders.length > 0 && <>
                            <label>Filter providers<input value={freeApiQuery} onChange={(event) => setFreeApiQuery(event.target.value)} placeholder="Provider, model, or use case" /></label>
                            <div className="trust5-free-api-list">{visibleFreeApiProviders.map((provider) => <article key={provider.id} className="trust5-free-api-card">
                                <header><strong>{provider.name}</strong><span>{provider.verified ? "Directory marks verified" : "Not verified"}{provider.lastVerified ? " · " + provider.lastVerified : ""}</span></header>
                                <p>{provider.freeTier || provider.notes || "No free-tier details supplied."}</p>
                                <small>{provider.rateLimits || "Rate limits not listed"}{provider.cardRequired === true ? " · card listed as required" : provider.cardRequired === false ? " · no card listed" : " · card requirement unknown"}{provider.phoneRequired === true ? " · phone listed as required" : provider.phoneRequired === false ? " · no phone listed" : " · phone requirement unknown"}{provider.category === "trial" ? " · trial/credits" : " · listed as ongoing"}</small>
                                <small>{provider.commercialOk === true ? "Dataset lists commercial use as allowed" : provider.commercialOk === false ? "Dataset lists commercial use as disallowed" : "Commercial-use terms unknown"}{provider.commercialOkCondition ? " · " + provider.commercialOkCondition : ""}</small>
                                {provider.models.length > 0 && <small>Models listed: {provider.models.slice(0, 4).join(", ")}</small>}
                                <div className="trust5-inline">{provider.openAiCompatible && provider.baseUrl && <button type="button" className="secondary" onClick={() => addFreeApiProviderProfile(provider)}>Add compatible profile</button>}{provider.signupUrl && <a href={provider.signupUrl} target="_blank" rel="noreferrer">Provider details ↗</a>}{provider.docsUrl && <a href={provider.docsUrl} target="_blank" rel="noreferrer">Directory entry ↗</a>}</div>
                            </article>)}</div>
                            {visibleFreeApiProviders.length === 0 && <p>No providers match that search.</p>}
                            {visibleFreeApiProviders.length === 30 && <small>Showing the first 30 matches; narrow the filter to see more.</small>}
                        </>}
                    </details>
                    <section className="trust5-free-router-section" aria-labelledby="trust5-free-router-heading">
                        <div className="trust5-section-heading"><div><h3 id="trust5-free-router-heading">Run through a free local model router</h3><p>Optional integrations with local routers that aggregate provider free tiers. The router runs separately on your computer; Trust5 never installs it, receives upstream keys, or promises a free quota.</p></div></div>
                        <div className="trust5-free-router-cards">
                            <article><strong>Free-LLM Router · local</strong><p>MIT-licensed Node router with a local OpenAI-compatible endpoint and configurable fallback across providers. Upstream free access, rate limits and privacy terms vary.</p><small>Default: http://127.0.0.1:4000/v1 · create/get its local API key in the router setup/dashboard.</small><div className="trust5-inline"><button type="button" className="secondary" onClick={() => addLocalFreeRouterProfile({ id: "free-llm", name: "Free-LLM Router · local", endpoint: "http://127.0.0.1:4000/v1" })}>＋ Add Free-LLM connection</button><a href="https://github.com/nejib1/Free-LLM" target="_blank" rel="noreferrer">Source & install guide ↗</a></div></article>
                            <article><strong>FreeLLMAPI · local desktop router</strong><p>MIT-licensed desktop app with a local OpenAI-compatible API. Its maintainers describe it as personal experimentation, not a production inference service.</p><small>Default: http://127.0.0.1:3001/v1 · use the unified API key from its local dashboard.</small><div className="trust5-inline"><button type="button" className="secondary" onClick={() => addLocalFreeRouterProfile({ id: "freellmapi", name: "FreeLLMAPI · local", endpoint: "http://127.0.0.1:3001/v1" })}>＋ Add FreeLLMAPI connection</button><a href="https://github.com/tashfeenahmed/freellmapi/releases" target="_blank" rel="noreferrer">Releases & source ↗</a></div></article>
                        </div>
                        <p className="trust5-footnote">Free means a third-party provider’s current free tier, when available—not unlimited use or a Trust5-funded service. Your prompt will be passed by the local router to whichever upstream provider handles it. Check retention/training terms and avoid sending sensitive data. Crush is not bundled: its current FSL-1.1-MIT terms restrict competing commercial use, so Trust5 does not copy or redistribute its code.</p>
                    </section>
                    <div className="trust5-model-profiles">
                        {modelProfiles.map((profile) => <article id={`model-profile-${profile.id}`} className={`trust5-model-profile ${profile.id === activeProfileId ? "is-active" : ""}`} key={profile.id}>
                            <header><label className="trust5-profile-choice"><input type="radio" name="active-model-profile" checked={profile.id === activeProfileId} onChange={() => selectModelProfile(profile)} /><span><strong>{profile.name || providerPresets[profile.provider]?.label || profile.provider}</strong><small>{profile.model || "Model not set"}</small></span></label><div className="trust5-inline"><button type="button" className="secondary" onClick={saveModelProfileAndContinue} disabled={busy}>{busy ? "Saving…" : "Save & add next"}</button><button type="button" className="danger" onClick={() => removeModelProfile(profile.id)} aria-label={`Delete ${profile.name || profile.provider} connection`}>Delete</button></div></header>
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
                                {(cloudKeyRequiredProviders.has(profile.provider) || profile.provider === "openai-compatible" || profile.provider === "lmstudio" || profile.provider === "ovhcloud") && <label>API key{profile.provider === "lmstudio" || profile.provider === "openai-compatible" || profile.provider === "ovhcloud" ? " (optional)" : ""}<input type="password" autoComplete="off" value={profile.apiKey || ""} onChange={(e) => updateModelProfile(profile.id, { apiKey: e.target.value })} placeholder={profile.apiKey ? "Saved encrypted · enter to replace" : "Paste API key"} /></label>}
                            </div>
                            <div className="trust5-profile-actions">{(profile.provider === "ollama" || compatibleProviderNames.has(profile.provider) || profile.provider === "lmstudio") && <button type="button" className="secondary" onClick={() => refreshProfileModels(profile)} disabled={busy}>Refresh models</button>}{compatibleProviderNames.has(profile.provider) && <><button type="button" className="secondary" onClick={() => scanOpenApiSpec(profile)} disabled={busy || !profile.openApiSpecUrl?.trim()}>Scan API spec</button><button type="button" className="secondary" onClick={() => discoverGitHubSpecs(profile)} disabled={busy || !profile.githubRepoUrl?.trim()}>Discover GitHub spec</button></>}<button type="button" className="secondary" onClick={() => testModelProfile(profile)} disabled={busy || !profile.model?.trim()}>Test connection</button>{profile.provider === "ollama" && <button type="button" className="danger" onClick={() => uninstallOllamaModel(profile)} disabled={busy || !profile.model?.trim()}>Uninstall model</button>}<span role="status">{profileStatus[profile.id] || (profile.provider === "ollama" ? "Local Ollama connection" : profile.provider === "lmstudio" ? "Local LM Studio connection" : "Credentials stored encrypted in this browser profile")}</span></div>
                            {githubCandidates[profile.id] && <div className="trust5-discovery-result" role="status"><strong>Public GitHub repository reviewed: {githubCandidates[profile.id].repoUrl}</strong><span>License: {githubCandidates[profile.id].license} · Last pushed: {githubCandidates[profile.id].updatedAt}</span>{githubCandidates[profile.id].candidates.length ? githubCandidates[profile.id].candidates.map((candidate) => <button key={candidate.downloadUrl} type="button" className="secondary" onClick={() => chooseGitHubSpec(profile, candidate)}>Select spec: {candidate.path}</button>) : <span>No recognized root-level OpenAPI JSON files. Nested repositories are not crawled.</span>}</div>}
                            {discoveredSpecs[profile.id] && <div className="trust5-discovery-result" role="status"><strong>Detected: {discoveredSpecs[profile.id].title}</strong><span>POST {discoveredSpecs[profile.id].protocol === "responses" ? discoveredSpecs[profile.id].responsePath : discoveredSpecs[profile.id].chatPath} · base URL: {discoveredSpecs[profile.id].baseUrl} · GET /models: {discoveredSpecs[profile.id].modelDiscovery ? "documented" : "not found"}</span><button type="button" className="secondary" onClick={() => applyDiscoveredSpec(profile)}>Use endpoint</button></div>}
                        </article>)}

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
                    {settings.provider === "lmstudio" && <>
                        <label>LM Studio local server URL</label><input value={settings.openaiBaseUrl} onChange={(e) => updateCompatibleEndpoint("baseUrl", e.target.value)} placeholder="http://127.0.0.1:1234/v1" />
                        <div className="trust5-inline"><button type="button" className="secondary" onClick={discoverModels} disabled={busy}>Discover LM Studio models</button><button type="button" className="secondary" onClick={scanLocalModels} disabled={busy}>Auto-detect local models</button></div>
                        {models.length > 0 && <><label>Available local models</label><select value={settings.openaiModel} onChange={(e) => updateCompatibleEndpoint("model", e.target.value)}>{models.map((m) => <option key={m.name} value={m.name}>{m.name}</option>)}</select></>}
                        <label>Model ID</label><input value={settings.openaiModel} onChange={(e) => updateCompatibleEndpoint("model", e.target.value)} placeholder="Select a loaded model" />
                        {renderApiKeyField("openai_compatible", "LM Studio API key · optional", "Only needed if your local server requires authentication.")}
                        <p className="trust5-footnote">Start LM Studio's local server. Cross-origin access may need to be enabled in LM Studio settings.</p>
                    </>}
                    {compatibleProviderNames.has(settings.provider) && <>
                        <label>{providerPresets[settings.provider]?.label} API base URL</label><input value={settings.openaiBaseUrl} onChange={(e) => updateCompatibleEndpoint("baseUrl", e.target.value)} />
                        <div className="trust5-inline"><button type="button" className="secondary" onClick={discoverModels} disabled={busy}>Fetch models</button><span>{settings.provider === "openrouter" ? "OpenRouter lists free and paid model IDs; check pricing before use." : settings.provider === "lmstudio" ? "Local model IDs from your LM Studio server." : "Model availability depends on your provider account."}</span></div>
                        {models.length > 0 && <><label>Available models</label><select value={settings.openaiModel} onChange={(e) => updateCompatibleEndpoint("model", e.target.value)}>{models.map((m) => <option key={m.name} value={m.name}>{m.name}{m.isFree ? " · free" : ""}</option>)}</select></>}
                        <label>Model ID</label><input value={settings.openaiModel} onChange={(e) => updateCompatibleEndpoint("model", e.target.value)} placeholder={providerPresets[settings.provider]?.model || "Enter model ID"} />
                        {cloudKeyRequiredProviders.has(settings.provider) && renderApiKeyField(activeApiKeyName, (providerPresets[settings.provider]?.label || settings.provider) + " API key", "Saved locally in this browser profile. API billing and limits are controlled by the provider.")}
                        {settings.provider === "openai-compatible" && renderApiKeyField("openai_compatible", "API key · optional", "Use this only if your custom endpoint requires a key.")}
                    </> }
                    {settings.provider === "zai" && <>
                        <label>Z.ai API base URL</label><input value={settings.zaiBaseUrl} onChange={(e) => update("zaiBaseUrl", e.target.value)} />
                        <label>Z.ai model ID</label><input value={settings.zaiModel} onChange={(e) => update("zaiModel", e.target.value)} placeholder="glm-4.5" />
                        {renderApiKeyField("zai", "Z.ai API key", "Saved locally. Usage and billing are managed by Z.ai.")}
                    </>}
                    {settings.provider === "anthropic" && <><label>Model name</label><input value={settings.anthropicModel} onChange={(e) => update("anthropicModel", e.target.value)} />{renderApiKeyField("anthropic", "Anthropic API key", "Saved locally. Usage and billing are managed by Anthropic.")}</>}
                    {settings.provider === "gemini" && <><label>Model name</label><input value={settings.geminiModel} onChange={(e) => update("geminiModel", e.target.value)} />{renderApiKeyField("gemini", "Google Gemini API key", "Saved locally. Usage and billing are managed by Google.")}</>}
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
                    <label className="trust5-check"><input type="radio" name="site-mode" checked={settings.sitePermissionMode !== "allowlist"} onChange={() => update("sitePermissionMode", "any")} /> Work on any website</label>
                    <label className="trust5-check"><input type="radio" name="site-mode" checked={settings.sitePermissionMode === "allowlist"} onChange={() => update("sitePermissionMode", "allowlist")} /> Only work on websites I allow</label>
                    <p className="trust5-footnote">Trust5 asks Chrome for access to a single site only when you press Browser agent; the page controller is injected only after that grant. This Trust5 allowlist adds a second restriction: browser actions are blocked on unlisted domains. Subdomains of an allowed domain are included. You can revoke site access in Chrome's extension site-access controls.</p>
                    <div className="trust5-inline"><input aria-label="Domain to allow" value={siteDraft} onChange={(event) => setSiteDraft(event.target.value)} placeholder="example.com" onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addAllowedSite(); } }} /><button type="button" onClick={addAllowedSite} disabled={!siteDraft.trim()}>＋ Allow domain</button></div>
                    <div className="trust5-feature-list">{(settings.allowedSites || []).map((site) => <div className="trust5-feature-row" key={site}><strong>{site}</strong><button type="button" className="danger" onClick={() => update("allowedSites", settings.allowedSites.filter((item) => item !== site))}>Remove</button></div>)}{!settings.allowedSites?.length && <p className="trust5-footnote">No domains on your allowlist yet.</p>}</div>
                </section>
                <section id="keys" className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Local companion pairing</h2><p>Model API keys are configured beside each provider and model. This section is only for pairing the optional local companion service.</p></div></div>
                    {keyFields.filter((field) => field.key === "companion_token").map((field) => <div className="trust5-key-row" key={field.key}><div className="trust5-key-label"><strong>{field.label}</strong><small>{keys[field.key] ? "A key is saved" : "No key saved"}</small></div><input type="password" autoComplete="off" value={draftKeys[field.key] || ""} onChange={(e) => setDraftKeys((current) => ({ ...current, [field.key]: e.target.value }))} placeholder={keys[field.key] ? "Enter a replacement key" : "Paste API key"} />{keys[field.key] && <button type="button" className="danger" onClick={() => removeKey(field.key)} disabled={busy}>Remove</button>}</div>)}
                    <label>Companion implementation</label><select value={settings.companionApiMode === "platform" ? "platform" : "legacy"} onChange={(event) => updateCompanionMode(event.target.value)}><option value="legacy">Legacy local Companion · port 3216 · Ollama tasks and encrypted snapshot sync</option><option value="platform">Trust5 Platform Companion · port 43127 · persistent queue, Build and Swarm</option></select>
                    <label>Local Companion API URL</label><input type="url" value={settings.companionBaseUrl} onChange={(event) => update("companionBaseUrl", event.target.value)} placeholder={settings.companionApiMode === "platform" ? "http://127.0.0.1:43127" : "http://127.0.0.1:3216"} />
                    <div className="trust5-inline"><button type="button" className="secondary" onClick={pairAndVerifyCompanion} disabled={busy}>Save, authorize & test Companion</button><span role="status">{companionStatus}</span></div>
                    <div className="trust5-inline"><button type="button" className="secondary" onClick={scanLocalHost} disabled={settings.companionApiMode === "platform"}>Scan this paired PC (Legacy Companion)</button><span role="status">{diagnosticsStatus}</span></div>
                    {hostDiagnostics && <div className="trust5-feature-list"><strong>Local PC health snapshot · {new Date(hostDiagnostics.collectedAt).toLocaleString()}</strong><p>{hostDiagnostics.host.platform} {hostDiagnostics.host.architecture} · {hostDiagnostics.host.logicalCores} logical CPU cores{hostDiagnostics.host.cpuUsagePercent !== null ? " · " + hostDiagnostics.host.cpuUsagePercent + "% sampled CPU" : ""} · uptime {Math.floor(hostDiagnostics.host.uptimeSeconds / 3600)} h</p><p>Memory: {Math.round(hostDiagnostics.memory.availableBytes / 1024 ** 3 * 10) / 10} GiB available of {Math.round(hostDiagnostics.memory.totalBytes / 1024 ** 3 * 10) / 10} GiB ({hostDiagnostics.memory.availablePercent}%)</p><p>Local Ollama: {hostDiagnostics.localModelServer?.configured ? (hostDiagnostics.localModelServer.reachable ? "online" + (hostDiagnostics.localModelServer.version && hostDiagnostics.localModelServer.version !== "unknown" ? " · v" + hostDiagnostics.localModelServer.version : "") : "not responding") : "not configured on localhost"}</p>{hostDiagnostics.disk && <p>Home-volume disk: {Math.round(hostDiagnostics.disk.availableBytes / 1024 ** 3)} GiB available of {Math.round(hostDiagnostics.disk.totalBytes / 1024 ** 3)} GiB</p>}<ul>{hostDiagnostics.recommendations.map((item, index) => <li key={index}>{item}</li>)}</ul><small>{hostDiagnostics.scope}</small></div>}
                    {settings.companionApiMode !== "platform" ? <>
                        <label className="trust5-check"><input type="checkbox" checked={!!settings.profileSyncEnabled} onChange={(event) => update("profileSyncEnabled", event.target.checked)} /> Sync settings and provider keys as an encrypted snapshot on Save</label>
                        <p className="trust5-footnote">The Legacy Companion stores only AES-GCM encrypted data and cannot read your settings or API keys. Sync is opt-in and uses the pairing token as the encryption key. Other Trust5 installations can restore the snapshot only if they pair to the same local Companion. Settings also remain in Chrome storage during normal extension upgrades.</p>
                        <div className="trust5-inline"><button type="button" className="secondary" onClick={restoreProfileSync} disabled={!keys.companion_token}>Restore encrypted snapshot from Companion</button></div>
                    </> : <>
                        <p className="trust5-footnote">Platform profile backups include saved Preferences and provider credentials protected at rest with Windows DPAPI for this Windows user. They exclude chat history, projects, Knowledge Library files, and this machine's Companion token/URL. Backups are not portable to another Windows user or computer.</p>
                        <div className="trust5-inline"><button type="button" className="secondary" onClick={backupPlatformProfile} disabled={busy}>Back up profile to Windows vault</button><button type="button" className="secondary" onClick={restorePlatformProfile} disabled={busy}>Restore profile from Windows vault</button><span role="status">{profileVaultStatus}</span></div>
                    </>}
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
                        {settings.voiceProvider === "elevenlabs" && <><label>ElevenLabs Voice ID</label><input value={settings.elevenLabsVoiceId} onChange={(e) => update("elevenLabsVoiceId", e.target.value)} placeholder="Paste a voice ID from your ElevenLabs account" /><p className="trust5-footnote">Add your ElevenLabs API key just above. Voice generation is billed by ElevenLabs; this direct browser integration keeps the key in your local extension profile.</p></>}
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
                <section id="projects" className="trust5-card">
                    <div className="trust5-section-heading"><div><h2>Projects & persistent goal</h2><p>Project instructions and extracted file text stay in this browser profile and can inform new chat turns. They are shared context, not extra permissions.</p></div><span className="trust5-badge">{projects.length} projects</span></div>
                    <label>Active project</label><select value={activeProject?.id || ""} onChange={(event) => selectProject(event.target.value)}><option value="">No active project</option>{projects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
                    <label>Project name</label><input value={projectName} maxLength={80} onChange={(event) => setProjectName(event.target.value)} placeholder="e.g. Website redesign" />
                    <label>Project instructions</label><textarea rows="4" maxLength={8000} value={projectInstructions} onChange={(event) => setProjectInstructions(event.target.value)} placeholder="Goals, terminology, constraints and preferred outputs for this project." />
                    <div className="trust5-inline"><button type="button" onClick={saveProject} disabled={!projectName.trim()}>{activeProject ? "Save project" : "Create project"}</button><button type="button" className="secondary" onClick={() => { setActiveProject(null); setProjectName(""); setProjectInstructions(""); setProjectFiles([]); }}>＋ New project</button>{activeProject && <button type="button" className="danger" onClick={removeProject}>Delete project</button>}</div>
                    {activeProject && <><label>Add a reference file</label><input type="file" accept=".txt,.md,.csv,.json,.html,.pdf,.docx,.xlsx,.pptx" onChange={handleProjectFiles} /><p className="trust5-footnote">Trust5 extracts text locally before saving it. Original file bytes are not retained. Avoid adding secrets; project text may be sent to the selected AI provider when you chat.</p><div className="trust5-feature-list">{projectFiles.map((file) => <div className="trust5-feature-row" key={file.id}><div><strong>{file.name}</strong><p>{file.text.length.toLocaleString()} characters stored locally</p></div><button type="button" className="danger" onClick={async () => { await deleteProjectFile(file.id); await refreshProjects(activeProject.id); }}>Remove</button></div>)}{!projectFiles.length && <p className="trust5-footnote">No project references added yet.</p>}</div></>}
                    <label>Persistent assistant goal</label><textarea rows="3" maxLength={2000} value={assistantGoal} onChange={(event) => setAssistantGoal(event.target.value)} placeholder="A short-term goal to keep in mind across chat turns; clear it when complete." /><button type="button" className="secondary" onClick={saveAssistantGoal}>Save goal</button>
                    <p role="status" className="trust5-status">{projectStatus}</p>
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
                    <div className="trust5-section-heading"><div><h2>Scheduled routines</h2><p>Choose a review reminder or opt into a background text-only run. Background runs use your paired Companion's configured AI endpoint and cannot access apps, files, browser, desktop, connectors, or tools.</p></div><span className="trust5-badge">{reminders.length} active</span></div>
                    <label>Reminder title</label><input value={reminderTitle} maxLength={100} onChange={(e) => setReminderTitle(e.target.value)} placeholder="e.g. Weekly project review" />
                    <label>Workflow · optional for reminders, required for background runs</label><select value={reminderWorkflowId} onChange={(e) => setReminderWorkflowId(e.target.value)}><option value="">Reminder only</option>{workflows.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
                    <label>Run policy</label><select value={reminderExecutionMode} onChange={(e) => setReminderExecutionMode(e.target.value)}><option value="notify">Notify me to review · default</option><option value="text-only">Run workflow as a background text-only task</option></select>
                    {reminderExecutionMode === "text-only" && <p className="trust5-security-notice"><strong>Limited unattended mode.</strong> The routine prompt is sent to the AI endpoint configured in the Companion. This run has no tools or access to your apps, local files, browser, desktop, connectors, or credentials. Results are saved in the Companion task history. Use this only for prompts that need no external data or actions.</p>}
                    <div className="trust5-grid"><div><label>First run · your local time</label><input type="datetime-local" value={reminderWhen} onChange={(e) => setReminderWhen(e.target.value)} /></div><div><label>Repeat</label><select value={reminderRepeat} onChange={(e) => setReminderRepeat(e.target.value)}><option value="once">Once</option><option value="daily">Daily</option><option value="weekly">Weekly</option></select></div></div>
                    <div className="trust5-inline"><button type="button" onClick={createReminder} disabled={!reminderTitle.trim() || (reminderExecutionMode === "text-only" && !reminderWorkflowId)}>＋ Schedule routine</button><button type="button" className="secondary" onClick={async () => setRoutineRuns(await listScheduledRoutineRuns(true))}>Refresh run history</button></div>
                    <div className="trust5-feature-list">{reminders.map((item) => <div className="trust5-feature-row" key={item.id}><div><strong>{item.title}</strong><p>{new Date(item.when).toLocaleString()} · {item.repeat === "once" ? "once" : item.repeat} · {workflows.find((wf) => wf.id === item.workflowId)?.name || "reminder only"} · {item.executionMode === "text-only" ? "background text-only" : "review reminder"}</p></div><button type="button" className="danger" onClick={() => removeReminder(item.id)}>Remove</button></div>)}{!reminders.length && <p className="trust5-footnote">No scheduled routines.</p>}</div>
                    <h3>Recent routine runs</h3><div className="trust5-feature-list">{routineRuns.slice(0, 20).map((run) => <article className="trust5-feature-row" key={run.id}><div><strong>{run.title} · {run.status}</strong><p>{new Date(run.scheduledAt).toLocaleString()}{run.error ? " · " + run.error : ""}</p>{run.result && <details><summary>View text result</summary><pre>{run.result}</pre></details>}</div></article>)}{!routineRuns.length && <p className="trust5-footnote">No background routine runs yet.</p>}</div>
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
