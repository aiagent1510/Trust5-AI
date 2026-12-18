import React, { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import "./ChatStyles.css";

const SidekickMessage = ({ text, streaming = false, onRegenerate, timestamp }) => {
    const [copied, setCopied] = useState(false);
    const content = String(text || "");
    const timeStamp = timestamp || new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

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
            <div className="message-header">
                <span className="message-role">Trust5</span>
                <span className="message-time">{timeStamp}</span>
            </div>
            <div className="message-content">
                <div className="sidekick-markdown">
                    <ReactMarkdown
                        remarkPlugins={[remarkGfm]}
                        components={{
                            a: ({ children, ...props }) => (
                                <a {...props} target="_blank" rel="noopener noreferrer">{children}</a>
                            ),
                            pre: ({ children, ...props }) => (
                                <div className="code-block-wrapper" {...props}>
                                    <button type="button" className="code-copy-button" onClick={copyResponse} title="Copy code">
                                        {copied ? "✓" : "⎘"}
                                    </button>
                                    {children}
                                </div>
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
