import React, { useEffect, useState } from "react";
import storageManager from "../services/storage/storageManager";
import { StorageCategoryEnum as C } from "../services/storage/enums";
import { DEFAULT_URL, dispatchPlannedDesktopAction } from "../services/work/companionClient";
import { listWorkTasks } from "../services/work/workQueue";
import { requestOriginAccess } from "../services/work/sitePermissionClient";
import { planWorkTaskAction, confirmedPlanPayload } from "../services/work/workTaskPlanner";
import { describeAction, describePlan } from "../services/work/desktopActionPlanner.cjs";
import "./Options.css";

const PROVIDER_KEYS = [
    "openai", "zai", "anthropic", "gemini", "openrouter", "groq", "deepseek",
    "mistral", "xai", "together", "fireworks", "cerebras", "perplexity",
    "arena", "opencode", "ovhcloud", "openai_compatible", "elevenlabs", "voice_api_key",
];

export default function CompanionSecurityPanel() {
    const [status, setStatus] = useState("");
    const [vaultStatus, setVaultStatus] = useState("");
    const [vaultEnabled, setVaultEnabled] = useState(false);
    const [windows, setWindows] = useState([]);
    const [busy, setBusy] = useState(false);
    const [workTasks, setWorkTasks] = useState([]);
    const [taskPlans, setTaskPlans] = useState({});
    const [plannerStatus, setPlannerStatus] = useState("");
    const [planningTaskId, setPlanningTaskId] = useState("");
    const [dispatchingTaskId, setDispatchingTaskId] = useState("");

    const refreshWorkTasks = async () => {
        try {
            setWorkTasks(await listWorkTasks());
        } catch (error) {
            setPlannerStatus("Could not load the local work queue: " + error.message);
        }
    };

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const enabled = await storageManager.getValue(C.Preferences, "secretVaultEnabled");
                if (!cancelled) setVaultEnabled(!!enabled);
            } catch (error) {
                if (!cancelled) setVaultStatus("Could not read vault setting: " + error.message);
            }
        })();
        refreshWorkTasks();
        return () => { cancelled = true; };
    }, []);

    const getContext = async () => {
        const [baseUrl, primary, legacy] = await Promise.all([
            storageManager.getValue(C.Preferences, "companionBaseUrl"),
            storageManager.getValue(C.ApiKeys, "companion_token"),
            storageManager.getValue(C.ApiKeys, "companion"),
        ]);
        const token = String(primary || legacy || "").trim();
        if (token.length < 32) throw new Error("Add your Companion pairing token under Privacy & keys first.");
        return { baseUrl: String(baseUrl || DEFAULT_URL).replace(/\/$/, ""), token };
    };

    const companionRequest = async (endpoint, method = "GET", payload = null) => {
        // Start the default loopback permission prompt synchronously from the
        // button handler, before the asynchronous settings lookup.
        const defaultPermission = requestOriginAccess(DEFAULT_URL);
        const { baseUrl, token } = await getContext();
        await defaultPermission;
        if (new URL(baseUrl).origin !== new URL(DEFAULT_URL).origin) await requestOriginAccess(baseUrl);
        const response = await fetch(baseUrl + endpoint, {
            method,
            headers: {
                Authorization: "Bearer " + token,
                ...(payload ? { "Content-Type": "application/json" } : {}),
            },
            ...(payload ? { body: JSON.stringify(payload) } : {}),
        });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.error || "Companion returned HTTP " + response.status);
        return body;
    };

    const runDesktopAction = async (action, confirmation) => {
        if (confirmation && !window.confirm(confirmation)) return;
        setBusy(true); setStatus("Running controlled Windows action…");
        try {
            const payload = action.type === "desktop.list_windows" ? action : { ...action, confirmed: true };
            const result = await companionRequest("/v1/desktop/actions", "POST", payload);
            if (action.type === "desktop.list_windows") {
                const items = result.result?.windows || [];
                setWindows(items);
                setStatus("Found " + items.length + " open window(s).");
            } else {
                setStatus("Completed: " + action.type.replace("desktop.", "").replaceAll("_", " ") + ".");
            }
        } catch (error) { setStatus("Desktop action failed · " + error.message); }
        finally { setBusy(false); }
    };

    const planTaskAction = async (task) => {
        setPlannerStatus(""); setPlanningTaskId(task.id);
        try {
            const plan = await planWorkTaskAction(task.instruction);
            if (!plan.actions || plan.actions.length === 0) {
                setTaskPlans((current) => { const next = { ...current }; delete next[task.id]; return next; });
                setPlannerStatus(plan.summary);
                return;
            }
            setTaskPlans((current) => ({ ...current, [task.id]: plan }));
            setPlannerStatus("Proposed " + (plan.actions.length > 1 ? plan.actions.length + " steps" : "action") + ": " + describePlan(plan.actions) + ". Review and confirm before it runs.");
        } catch (error) {
            setPlannerStatus("Could not plan this task: " + (error.message || String(error)));
        } finally {
            setPlanningTaskId("");
        }
    };

    const runPlannedTaskAction = async (task) => {
        const plan = taskPlans[task.id];
        if (!plan?.actions?.length) return;
        const label = describePlan(plan.actions);
        const count = plan.actions.length;
        const approved = count === 1
            ? window.confirm("Run this allowlisted action on this Windows PC now?\n\n" + label + "\n\nOnly this action will run. You can pause or stop tasks in the Companion.")
            : window.confirm("Run this allowlisted plan on this Windows PC now?\n\n" + label + "\n\nOnly these " + count + " actions will run, in order. They stop at the first failure. You can pause or stop tasks in the Companion.");
        if (!approved) return;
        setPlannerStatus(""); setDispatchingTaskId(task.id);
        try {
            await requestOriginAccess(DEFAULT_URL);
            const result = await dispatchPlannedDesktopAction(task, confirmedPlanPayload(plan.actions));
            if (!result.paired) {
                setPlannerStatus("Pair the Windows Companion before running this action.");
                return;
            }
            setTaskPlans((current) => { const next = { ...current }; delete next[task.id]; return next; });
            setPlannerStatus((count === 1 ? "Action" : "Plan") + " approved and sent to Windows Companion: " + label + ". Open the Companion task list to see the result.");
            await refreshWorkTasks();
        } catch (error) {
            setPlannerStatus("Could not send the action: " + (error.message || String(error)));
        } finally {
            setDispatchingTaskId("");
        }
    };

    const protectKeys = async () => {
        setBusy(true); setVaultStatus("Testing the Windows DPAPI vault…");
        try {
            await companionRequest("/v1/secrets");
            const entries = {};
            for (const key of PROVIDER_KEYS) {
                const value = String(await storageManager.getValue(C.ApiKeys, key) || "").trim();
                if (value) entries[key] = value;
            }
            if (!Object.keys(entries).length) throw new Error("Save at least one provider API key in Settings first.");
            // Copy every secret to the DPAPI vault before clearing any browser copy.
            for (const [key, value] of Object.entries(entries)) {
                await companionRequest("/v1/secrets/" + encodeURIComponent(key), "PUT", { value });
            }
            for (const key of Object.keys(entries)) await storageManager.setValue(C.ApiKeys, key, "");
            await storageManager.setValue(C.Preferences, "secretVaultEnabled", true);
            setVaultEnabled(true);
            setVaultStatus("Moved " + Object.keys(entries).length + " provider key(s) into the Windows DPAPI vault. Browser copies were cleared.");
        } catch (error) { setVaultStatus("DPAPI vault setup failed · " + error.message); }
        finally { setBusy(false); }
    };

    const restoreKeys = async () => {
        setBusy(true); setVaultStatus("Moving provider keys back to Chrome storage…");
        try {
            await companionRequest("/v1/secrets");
            const values = {};
            for (const key of PROVIDER_KEYS) {
                try {
                    const result = await companionRequest("/v1/secrets/" + encodeURIComponent(key));
                    if (typeof result.value === "string" && result.value.trim()) values[key] = result.value;
                } catch (error) {
                    if (!/404|secret_not_found/i.test(error.message)) throw error;
                }
            }
            if (!Object.keys(values).length) throw new Error("No provider keys were found in the Windows DPAPI vault.");
            // Restore browser copies first; only then remove the vault copies.
            for (const [key, value] of Object.entries(values)) await storageManager.setValue(C.ApiKeys, key, value);
            for (const key of Object.keys(values)) await companionRequest("/v1/secrets/" + encodeURIComponent(key), "DELETE");
            await storageManager.setValue(C.Preferences, "secretVaultEnabled", false);
            setVaultEnabled(false);
            setVaultStatus("Restored " + Object.keys(values).length + " provider key(s) to this Chrome profile and removed their DPAPI copies.");
        } catch (error) { setVaultStatus("Could not move keys back to Chrome · " + error.message); }
        finally { setBusy(false); }
    };

    const queuedTasks = workTasks.filter((task) => ["queued", "paused"].includes(task.status));

    return (
        <section id="companion-security" className="trust5-card" style={{ margin: "24px auto", maxWidth: 960 }}>
            <div className="trust5-section-heading"><div><h2>Windows actions and DPAPI vault</h2><p>These controls need the paired Windows Companion. Only allowlisted actions run; no arbitrary shell command is accepted.</p></div></div>
            <div className="trust5-feature-row">
                <div><strong>Controlled Windows actions</strong><p>Consequential actions ask for confirmation before they run.</p></div>
                <div className="trust5-inline">
                    <button type="button" className="secondary" onClick={() => runDesktopAction({ type: "desktop.list_windows" })} disabled={busy}>List windows</button>
                    <button type="button" className="secondary" onClick={() => runDesktopAction({ type: "desktop.open_app", app: "notepad" }, "Open Notepad on this PC?")} disabled={busy}>Open Notepad</button>
                    <button type="button" className="secondary" onClick={() => runDesktopAction({ type: "desktop.open_app", app: "calculator" }, "Open Calculator on this PC?")} disabled={busy}>Open Calculator</button>
                    <button type="button" className="secondary" onClick={() => runDesktopAction({ type: "desktop.open_folder", folder: "downloads" }, "Open your Downloads folder?")} disabled={busy}>Open Downloads</button>
                    <button type="button" className="secondary" onClick={() => runDesktopAction({ type: "desktop.lock_screen" }, "Lock this Windows PC now?")} disabled={busy}>Lock PC</button>
                </div>
            </div>
            {status && <p className="trust5-progress" role="status">{status}</p>}
            {windows.length > 0 && <div className="trust5-feature-list">{windows.map((item) => <div className="trust5-feature-row" key={item.pid}><div><strong>{item.title || item.process}</strong><small>{item.process} · PID {item.pid}</small></div><button type="button" className="secondary" onClick={() => runDesktopAction({ type: "desktop.focus_window", pid: item.pid }, "Bring " + (item.title || item.process) + " to the front?")} disabled={busy}>Focus</button></div>)}</div>}
            <div className="trust5-feature-row">
                <div><strong>Work task desktop actions</strong><p>Queued work tasks stay text-only until you plan and confirm 1 to 3 allowlisted desktop actions for them. Nothing runs from the model reply alone.</p></div>
                <button type="button" className="secondary" onClick={refreshWorkTasks}>Refresh tasks</button>
            </div>
            {queuedTasks.length === 0 ? <p className="trust5-footnote">No queued work tasks. Add one from Work mode in the side panel.</p> : <div style={{ display: "grid", gap: 8, maxHeight: 280, overflow: "auto", marginBottom: 12 }}>{queuedTasks.map((task) => {
                const plan = taskPlans[task.id];
                return <div key={task.id} style={{ border: "1px solid #dce9de", borderRadius: 10, padding: 10 }}>
                    <div><strong style={{ overflowWrap: "anywhere" }}>{task.instruction}</strong><div style={{ fontSize: 11, opacity: 0.75 }}>{task.status} · priority {task.priority}</div></div>
                    {plan?.actions?.length > 0 && <div style={{ marginTop: 8, padding: 8, border: "1px solid #dce9de", borderRadius: 8 }}><div><strong>{plan.actions.length > 1 ? "Planned steps (" + plan.actions.length + ")" : "Planned action"}</strong></div><ol style={{ margin: "4px 0 0 18px", padding: 0, fontSize: 12 }}>{plan.actions.map((step, index) => <li key={index}>{describeAction(step)}</li>)}</ol><div style={{ fontSize: 12, marginTop: 4 }}>{plan.summary}</div><div className="trust5-inline" style={{ marginTop: 6 }}><button type="button" className="secondary" onClick={() => runPlannedTaskAction(task)} disabled={dispatchingTaskId === task.id}>Run on PC</button><button type="button" className="secondary" onClick={() => setTaskPlans((current) => { const next = { ...current }; delete next[task.id]; return next; })} disabled={dispatchingTaskId === task.id}>Discard</button></div></div>}
                    <div className="trust5-inline" style={{ marginTop: 8 }}>{task.status === "queued" && <button type="button" className="secondary" onClick={() => planTaskAction(task)} disabled={!!planningTaskId || !!dispatchingTaskId}>{planningTaskId === task.id ? "Planning…" : "Plan action"}</button>}</div>
                </div>;
            })}</div>}
            {plannerStatus && <p className="trust5-progress" role="status">{plannerStatus}</p>}
            <div className="trust5-feature-row">
                <div><strong>Windows DPAPI secret storage</strong><p>{vaultEnabled ? "Provider API keys are stored in the Windows Companion DPAPI vault." : "Provider API keys are stored in this Chrome profile."} Save your provider keys in Settings first. The Companion pairing token stays in Chrome as a bootstrap secret.</p></div>
                <div className="trust5-inline">
                    <button type="button" className="secondary" onClick={protectKeys} disabled={busy}>Protect keys with DPAPI</button>
                    <button type="button" className="secondary" onClick={restoreKeys} disabled={busy || !vaultEnabled}>Move keys back to Chrome</button>
                </div>
            </div>
            {vaultStatus && <p className="trust5-progress" role="status">{vaultStatus}</p>}
        </section>
    );
}
