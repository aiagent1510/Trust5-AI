import React, { useEffect, useRef, useState } from "react";
import ScoutPanel from "./ScoutPanel";
import SystemScannerPanel from "./SystemScannerPanel";
import "./Options.css";
import "./FreeApiDirectory.css";
import storageManager from "../services/storage/storageManager";
import { StorageCategoryEnum as C } from "../services/storage/enums";
import { listOllamaModels, listProviderModels, pullOllamaModel, testModelProfileCapabilities, evaluateTrust5Models } from "../services/ai/providerRouter";
import modelProfileUtils from "../services/ai/modelProfiles.cjs";
import { listMemories, importMemories } from "../services/memory/memoryStore";
import { exportProjectData, importProjectData } from "../services/projects/projectStore";
import { exportKnowledgeBase, importKnowledgeBase } from "../services/files/knowledgeBase";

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
    ollamaBaseUrl: "http://localhost:11434",
    openaiBaseUrl: "https://api.openai.com/v1",
    openaiModel: "gpt-6.2-sol",
    anthropicModel: "claude-sonnet-5-5",
    geminiModel: "gemini-3.8-flash",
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
    companionBaseUrl: DEFAULT_COMPANION_URL
};

const fallbackProviderNames = SUPPORTED_PROVIDERS;
const parseFallbackProviders = (value) => [...new Set(String(value || "").split(",").map((item) => item.trim().toLowerCase()).filter((item) => fallbackProviderNames.includes(item)))];
const localDateTimeValue = (date) => { const d = new Date(date); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };

const keyFields = [
    ...Object.entries(PROVIDER_DEFINITIONS)
        .filter(([, definition]) => definition.keyName)
        .map(([provider, definition]) => ({
            key: definition.keyName,
            label: definition.label + (definition.requiresKey ? " API key" : " API key (optional)"),
        })),
    { key: "companion", label: "Windows Companion pairing token" },
    { key: "live_voice", label: "Live voice server pairing token" },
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
    const [activeSettingsSection, setActiveSettingsSection] = useState("models");
    const [modelProfiles, setModelProfiles] = useState([]);
    const [newModelProvider, setNewModelProvider] = useState("ollama");
    const [profileTestStates, setProfileTestStates] = useState({});
    const [modelRanking, setModelRanking] = useState([]);
    const [rankingTask, setRankingTask] = useState("Research and compare the best options for this project");
    const [rankingBusy, setRankingBusy] = useState(false);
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
                loaded.compatibleEndpoints = { ...compatibleEndpointDefaults, ...(prefs.compatibleEndpoints || {}) };
                if (loaded.compatibleEndpoints[loaded.provider]) {
                    loaded.openaiBaseUrl = loaded.compatibleEndpoints[loaded.provider].baseUrl || loaded.openaiBaseUrl;
                    loaded.openaiModel = loaded.compatibleEndpoints[loaded.provider].model ?? loaded.openaiModel;
                }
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
            if (!release) { setAvailableRelease(null); setUpdateStatus("No Trust5 " + (settings.updateChannel === "beta" ? "beta" : "stable") + " releases have been published yet."); }
            else if (!isUpdateAvailable(installed, release)) { setAvailableRelease(null); setUpdateStatus("You have the latest published " + (settings.updateChannel === "beta" ? "beta" : "stable") + " release (installed extension version " + installed + ")."); }
            else { setAvailableRelease(release); setUpdateStatus("Trust5 " + release.tag_name + " is available. Review release notes and verify package SHA-256 before downloading."); }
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
    };

    const changeProfileProvider = (profileId, provider) => {
        updateModelProfile(profileId, getModelProfileDefaults(provider));
        setModels([]);
        setPullStatus("");
    };

    const addCatalogProvider = (entry) => {
        if (!entry || typeof entry !== "object" || !entry.id || !entry.name) {
            setStatus("Scout could not add that provider because its catalogue record is incomplete.");
            return;
        }
        const catalogId = String(entry.id).toLowerCase();
        const local = Array.isArray(entry.tags) && entry.tags.includes("local");
        const directProviders = new Set(["openai", "anthropic", "deepseek", "xai", "mistral", "groq", "openrouter", "together", "fireworks", "cerebras"]);
        const provider = catalogId === "ollama" ? "ollama" : directProviders.has(catalogId) ? catalogId : "openai-compatible";
        const id = "profile-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7);
        const profile = createModelProfile(provider, id, String(entry.name) + " model");
        const baseUrl = provider === "ollama"
            ? String(entry.baseUrl || profile.baseUrl).replace(/\/v1\/?$/i, "")
            : provider === "anthropic" ? profile.baseUrl : String(entry.baseUrl || profile.baseUrl);
        const keyName = provider === "openai-compatible"
            ? (catalogId === "google" ? "gemini" : local ? "" : "openai_compatible")
            : profile.keyName;
        const nextProfile = {
            ...profile,
            baseUrl,
            keyName,
            providerLabel: String(entry.name).slice(0, 100),
            requiresKey: local || provider === "ollama" ? false : true,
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

    const rankConfiguredModels = async () => {
        if (!modelProfiles.length) return;
        setRankingBusy(true);
        setModelRanking([]);
        setStatus("Testing saved model profiles. This sends small test prompts to each configured provider…");
        const controller = new AbortController();
        capabilityTestAbort.current = controller;
        try {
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
                    <button type="button" className={activeSettingsSection === "scout" ? "trust5-nav-item active" : "trust5-nav-item"} onClick={() => setActiveSettingsSection("scout")}>Scout & free APIs</button>
                    <button type="button" className={activeSettingsSection === "keys" ? "trust5-nav-item active" : "trust5-nav-item"} onClick={() => setActiveSettingsSection("keys")}>API keys</button>
                    <button type="button" className={activeSettingsSection === "companion" ? "trust5-nav-item active" : "trust5-nav-item"} onClick={() => setActiveSettingsSection("companion")}>Windows Companion</button>
                    <button type="button" className={activeSettingsSection === "system" ? "trust5-nav-item active" : "trust5-nav-item"} onClick={() => setActiveSettingsSection("system")}>System Scanner</button>
                    <button type="button" className={activeSettingsSection === "voice" ? "trust5-nav-item active" : "trust5-nav-item"} onClick={() => setActiveSettingsSection("voice")}>Voice & Memory</button>
                    <button type="button" className={activeSettingsSection === "backup" ? "trust5-nav-item active" : "trust5-nav-item"} onClick={() => setActiveSettingsSection("backup")}>Backup & Restore</button>
                </nav>
                <div className="trust5-nav-note">Your settings are stored in this Chrome profile.</div>
            </aside>
            <main className="trust5-main">
                <header className="trust5-header"><div><p className="trust5-eyebrow">TRUST5 SETTINGS</p><h1>{activeSettingsSection === "models" ? "Models & providers" : activeSettingsSection === "scout" ? "Scout & free APIs" : activeSettingsSection === "keys" ? "API keys" : activeSettingsSection === "companion" ? "Windows Companion" : activeSettingsSection === "system" ? "System Scanner" : "Voice & Memory"}</h1><p>{activeSettingsSection === "models" ? "Add model providers, discover the models available to your account, test them and choose which one Trust5 uses." : activeSettingsSection === "scout" ? "Research provider options, discover free-tier candidates and add verified endpoints to your model manager." : activeSettingsSection === "keys" ? "Manage provider credentials stored in this Chrome profile." : activeSettingsSection === "companion" ? "Connect Trust5 to the Windows Companion and control its task queue." : activeSettingsSection === "system" ? "Inspect the hardware, local AI models and development tools on this computer." : "Configure spoken responses, live voice, saved memory and response generation."}</p></div><span className="trust5-local-pill">LOCAL PROFILE</span></header>
                {activeSettingsSection === "system" && <SystemScannerPanel />}
                {activeSettingsSection === "scout" && <ScoutPanel onAddProvider={addCatalogProvider} hasActiveModel={!!activeProfile} activeModelName={activeProfile?.name || ""} />}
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
                        {activeProfile.requiresKey && !keys[profileKeyName(activeProfile)] && !draftKeys[profileKeyName(activeProfile)] && <div className="trust5-key-needed"><span>An API key is needed before Trust5 can discover and test this provider's models.</span><button type="button" className="secondary" onClick={() => setActiveSettingsSection("keys")}>Add API key</button></div>}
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
                        <div className="trust5-profile-test">
                            <button type="button" onClick={testCurrentModel} disabled={testingProfileId === activeProfile.id || busy || !activeProfile.model?.trim()}>{testingProfileId === activeProfile.id ? "Testing capabilities…" : "Test model capabilities"}</button>
                            {testingProfileId === activeProfile.id && <button type="button" onClick={cancelCapabilityTest}>Cancel test</button>}
                            <span role="status" aria-live="polite">{activeTestStatus || "Runs live text, tool-calling and vision checks. Results show what this exact model can actually do."}</span>
                        </div>
                        <p className="trust5-footnote">Changing a profile marks its previous test result as stale. Save settings to persist edits. Switching the active profile is applied immediately when the profile is valid.</p>
                        <p className="trust5-footnote">Screen Vision requires a vision-capable model. Text-only models may reject images. When a screenshot is attached, Trust5 sends it only to the active provider and disables automatic provider failover for that request.</p>
                    </div> : <p className="trust5-empty-profiles">No model profiles are configured. Select “Add model” to create one. Assistant chat will remain unavailable until a valid profile is saved.</p>}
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
                </section>}
                <div className="trust5-savebar"><span role="status">{status}</span><button type="button" onClick={save} disabled={busy}>{busy ? "Please wait…" : "Save settings"}</button></div>
                <p className="trust5-footnote">Provider availability, context length and file limits depend on the model and service. Local models keep inference on your machine; external providers receive the prompts you send them.</p>
            </main>
        </div>
    );
}
