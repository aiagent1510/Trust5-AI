import React, { useState, useRef, useEffect } from "react";
import "./ChatBox.css";
import { ResetSvg } from "./icons/ResetIcon";
import { StopSvg } from "./icons/StopIcon";
import { SendSvg } from "./icons/SendIcon";
import { AutopilotSvg } from "./icons/AutopilotIcon";
import storageManager from "../services/storage/storageManager";
import ApiKeyPopup from "./ApiKeyPopup";
import { StorageCategoryEnum } from "../services/storage/enums";
import { getProviderSettings } from "../services/ai/providerRouter";
import { startListening, stopListening } from "../services/voice/voiceManager";
import { LiveVoiceClient } from "../services/voice/liveVoiceClient";
import { extractDocumentFile } from "../services/files/documentIngestion";
import { addDocumentToKnowledge, listKnowledgeDocuments, deleteKnowledgeDocument } from "../services/files/knowledgeBase";

const ChatBox = ({
    isOperating,
    onSendMessage,
    onStopOperation,
    initializedChat,
    onReset,
    isCopilotMode,
    onToggleCopilot,
}) => {
    const [inputValue, setInputValue] = useState("");
    const textareaRef = useRef(null);
    const liveVoiceRef = useRef(null);
    const [isListening, setIsListening] = useState(false);
    const [liveVoiceActive, setLiveVoiceActive] = useState(false);
    const [liveVoiceStatus, setLiveVoiceStatus] = useState("");
    const [hasApiKeys, setHasApiKeys] = useState(null);
    const [knowledgeMode, setKnowledgeMode] = useState(false);
    const [knowledgeOpen, setKnowledgeOpen] = useState(false);
    const [knowledgeDocuments, setKnowledgeDocuments] = useState([]);
    const [indexingFile, setIndexingFile] = useState("");
    const [indexingProgress, setIndexingProgress] = useState(null);
    const fileInputRef = useRef(null); // null = loading, false = no keys, true = has keys
    const isTyping = inputValue.trim().length > 0;

    // Function to check API keys
    const checkApiKeys = async () => {
        try {
            const settings = await getProviderSettings();
            const provider = settings.provider;
            if (provider === "ollama" || provider === "openai-compatible") {
                setHasApiKeys(true);
                return;
            }
            const keyName = provider === "openai" ? "openai" : provider === "gemini" ? "gemini" : "anthropic";
            const key = await storageManager.getValue(StorageCategoryEnum.ApiKeys, keyName);
            setHasApiKeys(!!key);
        } catch (error) {
            console.error("[ChatBox] Error checking API keys:", error);
            setHasApiKeys(false);
        }
    };

    const refreshKnowledgeDocuments = async () => {
        try {
            setKnowledgeDocuments(await listKnowledgeDocuments());
        } catch (error) {
            console.warn("[Trust5] Could not load knowledge library:", error);
        }
    };

    useEffect(() => {
        refreshKnowledgeDocuments();
    }, []);

    // Initial API key check
    useEffect(() => {
        checkApiKeys();
    }, []);

    // Focus-based API key check
    useEffect(() => {
        const handleFocus = () => {
            checkApiKeys();
        };

        // Add focus event listener
        window.addEventListener("focus", handleFocus);

        // Cleanup
        return () => {
            window.removeEventListener("focus", handleFocus);
        };
    }, []);

    useEffect(() => {
        if (textareaRef.current && inputValue) {
            autoResizeTextarea({ target: textareaRef.current });
        }
    }, [inputValue]);

    const handleInputChange = (e) => {
        setInputValue(e.target.value);
        autoResizeTextarea(e);
    };

    const autoResizeTextarea = (e) => {
        const textarea = e.target;

        // Use requestAnimationFrame to handle the resize after the next paint
        requestAnimationFrame(() => {
            textarea.style.height = "auto"; // Reset height

            // Calculate new height but cap it at max-height from CSS
            const newHeight = Math.min(textarea.scrollHeight, 150);
            textarea.style.height = `${newHeight}px`;
        });
    };

    const handleFiles = async (event) => {
        const files = Array.from(event.target.files || []);
        if (knowledgeMode) {
            for (const file of files) {
                setIndexingFile(file.name);
                setIndexingProgress({ stage: "Starting", percent: 0 });
                try {
                    await addDocumentToKnowledge(file, setIndexingProgress);
                } catch (error) {
                    window.alert("Could not add " + file.name + " to the Knowledge Library: " + error.message);
                }
            }
            setIndexingFile("");
            setIndexingProgress(null);
            await refreshKnowledgeDocuments();
            event.target.value = "";
            return;
        }
        const extracted = [];
        for (const file of files) {
            try {
                const text = await extractDocumentFile(file);
                if (text.trim()) {
                    const note = text.length > 120000 ? "\n[Large document: the selected model's context limit may prevent considering every part at once.]" : "";
                    extracted.push("----- FILE: " + file.name + " -----\n" + text + note + "\n----- END FILE: " + file.name + " -----");
                }
            } catch (error) {
                window.alert("Could not read " + file.name + ": " + error.message);
            }
        }
        if (extracted.length) setInputValue((current) => (current.trim() ? current.trim() + "\n\n" : "") + extracted.join("\n\n"));
        event.target.value = "";
    };

    const removeKnowledgeDocument = async (documentId) => {
        try {
            await deleteKnowledgeDocument(documentId);
            await refreshKnowledgeDocuments();
        } catch (error) {
            window.alert("Could not remove document: " + error.message);
        }
    };

    const toggleVoiceInput = async () => {
        if (isListening) {
            stopListening();
            setIsListening(false);
            return;
        }
        try {
            const voiceSettings = await getProviderSettings();
            startListening({
                language: navigator.language || "en-GB",
                continuous: !!voiceSettings.handsFree,
                onTranscript: ({ finalText }) => {
                    if (finalText) {
                        setInputValue((current) => (current.trim() ? current.trim() + " " : "") + finalText);
                    }
                },
                onError: (error) => console.warn("[Trust5] Speech recognition error:", error),
                onEnd: () => setIsListening(false),
            });
            setIsListening(true);
        } catch (error) {
            setIsListening(false);
            window.alert("Could not start microphone: " + error.message);
        }
    };

    const toggleLiveVoice = async () => {
        if (liveVoiceRef.current) {
            const client = liveVoiceRef.current;
            liveVoiceRef.current = null;
            await client.disconnect();
            setLiveVoiceActive(false);
            return;
        }
        try {
            if (isListening) {
                stopListening();
                setIsListening(false);
            }
            const settings = await getProviderSettings();
            if (!settings.liveVoiceEnabled) {
                setLiveVoiceStatus("Enable GPT-Live in Trust5 settings first.");
                return;
            }
            const client = new LiveVoiceClient({
                onStatus: (message) => {
                    setLiveVoiceStatus(message);
                    if (message.toLowerCase().includes("connected")) setLiveVoiceActive(true);
                    if (/ended|disconnected|failed|stopped/i.test(message)) {
                        setLiveVoiceActive(false);
                        if (liveVoiceRef.current === client) liveVoiceRef.current = null;
                    }
                },
            });
            liveVoiceRef.current = client;
            await client.connect(settings.liveVoiceSessionUrl);
            setLiveVoiceActive(true);
        } catch (error) {
            liveVoiceRef.current?.cleanup();
            liveVoiceRef.current = null;
            setLiveVoiceActive(false);
            setLiveVoiceStatus(error.message || "Could not start live voice.");
        }
    };

    useEffect(() => () => {
        stopListening();
        liveVoiceRef.current?.disconnect();
    }, []);


    const handleSubmit = (e) => {
        e.preventDefault();
        if (inputValue.trim() && !isOperating && hasApiKeys) {
            onSendMessage(inputValue);
            setInputValue("");
        }
    };

    const handleKeyDown = (e) => {
        if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            handleSubmit(e);
        }
    };

    const handleStopClick = () => {
        onStopOperation();
    };

    const handleReset = () => {
        onReset();
    };

    const handleCopilotToggle = () => {
        onToggleCopilot(!isCopilotMode);
    };

    return (
        <div className={"chat-box"}>
            {knowledgeOpen && <div className="trust5-knowledge-panel"><div className="trust5-knowledge-heading"><strong>Knowledge Library</strong><span>{knowledgeDocuments.length} documents</span></div>{indexingFile && <div className="trust5-indexing-status"><div><span>{indexingFile}</span><span>{indexingProgress?.stage || "Preparing"} · {indexingProgress?.percent || 0}%</span></div><progress max="100" value={indexingProgress?.percent || 0} /></div>}{knowledgeDocuments.length === 0 ? <p>No documents indexed yet. Switch to Add to Knowledge and select files.</p> : <ul>{knowledgeDocuments.map((doc) => <li key={doc.id}><span><strong>{doc.name}</strong><small>{doc.chunkCount} searchable sections · {Math.max(1, Math.round(doc.size / 1024))} KB</small></span><button type="button" onClick={() => removeKnowledgeDocument(doc.id)} title={"Remove " + doc.name}>Remove</button></li>)}</ul>}</div>}
            {hasApiKeys === false && isTyping && <ApiKeyPopup />}
            {liveVoiceStatus && <div className="trust5-live-voice-status" role="status">{liveVoiceStatus}</div>}

            <form onSubmit={handleSubmit}>
                <div className="input-container textarea-container">
                    <textarea
                        ref={textareaRef}
                        value={inputValue}
                        onChange={handleInputChange}
                        onKeyDown={handleKeyDown}
                        placeholder="Do anything"
                        disabled={isOperating}
                        className={inputValue ? "has-text" : ""}
                        rows="1"
                    />
                </div>
                <input ref={fileInputRef} type="file" multiple hidden accept=".txt,.md,.markdown,.csv,.tsv,.json,.xml,.html,.htm,.js,.jsx,.ts,.tsx,.css,.py,.sql,.log,.yaml,.yml,.toml,.ini,.sh,.ps1,.pdf,.docx,.xlsx,.zip" onChange={handleFiles} />
                <div className="buttons-container">
                    <button type="button" className={`voice-input-button ${knowledgeMode ? "knowledge-active" : ""}`} onClick={() => setKnowledgeMode((value) => !value)} title={knowledgeMode ? "Switch to one-off attachment" : "Add selected files to searchable Knowledge Library"}>{knowledgeMode ? "Add to Knowledge" : "Attach"}</button>
                    <button type="button" className="voice-input-button" onClick={() => setKnowledgeOpen((value) => !value)} title="Open searchable Knowledge Library">Library {knowledgeDocuments.length}</button>
                    <button type="button" className="voice-input-button" onClick={() => fileInputRef.current?.click()} title={knowledgeMode ? "Index files into Knowledge Library" : "Attach files to this message"} aria-label={knowledgeMode ? "Index files" : "Attach files"}>{indexingFile ? "Indexing…" : knowledgeMode ? "Choose files" : "Files"}</button>
                    <button type="button" className={`voice-input-button ${isListening ? "voice-listening" : ""}`} onClick={toggleVoiceInput} disabled={liveVoiceActive} title={isListening ? "Stop microphone" : "Start voice input"} aria-label={isListening ? "Stop microphone" : "Start voice input"}>
                        {isListening ? "Stop mic" : "Mic"}
                    </button>
                    <button type="button" className={`voice-input-button ${liveVoiceActive ? "voice-listening" : ""}`} onClick={toggleLiveVoice} disabled={isOperating} title={liveVoiceActive ? "End natural live voice conversation" : "Start natural live voice conversation"}>{liveVoiceActive ? "End Live Voice" : "Live Voice"}</button>
                    <button
                        type="button"
                        className={`mode-toggle-button ${
                            !isCopilotMode ? "mode-active" : ""
                        }`}
                        onClick={handleCopilotToggle}
                        disabled={isOperating}
                        title={
                            isCopilotMode
                                ? "Switch to Browser agent"
                                : "Switch to Assistant chat"
                        }
                    >
                        <AutopilotSvg />
                        {isCopilotMode ? "Assistant" : "Browser agent"}
                    </button>
                    {initializedChat && (
                        <button
                            type="button"
                            className="reset-button"
                            onClick={handleReset}
                            disabled={isOperating}
                        >
                            <ResetSvg />
                        </button>
                    )}
                    {isOperating ? (
                        <button
                            type="button"
                            className="stop-button"
                            onClick={handleStopClick}
                        >
                            <StopSvg />
                        </button>
                    ) : (
                        <button
                            type="submit"
                            className="send-button"
                            disabled={
                                !inputValue.trim() || hasApiKeys === false
                            }
                        >
                            <SendSvg />
                        </button>
                    )}
                </div>
            </form>
        </div>
    );
};

export default ChatBox;
