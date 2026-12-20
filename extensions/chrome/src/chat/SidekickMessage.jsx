import React, { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import "./ChatStyles.css";

const SidekickMessage = ({ text, reasoning = "", streaming = false, onRegenerate }) => {
    const [copied, setCopied] = useState(false);
    const content = String(text || "");
    const thought = String(reasoning || "");

    const copyResponse = async () => {
        try {
            await navigator.clipboard.writeText(content);
            setCopied(true);
            setTimeout(() => setCopied(false), 1400);
        } catch (error) {
            console.warn("[Trust5] Could not copy assistant response:", error);
        }
    };

    return (
        <article className="sidekick-message" aria-label="Assistant response">
            <div className="message-content">
                {thought && <details className="sidekick-thinking" open={streaming && !content}>
                    <summary>{streaming && !content ? "Thinking…" : "Thinking"}</summary>
                    <div className="sidekick-thinking-text">{thought}</div>
                </details>}
                <div className="sidekick-markdown">
                    <ReactMarkdown
                        remarkPlugins={[remarkGfm]}
                        components={{
                            a: ({ children, ...props }) => (
                                <a {...props} target="_blank" rel="noopener noreferrer">{children}</a>
                            ),
                        }}
                    >
                        {content}
                    </ReactMarkdown>
                    {streaming && <span className="typing-cursor" aria-hidden="true">▍</span>}
                </div>
                {!streaming && content && <div className="sidekick-message-actions">
                    <button type="button" className="sidekick-copy-button" onClick={copyResponse} aria-label="Copy assistant response">
                        {copied ? "Copied" : "Copy"}
                    </button>
                    {onRegenerate && <button type="button" className="sidekick-copy-button" onClick={onRegenerate} aria-label="Regenerate assistant response">Regenerate</button>}
                </div>}
            </div>
        </article>
    );
};

export default SidekickMessage;
