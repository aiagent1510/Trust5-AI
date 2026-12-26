import React, { useEffect, useMemo, useState } from "react";
import storageManager from "../services/storage/storageManager";
import { StorageCategoryEnum as C } from "../services/storage/enums";
import { createProject, listProjects, updateProject, deleteProject } from "../services/projects/projectStore";
import { getGoal, setGoal } from "../services/goal/goalStore";
import { listMemories, addMemory, deleteMemory, updateMemory, exportMemories, importMemories } from "../services/memory/memoryStore";
import reminderScheduler from "../services/work/reminderScheduler.cjs";
import { listInboxItems, approveInboxRequest, declineInboxRequest } from "../services/work/approvalInboxStore";
import routineUtils from "../services/work/routines.cjs";
import { listMcpTools, validateMcpUrl } from "../services/work/mcpClient";
import { listConnectors, addConnector, removeConnector, checkAndMarkConnector } from "../services/connectors/connectorStore";
import growthInsights from "../services/work/growthInsights.cjs";
import chatHistory from "../services/work/chatHistory.cjs";
import providerCapabilities from "../services/ai/providerCapabilities.cjs";
import openApiDiscovery from "../services/ai/openApiDiscovery.cjs";
import githubApiDiscovery from "../services/ai/githubApiDiscovery.cjs";
import { requestOriginAccess, requestWebsiteAccess } from "../services/work/sitePermissionClient";
import { listCompanionAgentAdapters, runCompanionAgUiAgent, setCompanionSecret, runCompanionDiagnostics, planCompanionRepairs, applyCompanionRepair, listCompanionRecoveryJournal, DEFAULT_URL as DEFAULT_COMPANION_URL } from "../services/work/companionClient";
import "./PlatformWorkspacePanel.css";

const { buildGrowthSummary } = growthInsights;
const { listScheduledReminders, saveScheduledReminder, deleteScheduledReminder, pauseScheduledReminder, resumeScheduledReminder, listRoutineRuns } = reminderScheduler;
const { runStatusLabel, runTriggerLabel, formatDuration, routineNotice } = routineUtils;
const { summarizeChatHistory, getChatKeysOlderThan } = chatHistory;
const { PROVIDER_CAPABILITIES, getProviderCapabilities } = providerCapabilities;
const { safeHttpUrl, readResponseTextLimited, discoverOpenAiCompatibleApi } = openApiDiscovery;
const { parsePublicGitHubRepoUrl, findOpenApiSpecCandidates } = githubApiDiscovery;

const SECTIONS = [
    ["projects", "Projects"], ["memory", "Memory & goals"], ["agents", "Agents & skills"],
    ["reminders", "Routines"], ["inbox", "Needs you"], ["mcp", "MCP tools"], ["discovery", "API discovery"],
    ["history", "Chat history"], ["growth", "Growth"], ["connectors", "Connectors"], ["permissions", "Site access"], ["recovery", "Self-healing"],
];

function readUserData(key, fallback) {
    return storageManager.getValue(C.UserData, key).then((value) => value ?? fallback);
}
function writeUserData(key, value) {
    return storageManager.setValue(C.UserData, key, value);
}
function readSecretData(key, fallback) {
    return storageManager.getValue(C.ApiKeys, key).then((value) => value ?? fallback);
}

export default function PlatformWorkspacePanel() {
    const [section, setSection] = useState("projects");
    const [status, setStatus] = useState("");
    const [busy, setBusy] = useState(false);
    const [projects, setProjects] = useState([]);
    const [projectName, setProjectName] = useState("");
    const [projectInstructions, setProjectInstructions] = useState("");
    const [goal, setGoalState] = useState("");
    const [memories, setMemories] = useState([]);
    const [memoryDraft, setMemoryDraft] = useState("");
    const [memoryLabel, setMemoryLabel] = useState("");
    const [memoryQuery, setMemoryQuery] = useState("");
    const [editingMemoryId, setEditingMemoryId] = useState("");
    const [editingMemoryContent, setEditingMemoryContent] = useState("");
    const [editingMemoryLabel, setEditingMemoryLabel] = useState("");
    const [inboxItems, setInboxItems] = useState([]);
    const [routineRuns, setRoutineRuns] = useState([]);
    const [agents, setAgents] = useState([]);
    const [skills, setSkills] = useState([]);
    const [workflows, setWorkflows] = useState([]);
    const [profileName, setProfileName] = useState("");
    const [profileDescription, setProfileDescription] = useState("");
    const [skillName, setSkillName] = useState("");
    const [skillInstructions, setSkillInstructions] = useState("");
    const [workflowName, setWorkflowName] = useState("");
    const [workflowInstructions, setWorkflowInstructions] = useState("");
    const [reminders, setReminders] = useState([]);
    const [reminderTitle, setReminderTitle] = useState("");
    const [reminderWhen, setReminderWhen] = useState("");
    const [mcpServers, setMcpServers] = useState([]);
    const [mcpTokens, setMcpTokens] = useState({});
    const [mcpName, setMcpName] = useState("");
    const [mcpUrl, setMcpUrl] = useState("");
    const [mcpToken, setMcpToken] = useState("");
    const [mcpResults, setMcpResults] = useState({});
    const [apiSpecUrl, setApiSpecUrl] = useState("");
    const [apiResult, setApiResult] = useState(null);
    const [githubUrl, setGithubUrl] = useState("");
    const [githubCandidates, setGithubCandidates] = useState([]);
    const [historyQuery, setHistoryQuery] = useState("");
    const [historyItems, setHistoryItems] = useState([]);
    const [retentionDays, setRetentionDays] = useState("90");
    const [growth, setGrowth] = useState(null);
    const [connectors, setConnectors] = useState([]);
    const [grantedOrigins, setGrantedOrigins] = useState([]);
    const [siteUrl, setSiteUrl] = useState("");
    const [sitePermissionStatus, setSitePermissionStatus] = useState("");
    const [companionBaseUrl, setCompanionBaseUrl] = useState(DEFAULT_COMPANION_URL);
    const [agentCatalog, setAgentCatalog] = useState([]);
    const [agentEndpoint, setAgentEndpoint] = useState("");
    const [agentName, setAgentName] = useState("External AG-UI agent");
    const [agentSecretName, setAgentSecretName] = useState("");
    const [agentSecret, setAgentSecret] = useState("");
    const [agentRunStatus, setAgentRunStatus] = useState("");
    const [diagnosticReport, setDiagnosticReport] = useState(null);
    const [repairPlans, setRepairPlans] = useState([]);
    const [recoveryEvents, setRecoveryEvents] = useState([]);
    const [connectorName, setConnectorName] = useState("");
    const [connectorUrl, setConnectorUrl] = useState("");
    const [capabilityProvider, setCapabilityProvider] = useState("openai");

    const refreshPermissions = async () => {
        const permissions = await chrome.permissions.getAll();
        setGrantedOrigins(Array.isArray(permissions.origins) ? permissions.origins : []);
    };

    const refresh = async () => {
        const [projectRows, goalValue, memoryRows, reminderRows, agentRows, skillRows, workflowRows, mcpRows, connectorRows, mcpTokenMap, agentRowsRemote, journalRows, inboxRows, runRows, companionUrl] = await Promise.all([
            listProjects().catch(() => []), getGoal().catch(() => ""), listMemories().catch(() => []),
            listScheduledReminders().catch(() => []), readUserData("userAgents", []), readUserData("userSkills", []),
            readUserData("pinnedWorkflows", []), readUserData("mcpServers", []), listConnectors().catch(() => []), readSecretData("mcpServerTokens", {}), listCompanionAgentAdapters().catch(() => []), listCompanionRecoveryJournal().catch(() => []),
            listInboxItems().catch(() => []), listRoutineRuns(undefined, 100).catch(() => []),
            storageManager.getValue(C.Preferences, "companionBaseUrl").catch(() => DEFAULT_COMPANION_URL),
        ]);
        setProjects(projectRows); setGoalState(goalValue); setMemories(memoryRows); setReminders(reminderRows);
        setInboxItems(Array.isArray(inboxRows) ? inboxRows : []); setRoutineRuns(Array.isArray(runRows) ? runRows : []);
        await refreshPermissions().catch(() => {});
        setAgents(Array.isArray(agentRows) ? agentRows : []); setSkills(Array.isArray(skillRows) ? skillRows : []);
        setWorkflows(Array.isArray(workflowRows) ? workflowRows : []); setMcpServers(Array.isArray(mcpRows) ? mcpRows : []);
        setConnectors(Array.isArray(connectorRows) ? connectorRows : []); setMcpTokens(mcpTokenMap && typeof mcpTokenMap === "object" ? mcpTokenMap : {}); setAgentCatalog(Array.isArray(agentRowsRemote) ? agentRowsRemote : []); setRecoveryEvents(Array.isArray(journalRows) ? journalRows.slice(-30).reverse() : []); setCompanionBaseUrl(companionUrl || DEFAULT_COMPANION_URL);
    };

    useEffect(() => { refresh().catch((error) => setStatus(error.message)); }, []);
    useEffect(() => {
        if (section !== "history" && section !== "growth") return;
        chrome.storage.local.get(null, (storage) => {
            if (chrome.runtime.lastError) { setStatus(chrome.runtime.lastError.message); return; }
            setHistoryItems(summarizeChatHistory(storage, historyQuery));
            setGrowth(buildGrowthSummary(storage));
        });
    }, [section, historyQuery]);

    const selectedCapability = useMemo(() => getProviderCapabilities(capabilityProvider), [capabilityProvider]);
    const visibleMemories = useMemo(() => {
        const text = String(memoryQuery || "").toLowerCase();
        return memories.filter((memory) => !text || [memory.label, memory.content, memory.text].join(" ").toLowerCase().includes(text));
    }, [memories, memoryQuery]);

    const run = async (label, action) => {
        setBusy(true); setStatus(label + "…");
        try { const result = await action(); await refresh(); setStatus(label + " completed."); return result; }
        catch (error) { setStatus(label + " failed: " + (error?.message || String(error))); return null; }
        finally { setBusy(false); }
    };


    const grantWebsiteAccess = () => run("Granting website access", async () => {
        const result = await requestWebsiteAccess(siteUrl.trim());
        setSitePermissionStatus("Granted " + result.originPattern + " · injected into " + result.injectedCount + " open tab(s).");
        setSiteUrl("");
        await refreshPermissions();
        return result;
    });
    const revokeWebsiteAccess = (originPattern) => run("Revoking website access", async () => {
        if (!window.confirm("Revoke Trust5 access to " + originPattern + "? Browser controls on that site will be cleaned up.")) return null;
        const removed = await chrome.permissions.remove({ origins: [originPattern] });
        if (!removed) throw new Error("Chrome did not remove this site permission.");
        await refreshPermissions();
        return removed;
    });
    const createNewProject = () => run("Creating project", async () => {
        if (!projectName.trim()) throw new Error("Enter a project name.");
        const project = await createProject(projectName.trim(), projectInstructions.trim());
        setProjectName(""); setProjectInstructions(""); return project;
    });
    const saveGoal = () => run("Saving goal", () => setGoal(goal));
    const runExternalAgent = () => run("Running external agent", async () => {
        if (!agentEndpoint.trim()) throw new Error("Enter the external agent HTTPS endpoint.");
        if (agentSecretName.trim() && !/^agent_[A-Za-z0-9_-]{1,48}$/.test(agentSecretName.trim())) throw new Error("Secret name must start with agent_ and contain only letters, numbers, underscores or hyphens.");
        await requestOriginAccess(companionBaseUrl || DEFAULT_COMPANION_URL);
        if (agentSecret.trim()) await setCompanionSecret(agentSecretName.trim(), agentSecret.trim());
        const input = { threadId: crypto.randomUUID(), runId: crypto.randomUUID(), messages: [{ id: crypto.randomUUID(), role: "user", content: "Reply with a short greeting and identify your agent runtime." }] };
        const result = await runCompanionAgUiAgent(agentEndpoint.trim(), input, { secretName: agentSecretName.trim() || null, name: agentName.trim() || "External AG-UI agent" });
        setAgentRunStatus(result.failed ? "Agent returned an error event." : "Agent run completed · " + result.eventCount + " events received.");
        setAgentSecret("");
        return result;
    });
    const runDiagnostics = () => run("Running Companion diagnostics", async () => {
        await requestOriginAccess(DEFAULT_COMPANION_URL);
        const report = await runCompanionDiagnostics(); setDiagnosticReport(report); setRepairPlans([]); return report;
    });
    const planRecovery = () => run("Planning recovery", async () => {
        if (!diagnosticReport?.id) throw new Error("Run diagnostics first.");
        await requestOriginAccess(DEFAULT_COMPANION_URL);
        const plans = await planCompanionRepairs(diagnosticReport.id); setRepairPlans(plans); return plans;
    });
    const applyRecovery = (repair) => run("Applying approved repair", async () => {
        await requestOriginAccess(DEFAULT_COMPANION_URL);
        if (!window.confirm("Apply this repair? Trust5 will record the action and attempt rollback if it fails.")) return null;
        return applyCompanionRepair(repair.id, true);
    });
    const saveMemory = () => run("Saving memory", async () => {
        if (!memoryDraft.trim()) throw new Error("Enter a memory note.");
        const result = await addMemory(memoryDraft.trim(), memoryLabel.trim()); setMemoryDraft(""); setMemoryLabel(""); return result;
    });
    const startEditMemory = (memory) => {
        setEditingMemoryId(memory.id); setEditingMemoryContent(memory.content || ""); setEditingMemoryLabel(memory.label || "");
    };
    const saveMemoryEdit = () => run("Updating memory", async () => {
        if (!editingMemoryId || !editingMemoryContent.trim()) throw new Error("Enter the memory note text.");
        const result = await updateMemory(editingMemoryId, editingMemoryContent.trim(), editingMemoryLabel.trim());
        setEditingMemoryId(""); setEditingMemoryContent(""); setEditingMemoryLabel(""); return result;
    });
    const exportMemoryFile = () => run("Exporting memory", async () => {
        const payload = await exportMemories();
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url; link.download = "trust5-memory-backup.json";
        document.body.appendChild(link); link.click(); link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        return payload;
    });
    const importMemoryFile = async (file) => {
        if (!file) return;
        await run("Importing memory", async () => {
            let payload;
            try { payload = JSON.parse(await file.text()); } catch (_) { throw new Error("Choose a Trust5 memory backup JSON file."); }
            return importMemories(payload);
        });
    };
    const approveInboxItem = (item) => run("Approving parked request", async () => {
        if (!window.confirm("Approve this one action once? \"" + (item.label || item.toolName) + "\" on " + item.origin)) return null;
        const result = await approveInboxRequest(item.id);
        if (!result) throw new Error("This request has expired or was already handled.");
        setStatus("Approved for one matching action: " + result.title + " The grant is single-use and matches only this site, tool and button label.");
        return result;
    });
    const declineInboxItem = (item) => run("Declining parked request", () => declineInboxRequest(item.id));
    const saveAgent = () => run("Saving assistant profile", async () => {
        if (!profileName.trim()) throw new Error("Enter a profile name.");
        const next = [...agents, { id: crypto.randomUUID(), name: profileName.trim(), description: profileDescription.trim() }];
        await writeUserData("userAgents", next); setAgents(next); setProfileName(""); setProfileDescription("");
    });
    const saveSkill = () => run("Saving skill", async () => {
        if (!skillName.trim() || !skillInstructions.trim()) throw new Error("Enter both a skill name and its instructions.");
        const next = [...skills, { id: crypto.randomUUID(), name: skillName.trim(), description: skillInstructions.trim(), instructions: skillInstructions.trim() }];
        await writeUserData("userSkills", next); setSkills(next); setSkillName(""); setSkillInstructions("");
    });
    const saveWorkflow = () => run("Saving workflow", async () => {
        if (!workflowName.trim() || !workflowInstructions.trim()) throw new Error("Enter a workflow name and instructions.");
        const next = [...workflows, { id: crypto.randomUUID(), name: workflowName.trim(), instructions: workflowInstructions.trim(), updatedAt: new Date().toISOString() }];
        await writeUserData("pinnedWorkflows", next); setWorkflows(next); setWorkflowName(""); setWorkflowInstructions("");
    });
    const createReminder = () => run("Scheduling reminder", async () => {
        if (!reminderTitle.trim() || !reminderWhen) throw new Error("Enter a title and date/time.");
        const result = await saveScheduledReminder({ title: reminderTitle, when: new Date(reminderWhen).toISOString() });
        setReminderTitle(""); setReminderWhen(""); return result;
    });
    const addMcpServer = () => run("Adding MCP server", async () => {
        const url = validateMcpUrl(mcpUrl);
        if (!mcpName.trim()) throw new Error("Enter a server name.");
        const id = crypto.randomUUID();
        const next = [...mcpServers.filter((item) => item.url !== url), { id, name: mcpName.trim(), url }];
        const nextTokens = { ...mcpTokens };
        for (const previous of mcpServers.filter((item) => item.url === url)) delete nextTokens[previous.id];
        if (mcpToken.trim()) nextTokens[id] = mcpToken.trim();
        await writeUserData("mcpServers", next);
        await storageManager.setValue(C.ApiKeys, "mcpServerTokens", nextTokens);
        setMcpServers(next); setMcpTokens(nextTokens); setMcpName(""); setMcpUrl(""); setMcpToken("");
    });
    const discoverMcpTools = async (server) => {
        setBusy(true); setStatus("Connecting to " + server.name + "…");
        try { await requestOriginAccess(server.url); const result = await listMcpTools({ ...server, token: mcpTokens[server.id] || "" }); setMcpResults((current) => ({ ...current, [server.id]: result.tools || result })); setStatus("MCP tools loaded for " + server.name + "."); }
        catch (error) { setStatus("MCP discovery failed: " + error.message); }
        finally { setBusy(false); }
    };
    const discoverOpenApi = async () => {
        setBusy(true); setStatus("Validating API specification…"); setApiResult(null);
        try {
            const url = safeHttpUrl(apiSpecUrl);
            await requestOriginAccess(url.origin);
            const response = await fetch(url.toString(), { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(20000) });
            if (!response.ok) throw new Error("Specification request returned HTTP " + response.status + ".");
            const raw = await readResponseTextLimited(response);
            const parsed = discoverOpenAiCompatibleApi(JSON.parse(raw), url.toString());
            setApiResult(parsed); setStatus("API specification analysed. Review the endpoint before adding it as a provider.");
        } catch (error) { setStatus("API discovery failed: " + error.message); }
        finally { setBusy(false); }
    };
    const discoverGithubSpec = async () => {
        setBusy(true); setStatus("Checking public GitHub repository…"); setGithubCandidates([]);
        try {
            const repo = parsePublicGitHubRepoUrl(githubUrl);
            const response = await fetch(repo.apiBase + "/contents", { headers: { Accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(20000) });
            if (!response.ok) throw new Error("GitHub returned HTTP " + response.status + ".");
            const candidates = findOpenApiSpecCandidates(await response.json());
            setGithubCandidates(candidates); setStatus(candidates.length ? "Found candidate API specifications. Open one and review it before connecting." : "No root-level OpenAPI specification found.");
        } catch (error) { setStatus("GitHub discovery failed: " + error.message); }
        finally { setBusy(false); }
    };
    const deleteOldChats = () => {
        chrome.storage.local.get(null, (storage) => {
            const targets = getChatKeysOlderThan(storage, Number(retentionDays));
            if (!targets.length) { setStatus("No conversations are older than " + retentionDays + " days."); return; }
            if (!window.confirm("Delete " + targets.length + " conversations older than " + retentionDays + " days? This cannot be undone.")) return;
            chrome.storage.local.remove(targets, () => {
                if (chrome.runtime.lastError) setStatus("Could not delete chat history: " + chrome.runtime.lastError.message);
                else { setStatus("Deleted " + targets.length + " old conversations."); setHistoryItems([]); }
            });
        });
    };

    return <div className="trust5-platform-panel">
        <div className="trust5-platform-intro"><div><span className="trust5-platform-eyebrow">TRUST5 WORKSPACE</span><h2>Projects, agents and tools</h2><p>Bring the wider Trust5 platform together: persistent projects, saved assistants, memory, scheduled work, MCP connections and local discovery.</p></div><button type="button" className="secondary" onClick={() => refresh().then(() => setStatus("Workspace refreshed."))} disabled={busy}>Refresh workspace</button></div>
        <nav className="trust5-platform-tabs" aria-label="Workspace sections">{SECTIONS.map(([id, label]) => <button type="button" key={id} className={section === id ? "active" : ""} onClick={() => setSection(id)}>{label}</button>)}</nav>
        <p className="trust5-platform-status" role="status" aria-live="polite">{status}</p>

        {section === "projects" && <section className="trust5-platform-card">
            <h3>Project intelligence</h3><p>Keep a project goal, instructions and history together instead of repeating context in every conversation.</p>
            <div className="trust5-platform-form"><label>Project name<input value={projectName} onChange={(e) => setProjectName(e.target.value)} placeholder="e.g. Trust5 platform rebuild" /></label><label>Project instructions<textarea value={projectInstructions} onChange={(e) => setProjectInstructions(e.target.value)} rows="3" placeholder="Goals, constraints, preferred tools and acceptance criteria" /></label><button onClick={createNewProject} disabled={busy}>Create project</button></div>
            <div className="trust5-platform-list">{projects.map((project) => <article key={project.id}><div><strong>{project.name}</strong><small>{project.instructions || "No project instructions yet."}</small></div><button className="danger" onClick={() => run("Deleting project", () => deleteProject(project.id))} disabled={busy}>Delete</button></article>)}{!projects.length && <p className="empty">No projects created yet.</p>}</div>
        </section>}

        {section === "memory" && <section className="trust5-platform-card">
            <h3>Trust5 Memory and current goal</h3><p>Save explicit notes and a current goal. These stay in your local Trust5 profile. Add, search, edit, delete, export and import your notes here.</p>
            <label>Current assistant goal<textarea rows="3" value={goal} onChange={(e) => setGoalState(e.target.value)} placeholder="What should Trust5 help you achieve?" /></label><button onClick={saveGoal} disabled={busy}>Save goal</button>
            <div className="trust5-platform-divider" />
            <label>New memory label (optional)<input value={memoryLabel} onChange={(e) => setMemoryLabel(e.target.value)} placeholder="Preference, project fact, instruction…" maxLength={120} /></label>
            <label>New memory note<textarea rows="3" value={memoryDraft} onChange={(e) => setMemoryDraft(e.target.value)} placeholder="A useful preference, project fact or instruction to retain" /></label><button onClick={saveMemory} disabled={busy}>Save memory</button>
            <div className="trust5-platform-divider" />
            <label>Search memories<input type="search" value={memoryQuery} onChange={(e) => setMemoryQuery(e.target.value)} placeholder="Search labels and note text…" /></label>
            <div className="actions"><button className="secondary" onClick={exportMemoryFile} disabled={busy || !memories.length}>Export JSON</button><label className="secondary">Import JSON<input type="file" accept=".json,application/json" hidden onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; importMemoryFile(file); }} /></label></div>
            <div className="trust5-platform-list">{visibleMemories.map((memory) => <article key={memory.id}>
                {editingMemoryId === memory.id ? <div><label>Label<input value={editingMemoryLabel} onChange={(e) => setEditingMemoryLabel(e.target.value)} maxLength={120} /></label><label>Note<textarea rows="3" value={editingMemoryContent} onChange={(e) => setEditingMemoryContent(e.target.value)} /></label><div className="actions"><button onClick={saveMemoryEdit} disabled={busy}>Save changes</button><button className="secondary" onClick={() => setEditingMemoryId("")}>Cancel</button></div></div> : <div><strong>{memory.label || memory.title || "Memory note"}</strong><small>{memory.content || memory.text || ""}</small></div>}
                {editingMemoryId !== memory.id && <div className="actions"><button className="secondary" onClick={() => startEditMemory(memory)} disabled={busy}>Edit</button><button className="danger" onClick={() => run("Deleting memory", () => deleteMemory(memory.id))} disabled={busy}>Delete</button></div>}
            </article>)}{!visibleMemories.length && <p className="empty">{memories.length ? "No memory notes match that search." : "No memory notes saved."}</p>}</div>
        </section>}

        {section === "agents" && <section className="trust5-platform-grid">
            <div className="trust5-platform-card"><h3>Custom assistant profiles</h3><p>Save reusable role descriptions. These guide responses; they do not grant extra permissions.</p><label>Profile name<input value={profileName} onChange={(e) => setProfileName(e.target.value)} placeholder="Research analyst" /></label><label>Description<textarea rows="3" value={profileDescription} onChange={(e) => setProfileDescription(e.target.value)} placeholder="What this assistant should specialise in" /></label><button onClick={saveAgent} disabled={busy}>Save profile</button><div className="trust5-platform-list">{agents.map((item) => <article key={item.id}><div><strong>{item.name}</strong><small>{item.description}</small></div><button className="danger" onClick={() => run("Removing profile", async () => { const next = agents.filter((x) => x.id !== item.id); await writeUserData("userAgents", next); setAgents(next); })}>Remove</button></article>)}</div></div>
            <div className="trust5-platform-card"><h3>Reusable assistant skills</h3><p>Store task-specific instructions for use in future conversations.</p><label>Skill name<input value={skillName} onChange={(e) => setSkillName(e.target.value)} placeholder="SEO audit" /></label><label>Skill instructions<textarea rows="4" value={skillInstructions} onChange={(e) => setSkillInstructions(e.target.value)} placeholder="Describe the steps, checks and output expected" /></label><button onClick={saveSkill} disabled={busy}>Save skill</button><div className="trust5-platform-list">{skills.map((item) => <article key={item.id}><div><strong>{item.name}</strong><small>{item.description || item.instructions}</small></div><button className="danger" onClick={() => run("Removing skill", async () => { const next = skills.filter((x) => x.id !== item.id); await writeUserData("userSkills", next); setSkills(next); })}>Remove</button></article>)}</div></div>
            <div className="trust5-platform-card"><h3>Reusable workflows</h3><p>Keep repeatable instructions ready to reuse.</p><label>Workflow name<input value={workflowName} onChange={(e) => setWorkflowName(e.target.value)} placeholder="Weekly site review" /></label><label>Workflow instructions<textarea rows="4" value={workflowInstructions} onChange={(e) => setWorkflowInstructions(e.target.value)} placeholder="Steps, checks and expected deliverables" /></label><button onClick={saveWorkflow} disabled={busy}>Save workflow</button><div className="trust5-platform-list">{workflows.map((item) => <article key={item.id}><div><strong>{item.name}</strong><small>{item.instructions}</small></div><button className="danger" onClick={() => run("Removing workflow", async () => { const next = workflows.filter((x) => x.id !== item.id); await writeUserData("pinnedWorkflows", next); setWorkflows(next); })}>Remove</button></article>)}</div></div>
        </section>}


            <div className="trust5-platform-card"><h3>External agent connections</h3><p>Connect an AG-UI compatible agent over HTTPS. Remote credentials are stored in the Windows Companion DPAPI vault, not in the browser settings store.</p><div className="trust5-platform-list">{agentCatalog.map((item) => <article key={item.id}><div><strong>{item.name}</strong><small>{item.protocol} · {item.capabilities.join(" · ")}</small></div></article>)}{!agentCatalog.length && <p className="empty">Pair the Windows Companion to load its agent adapter catalogue.</p>}</div><label>Agent name<input value={agentName} onChange={(e) => setAgentName(e.target.value)} /></label><label>Agent endpoint<input value={agentEndpoint} onChange={(e) => setAgentEndpoint(e.target.value)} placeholder="https://agent.example/ag-ui" /></label><label>Credential name<input value={agentSecretName} onChange={(e) => setAgentSecretName(e.target.value)} placeholder="agent_myagent" /></label><label>Agent bearer token (optional)<input type="password" autoComplete="off" value={agentSecret} onChange={(e) => setAgentSecret(e.target.value)} placeholder="Saved to the protected Windows vault" /></label><button onClick={runExternalAgent} disabled={busy || !agentEndpoint.trim()}>Test external agent</button><p className="trust5-platform-status">{agentRunStatus}</p></div>

        {section === "reminders" && <section className="trust5-platform-card"><h3>Scheduled routines</h3><p>Routines are scheduled locally by Chrome alarms. They show a reminder notification and never run external actions by themselves. Pause or resume a routine, and see its last runs below. A missed run while Chrome was closed is counted and caught up once. A failed run is retried once after 5 minutes.</p><div className="trust5-platform-form"><label>Routine title<input value={reminderTitle} onChange={(e) => setReminderTitle(e.target.value)} placeholder="Review the project plan" /></label><label>When<input type="datetime-local" value={reminderWhen} onChange={(e) => setReminderWhen(e.target.value)} /></label><button onClick={createReminder} disabled={busy}>Schedule routine</button></div><div className="trust5-platform-list">{reminders.map((item) => { const runs = routineRuns.filter((run) => run.taskId === item.id).slice(0, 5); const latest = runs[0] || null; const notice = routineNotice(latest); return <article key={item.id}><div><strong>{item.title}</strong><small>{new Date(item.when).toLocaleString()} · {item.repeat || "once"}{item.paused ? " · paused" : ""}{item.missedRuns ? " · " + item.missedRuns + " missed run(s)" : ""}</small>{notice && <small role="status">{notice}</small>}{runs.map((run) => <small key={run.id}>{new Date(run.startedAt).toLocaleString()} · {runStatusLabel(run)} · {runTriggerLabel(run)}{run.attempt === 2 ? " (attempt 2)" : ""} · {formatDuration(run.durationMs)}{run.summary ? " · " + run.summary : ""}</small>)}{!runs.length && <small>No runs logged yet.</small>}</div><div className="actions">{item.paused ? <button className="secondary" onClick={() => run("Resuming routine", () => resumeScheduledReminder(item.id))} disabled={busy}>Resume</button> : <button className="secondary" onClick={() => run("Pausing routine", () => pauseScheduledReminder(item.id))} disabled={busy}>Pause</button>}<button className="danger" onClick={() => run("Deleting reminder", () => deleteScheduledReminder(item.id))}>Delete</button></div></article>; })}{!reminders.length && <p className="empty">No reminders scheduled.</p>}</div></section>}

        {section === "inbox" && <section className="trust5-platform-card"><h3>Needs you · approval inbox</h3><p>Questions parked by unattended runs wait here for a person. Trust5 never self-approves. Approving grants exactly one action matching the site, tool and button label shown on the card. Declining removes the request and runs nothing. Requests expire after 24 hours.</p><div className="trust5-platform-list">{inboxItems.map((item) => <article key={item.id}><div><strong>{item.label || item.toolName} · {item.origin}</strong><small>{item.taskName} · tool {item.toolName}{item.sensitive ? " · sensitive" : ""} · {new Date(item.createdAt).toLocaleString()}</small>{item.why && <small>{item.why}</small>}{item.url && <small>{item.url}</small>}</div><div className="actions"><button onClick={() => approveInboxItem(item)} disabled={busy}>Approve once</button><button className="danger" onClick={() => declineInboxItem(item)} disabled={busy}>Decline</button></div></article>)}{!inboxItems.length && <p className="empty">Nothing needs you right now.</p>}</div></section>}

        {section === "mcp" && <section className="trust5-platform-card"><h3>MCP tool servers</h3><p>Register an MCP server and inspect its advertised tools. Trust5 does not execute tools during discovery; tool calls must be explicitly approved in a conversation.</p><div className="trust5-platform-form"><label>Server name<input value={mcpName} onChange={(e) => setMcpName(e.target.value)} placeholder="My MCP server" /></label><label>HTTPS server URL<input value={mcpUrl} onChange={(e) => setMcpUrl(e.target.value)} placeholder="https://example.com/mcp" /></label><label>Bearer token (optional)<input type="password" autoComplete="off" value={mcpToken} onChange={(e) => setMcpToken(e.target.value)} placeholder="Stored in encrypted API-key storage" /></label><button onClick={addMcpServer} disabled={busy}>Add MCP server</button></div><div className="trust5-platform-list">{mcpServers.map((server) => <article key={server.id}><div><strong>{server.name}</strong><small>{server.url}</small>{(mcpResults[server.id] || []).map((tool) => <small key={tool.name}>• {tool.name} — {tool.description || "No description"}</small>)}</div><div className="actions"><button className="secondary" onClick={() => discoverMcpTools(server)} disabled={busy}>Discover tools</button><button className="danger" onClick={() => run("Removing MCP server", async () => { const next = mcpServers.filter((x) => x.id !== server.id); const tokens = { ...mcpTokens }; delete tokens[server.id]; await writeUserData("mcpServers", next); await storageManager.setValue(C.ApiKeys, "mcpServerTokens", tokens); setMcpServers(next); setMcpTokens(tokens); })}>Remove</button></div></article>)}{!mcpServers.length && <p className="empty">No MCP servers configured.</p>}</div></section>}

        {section === "discovery" && <section className="trust5-platform-grid">
            <div className="trust5-platform-card"><h3>OpenAPI provider discovery</h3><p>Inspect an OpenAPI 3 JSON specification and identify supported OpenAI-compatible endpoints. This does not save or activate the provider automatically.</p><label>Specification URL<input value={apiSpecUrl} onChange={(e) => setApiSpecUrl(e.target.value)} placeholder="https://provider.example/openapi.json" /></label><button onClick={discoverOpenApi} disabled={busy || !apiSpecUrl.trim()}>Analyse API specification</button>{apiResult && <pre className="trust5-platform-result">{JSON.stringify(apiResult, null, 2)}</pre>}</div>
            <div className="trust5-platform-card"><h3>Public GitHub API discovery</h3><p>Search a public repository root for a checked-in OpenAPI specification. No credentials or repository secrets are collected.</p><label>GitHub repository URL<input value={githubUrl} onChange={(e) => setGithubUrl(e.target.value)} placeholder="https://github.com/owner/repository" /></label><button onClick={discoverGithubSpec} disabled={busy || !githubUrl.trim()}>Find API specifications</button>{githubCandidates.map((item) => <p key={item.path}><a href={item.downloadUrl} target="_blank" rel="noreferrer">{item.path}</a></p>)}</div>
            <div className="trust5-platform-card"><h3>Provider capability reference</h3><p>Protocol support describes Trust5's adapter, not a guarantee that every model or account supports every capability.</p><label>Provider<select value={capabilityProvider} onChange={(e) => setCapabilityProvider(e.target.value)}>{Object.keys(PROVIDER_CAPABILITIES).map((key) => <option key={key} value={key}>{key}</option>)}</select></label><pre className="trust5-platform-result">{JSON.stringify(selectedCapability, null, 2)}</pre></div>
        </section>}

        {section === "history" && <section className="trust5-platform-card"><h3>Chat history and retention</h3><p>Search local conversations by their message content. Deletion is permanent and requires confirmation.</p><label>Search conversations<input value={historyQuery} onChange={(e) => setHistoryQuery(e.target.value)} placeholder="Search messages…" /></label><div className="trust5-platform-list">{historyItems.map((item) => <article key={item.key}><div><strong>{item.title}</strong><small>{item.messageCount} messages · {item.snippet}</small></div></article>)}{!historyItems.length && <p className="empty">No matching conversations.</p>}</div><div className="trust5-platform-divider" /><label>Retention age in days<input type="number" min="1" max="3650" value={retentionDays} onChange={(e) => setRetentionDays(e.target.value)} /></label><button className="danger" onClick={deleteOldChats} disabled={!Number(retentionDays) || Number(retentionDays) < 1}>Delete conversations older than this</button></section>}

        {section === "growth" && <section className="trust5-platform-card"><h3>Growth journal</h3><p>Private local summary based on your saved Trust5 conversation metadata. No conversation text is uploaded.</p>{growth ? <div className="trust5-growth-stats"><div><strong>{growth.sessionCount}</strong><small>Conversations</small></div><div><strong>{growth.userMessageCount}</strong><small>Your messages</small></div><div><strong>{growth.activeDayCount}</strong><small>Active days / year</small></div><div><strong>{growth.streakDays}</strong><small>Current streak</small></div></div> : <p className="empty">Open this section to calculate your local activity summary.</p>}</section>}



        {section === "permissions" && <section className="trust5-platform-card"><h3>Per-site browser access</h3><p>Trust5 no longer has permanent access to every website. Grant only the sites where you want page reading and browser automation. Chrome controls the permission, and revoking it stops Trust5's page controls on that site.</p><div className="trust5-platform-form"><label>Website URL<input value={siteUrl} onChange={(e) => setSiteUrl(e.target.value)} placeholder="https://example.com" /></label><button onClick={grantWebsiteAccess} disabled={busy || !siteUrl.trim()}>Grant access to this website</button></div>{sitePermissionStatus && <p className="trust5-platform-status" role="status">{sitePermissionStatus}</p>}<div className="trust5-platform-list">{grantedOrigins.map((origin) => <article key={origin}><div><strong>{origin}</strong><small>Optional host permission granted in Chrome</small></div><button className="danger" onClick={() => revokeWebsiteAccess(origin)} disabled={busy}>Revoke</button></article>)}{!grantedOrigins.length && <p className="empty">No website permissions granted yet. Trust5 can still use local features and configured provider endpoints after you grant them.</p>}</div></section>}

        {section === "recovery" && <section className="trust5-platform-card"><h3>Companion diagnostics and recovery</h3><p>Run read-only checks against the task store, paired network inventory and local system scanner. Any future repair action must be explicitly approved and is journalled.</p><div className="actions"><button onClick={runDiagnostics} disabled={busy}>Run diagnostics</button><button className="secondary" onClick={planRecovery} disabled={busy || !diagnosticReport?.id}>Plan repairs</button></div>{diagnosticReport && <div className="trust5-platform-list"><article><div><strong>Report · {diagnosticReport.status}</strong><small>{new Date(diagnosticReport.createdAt).toLocaleString()}</small></div></article>{(diagnosticReport.results || []).map((item) => <article key={item.checkId}><div><strong>{item.name} · {item.status}</strong><small>{item.detail?.detail || item.detail?.error || "Check completed."}</small></div></article>)}</div>}{repairPlans.map((repair) => <article key={repair.id}><div><strong>{repair.title}</strong><small>{repair.description} · Risk: {repair.risk}</small></div><button className="danger" onClick={() => applyRecovery(repair)} disabled={busy}>Approve and apply</button></article>)}<div className="trust5-platform-divider" /><h3>Recent recovery journal</h3>{recoveryEvents.map((event, index) => <article key={event.id || event.recordedAt || index}><div><strong>{event.type || "Recovery event"}</strong><small>{event.recordedAt || event.createdAt || ""}</small></div></article>)}{!recoveryEvents.length && <p className="empty">No recovery events recorded yet.</p>}</section>}

        {section === "connectors" && <section className="trust5-platform-card"><h3>Connected services</h3><p>Save service endpoints you use with Trust5 and check whether they respond. This registry does not grant permissions or store credentials.</p><div className="trust5-platform-form"><label>Service name<input value={connectorName} onChange={(e) => setConnectorName(e.target.value)} placeholder="Local service" /></label><label>Service URL<input value={connectorUrl} onChange={(e) => setConnectorUrl(e.target.value)} placeholder="https://service.example" /></label><button onClick={() => run("Adding connector", async () => { if (!connectorName.trim()) throw new Error("Enter a service name."); const item = await addConnector(connectorName.trim(), connectorUrl.trim()); setConnectorName(""); setConnectorUrl(""); return item; })} disabled={busy}>Add service</button></div><div className="trust5-platform-list">{connectors.map((item) => <article key={item.id}><div><strong>{item.name}</strong><small>{item.url} · {item.status || "not checked"}</small></div><div className="actions"><button className="secondary" onClick={() => run("Checking connector", async () => { await requestOriginAccess(item.url); return checkAndMarkConnector(item.id); })}>Check</button><button className="danger" onClick={() => run("Removing connector", () => removeConnector(item.id))}>Remove</button></div></article>)}</div></section>}
    </div>;
}
