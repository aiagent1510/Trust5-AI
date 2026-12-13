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
    const recognitionRef = useRef(null);
    const [isListening, setIsListening] = useState(false);
    const [hasApiKeys, setHasApiKeys] = useState(null);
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
        const supported = /\.(txt|md|markdown|csv|tsv|json|xml|html|htm|js|jsx|ts|tsx|css|py|sql|log|yaml|yml|toml|ini|sh|ps1)$/i;
        const extracted = [];
        for (const file of files) {
            if (!supported.test(file.name)) {
                window.alert(file.name + " is not a supported text format yet. PDF, Word, Excel and image extraction are being added in a later file-ingestion milestone.");
                continue;
            }
            try {
                const text = await file.text();
                extracted.push("----- FILE: " + file.name + " -----\n" + text + "\n----- END FILE: " + file.name + " -----");
            } catch (error) {
                window.alert("Could not read " + file.name + ": " + error.message);
            }
        }
        if (extracted.length) {
            setInputValue((current) => (current.trim() ? current.trim() + "\n\n" : "") + extracted.join("\n\n"));
        }
        event.target.value = "";
    };

    const toggleVoiceInput = async () => {
        if (recognitionRef.current) {
            const active = recognitionRef.current;
            recognitionRef.current = null;
            active.stop();
            setIsListening(false);
            return;
        }
        const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SpeechRecognition) {
            window.alert("Speech recognition is not available in this version of Chrome.");
            return;
        }
        try {
            const voiceSettings = await getProviderSettings();
            const recognition = new SpeechRecognition();
            recognition.lang = navigator.language || "en-GB";
            recognition.interimResults = true;
            recognition.continuous = !!voiceSettings.handsFree;
            recognition.onresult = (event) => {
                let transcript = "";
                for (let i = event.resultIndex; i < event.results.length; i++) {
                    if (event.results[i].isFinal) transcript += event.results[i][0].transcript;
                }
                if (transcript.trim()) {
                    setInputValue((current) => (current.trim() ? current.trim() + " " : "") + transcript.trim());
                }
            };
            recognition.onerror = (event) => {
                if (event.error !== "no-speech" && event.error !== "aborted") console.warn("[Trust5] Speech recognition error:", event.error);
            };
            recognition.onend = () => {
                if (recognitionRef.current === recognition && voiceSettings.handsFree) {
                    try { recognition.start(); } catch (_) { /* browser may still be closing the prior session */ }
                } else if (recognitionRef.current === recognition) {
                    recognitionRef.current = null;
                    setIsListening(false);
                }
            };
            recognitionRef.current = recognition;
            recognition.start();
            setIsListening(true);
        } catch (error) {
            window.alert("Could not start microphone: " + error.message);
        }
    };

    useEffect(() => () => {
        if (recognitionRef.current) {
            recognitionRef.current.onend = null;
            recognitionRef.current.stop();
            recognitionRef.current = null;
        }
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
            {hasApiKeys === false && isTyping && <ApiKeyPopup />}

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
                <input ref={fileInputRef} type="file" multiple hidden accept=".txt,.md,.markdown,.csv,.tsv,.json,.xml,.html,.htm,.js,.jsx,.ts,.tsx,.css,.py,.sql,.log,.yaml,.yml,.toml,.ini,.sh,.ps1" onChange={handleFiles} />
                <div className="buttons-container">
                    <button type="button" className="voice-input-button" onClick={() => fileInputRef.current?.click()} title="Attach text or code files" aria-label="Attach files">Attach</button>
                    <button type="button" className={`voice-input-button ${isListening ? "voice-listening" : ""}`} onClick={toggleVoiceInput} title={isListening ? "Stop microphone" : "Start voice input"} aria-label={isListening ? "Stop microphone" : "Start voice input"}>
                        {isListening ? "Stop mic" : "Mic"}
                    </button>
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
