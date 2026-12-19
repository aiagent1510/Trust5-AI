import React, { useEffect, useState } from "react";
import storageManager from "../services/storage/storageManager";
import { StorageCategoryEnum as C } from "../services/storage/enums";
import { DEFAULT_URL } from "../services/work/companionClient";
import "./Options.css";

const PROVIDER_KEYS = [
    "openai", "zai", "anthropic", "gemini", "openrouter", "groq", "deepseek",
    "mistral", "xai", "together", "fireworks", "cerebras", "perplexity",
    "arena", "opencode", "ovhcloud", "openai_compatible", "elevenlabs",
];

export default function CompanionSecurityPanel() {
    const [status, setStatus] = useState("");
    const [vaultStatus, setVaultStatus] = useState("");
    const [vaultEnabled, setVaultEnabled] = useState(false);
    const [windows, setWindows] = useState([]);
    const [busy, setBusy] = useState(false);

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
        const { baseUrl, token } = await getContext();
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
                setStatus("Completed: " + action.type.replace("desktop.", "").replace("_", " ") + ".");
            }
        } catch (error) { setStatus("Desktop action failed · " + error.message); }
        finally { setBusy(false); }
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
            await storageManager.setValue(C.Preferences, "secretVaultEnabled", true);
            setVaultEnabled(true);
            for (const [key, value] of Object.entries(entries)) {
                await storageManager.setValue(C.ApiKeys, key, value);
            }
            setVaultStatus("Protected " + Object.keys(entries).length + " saved key(s) with Windows DPAPI. The keys were removed from Chrome storage.");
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
                    const value = String(await storageManager.getValue(C.ApiKeys, key) || "").trim();
                    if (value) values[key] = value;
                } catch (error) { setVaultStatus("Could not read one vault key: " + error.message); }
            }
            if (!Object.keys(values).length) throw new Error("No provider keys were found in the DPAPI vault.");
            await storageManager.setValue(C.Preferences, "secretVaultEnabled", false);
            setVaultEnabled(false);
            for (const [key, value] of Object.entries(values)) {
                await storageManager.setValue(C.ApiKeys, key, value);
                try { await companionRequest("/v1/secrets/" + encodeURIComponent(key), "DELETE"); } catch (_) { /* Vault copy may already be gone. */ }
            }
            setVaultStatus("Moved provider keys back to this Chrome profile and removed the DPAPI vault copies.");
        } catch (error) { setVaultStatus("Could not move keys back to Chrome · " + error.message); }
        finally { setBusy(false); }
    };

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
