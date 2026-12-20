import React, { useEffect, useState } from "react";
import updateUtils from "../services/updates/extensionUpdateUtils.cjs";
import "./Options.css";

const { describeUpdateState, EXT_UPDATE_CHANNELS } = updateUtils;

const STATE_KEY = "trust5.extensionUpdate.v1";
const HISTORY_KEY = "trust5.extensionUpdateHistory.v1";
const SETTINGS_KEY = "trust5.extensionUpdateSettings.v1";

const ACTIVE_STATES = ["downloading", "verifying", "installing", "restarting"];
const SHOWN_STATES = ["available", "ready", ...ACTIVE_STATES, "downloaded", "complete", "failed"];

function sendToWorker(message) {
    return new Promise((resolve) => {
        try {
            chrome.runtime.sendMessage(message, (response) => {
                if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });
                else resolve(response || {});
            });
        } catch (error) {
            resolve({ ok: false, error: String((error && error.message) || error) });
        }
    });
}

function formatWhen(at) {
    try {
        return new Date(at).toLocaleString();
    } catch (_) {
        return "";
    }
}

// One compact banner at the top of Trust5. It renders nothing at all unless a
// genuine update is available, downloading, ready to restart, complete or
// failed, so the page never shows an empty update panel.
export default function UpdateCenterPanel() {
    const [state, setState] = useState({ status: "idle" });
    const [settings, setSettings] = useState({ channel: "stable", dismissedVersion: "" });
    const [history, setHistory] = useState([]);
    const [currentVersion, setCurrentVersion] = useState("");
    const [companionPaired, setCompanionPaired] = useState(false);
    const [busy, setBusy] = useState(false);
    const [localError, setLocalError] = useState("");

    const applyStatus = (result) => {
        if (!result || typeof result !== "object") return;
        if (result.state) setState(result.state);
        if (result.settings) setSettings(result.settings);
        if (Array.isArray(result.history)) setHistory(result.history);
        if (result.currentVersion) setCurrentVersion(result.currentVersion);
        if (typeof result.companionPaired === "boolean") setCompanionPaired(result.companionPaired);
    };

    useEffect(() => {
        let cancelled = false;
        sendToWorker({ type: "EXT_UPDATE_GET" }).then((result) => {
            if (!cancelled) applyStatus(result);
        });
        const onChanged = (changes, area) => {
            if (area !== "local") return;
            if (changes[STATE_KEY] || changes[HISTORY_KEY] || changes[SETTINGS_KEY]) {
                sendToWorker({ type: "EXT_UPDATE_GET" }).then((result) => {
                    if (!cancelled) applyStatus(result);
                });
            }
        };
        try {
            chrome.storage.onChanged.addListener(onChanged);
        } catch (_) {
            /* storage listener unavailable outside the extension */
        }
        return () => {
            cancelled = true;
            try {
                chrome.storage.onChanged.removeListener(onChanged);
            } catch (_) {
                /* ignore */
            }
        };
    }, []);

    const status = state.status || "idle";
    const available = state.available || null;
    const dismissed = status === "available" && available && settings.dismissedVersion === available.version;
    const shown = SHOWN_STATES.includes(status) && !dismissed;
    if (!shown && !localError) return null;

    const text = describeUpdateState(status);
    const busyNow = busy || ACTIVE_STATES.includes(status);
    const versionLine = available
        ? "Version " + available.version + (currentVersion ? " · installed " + currentVersion : "")
        : state.readyVersion
          ? "Version " + state.readyVersion
          : currentVersion
            ? "Installed " + currentVersion
            : "";
    const message = localError || state.error || state.message || "";

    const run = async (message, pendingLabel) => {
        if (busy) return;
        setBusy(true);
        setLocalError("");
        if (pendingLabel) setState((current) => ({ ...current, status: "checking", message: pendingLabel }));
        try {
            const result = await sendToWorker(message);
            if (result && result.error) setLocalError(result.error);
            applyStatus(result);
            if (result && result.ok === false && !result.state) setState((current) => ({ ...current, status: "failed", error: result.error || "Update failed." }));
        } finally {
            setBusy(false);
        }
    };

    const buttonStyle = {
        border: "1px solid #d97706",
        background: "#d97706",
        color: "#ffffff",
        borderRadius: 8,
        padding: "8px 14px",
        fontWeight: 600,
        cursor: busyNow ? "default" : "pointer",
        opacity: busyNow ? 0.65 : 1,
    };
    const ghostStyle = {
        border: "1px solid #d6d3d1",
        background: "transparent",
        color: "#292524",
        borderRadius: 8,
        padding: "8px 12px",
        cursor: "pointer",
    };

    return (
        <section
            id="trust5-update-center"
            role="status"
            aria-live="polite"
            style={{
                maxWidth: 960,
                margin: "16px auto 0",
                padding: "14px 18px",
                borderRadius: 12,
                border: "1px solid #f5c58f",
                background: "#fff8ef",
                color: "#1c1917",
                boxShadow: "0 1px 2px rgba(28, 25, 23, 0.06)",
            }}
        >
            <div style={{ display: "flex", gap: 16, justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap" }}>
                <div style={{ flex: "1 1 320px", minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <strong style={{ fontSize: 15 }}>{text.title}</strong>
                        {versionLine && <span style={{ fontSize: 12, opacity: 0.75 }}>{versionLine}</span>}
                        <span style={{ fontSize: 11, fontWeight: 600, color: "#b45309", border: "1px solid #f5c58f", borderRadius: 999, padding: "1px 8px" }}>
                            {state.channel || settings.channel || "stable"}
                        </span>
                    </div>
                    {text.detail && status !== "failed" && <p style={{ margin: "4px 0 0", fontSize: 13 }}>{text.detail}</p>}
                    {message && (
                        <p style={{ margin: "6px 0 0", fontSize: 13, color: status === "failed" || localError ? "#b91c1c" : "inherit" }}>
                            {message}
                        </p>
                    )}
                    {available && available.notes && (status === "available" || status === "failed") && (
                        <p style={{ margin: "6px 0 0", fontSize: 12, whiteSpace: "pre-wrap", opacity: 0.85 }}>{available.notes.slice(0, 600)}</p>
                    )}
                    {status === "available" && available && available.requiresManual && (
                        <p style={{ margin: "6px 0 0", fontSize: 12 }}>
                            This release needs a one-time manual install from the{" "}
                            {available.releaseUrl ? (
                                <a href={available.releaseUrl} target="_blank" rel="noreferrer">
                                    GitHub release page
                                </a>
                            ) : (
                                "GitHub release page"
                            )}
                            .
                        </p>
                    )}
                    {status === "available" && (
                        <p style={{ margin: "6px 0 0", fontSize: 12, opacity: 0.8 }}>
                            Your memory, API keys, conversations and settings are preserved.
                            {companionPaired ? " The signed Windows Companion update also runs." : ""}
                        </p>
                    )}
                </div>
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    {(status === "available" || status === "failed") && (
                        <select
                            aria-label="Update channel"
                            value={settings.channel || "stable"}
                            disabled={busyNow}
                            onChange={(event) => run({ type: "EXT_UPDATE_CHANNEL", channel: event.target.value })}
                            style={{ borderRadius: 8, padding: "7px 8px", border: "1px solid #d6d3d1", background: "#ffffff" }}
                        >
                            {EXT_UPDATE_CHANNELS.map((channel) => (
                                <option key={channel} value={channel}>
                                    {channel === "stable" ? "Stable" : channel === "beta" ? "Beta" : "Development"}
                                </option>
                            ))}
                        </select>
                    )}
                    {status === "ready" && (
                        <button type="button" style={buttonStyle} disabled={busyNow} onClick={() => run({ type: "EXT_UPDATE_RESTART" })}>
                            Update Trust5 &amp; Restart
                        </button>
                    )}
                    {status === "available" && available && !available.requiresManual && (
                        <button type="button" style={buttonStyle} disabled={busyNow} onClick={() => run({ type: "EXT_UPDATE_INSTALL" })}>
                            Update Trust5
                        </button>
                    )}
                    {status === "available" && available && available.requiresManual && available.releaseUrl && (
                        <a href={available.releaseUrl} target="_blank" rel="noreferrer" style={{ ...buttonStyle, textDecoration: "none" }}>
                            Open release page
                        </a>
                    )}
                    {status === "failed" && (
                        <button type="button" style={buttonStyle} disabled={busyNow} onClick={() => run(available ? { type: "EXT_UPDATE_INSTALL" } : { type: "EXT_UPDATE_CHECK" })}>
                            Try again
                        </button>
                    )}
                    {(status === "downloaded" || status === "complete" || status === "failed") && (
                        <button type="button" style={ghostStyle} disabled={busyNow} onClick={() => sendToWorker({ type: "EXT_UPDATE_DISMISS", version: (available && available.version) || state.readyVersion || "" }).then(applyStatus)}>
                            Close
                        </button>
                    )}
                    {status === "available" && available && (
                        <button type="button" style={ghostStyle} disabled={busyNow} onClick={() => sendToWorker({ type: "EXT_UPDATE_DISMISS", version: available.version }).then(applyStatus)}>
                            Not now
                        </button>
                    )}
                    {busyNow && <span style={{ fontSize: 12, opacity: 0.8 }}>{status === "downloading" ? "Downloading…" : status === "verifying" ? "Verifying…" : status === "restarting" ? "Restarting…" : "Working…"}</span>}
                </div>
            </div>
            {history.length > 0 && (status === "failed" || status === "complete" || status === "downloaded") && (
                <details style={{ marginTop: 8, fontSize: 12 }}>
                    <summary style={{ cursor: "pointer", opacity: 0.8 }}>Recent updates</summary>
                    <ul style={{ margin: "6px 0 0 18px", padding: 0 }}>
                        {history.slice(0, 5).map((entry, index) => (
                            <li key={index}>
                                {entry.version || "check"} · {entry.outcome} · {entry.component} · {formatWhen(entry.at)}
                            </li>
                        ))}
                    </ul>
                </details>
            )}
        </section>
    );
}
