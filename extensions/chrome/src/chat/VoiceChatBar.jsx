import React from "react";
import "./VoiceChat.css";

const VoiceChatBar = ({
    active = false,
    phaseLabel = "",
    notice = "",
    interim = "",
    onToggle,
}) => (
    <div className={"trust5-voice-chat-wrap" + (active ? " is-active" : "")}>
        {(active || notice) && <div className={"trust5-voice-chat" + (active ? " is-active" : "")} role="status" aria-live="polite">
            <div className="trust5-voice-chat-copy">
                <strong>{active ? (phaseLabel || "Voice chat") : "Voice chat stopped"}</strong>
                <small>{active ? (interim || "Speak normally. Trust5 sends your words, replies aloud and listens again.") : notice}</small>
            </div>
        </div>}
        <button
            type="button"
            className={"trust5-voice-chat-toggle" + (active ? " is-active" : "")}
            onClick={onToggle}
            aria-pressed={active}
            title={active ? "End voice chat" : "Talk with Trust5 by voice"}
        >
            <span aria-hidden="true">●</span><span>{active ? "End voice chat" : "Voice chat"}</span>
        </button>
    </div>
);

export default VoiceChatBar;
