import React from "react";
import "./ChatStyles.css";

const UserMessage = ({ text, images = [], knowledgeSources = [] }) => {
    const openKnowledgeSource = (source) => {
        if (!source?.documentId || !Number.isInteger(source.chunkIndex)) return;
        const optionsPage = chrome.runtime.getManifest().options_ui?.page || "options.html";
        const url = new URL(chrome.runtime.getURL(optionsPage));
        url.searchParams.set("sourceDocument", source.documentId);
        url.searchParams.set("sourceChunk", String(source.chunkIndex));
        chrome.tabs.create({ url: url.toString() }, () => {
            if (chrome.runtime.lastError) console.warn("Could not open the local source excerpt:", chrome.runtime.lastError.message);
        });
    };

    return (
        <div className="user-message">
            <div className="message-bubble">{text}{images.map((image, index) => <img key={index} className="user-shared-frame" src={`data:${image.mimeType};base64,${image.data}`} alt="User-shared image" />)}</div>
            {knowledgeSources.length > 0 && <details className="trust5-knowledge-evidence"><summary>Knowledge sources provided · {knowledgeSources.length}</summary><ul>{knowledgeSources.map((source, index) => <li key={index}><strong>{source.sourceRef}</strong><p>{source.content}</p>{source.documentId && Number.isInteger(source.chunkIndex) && <button type="button" className="trust5-source-open" onClick={() => openKnowledgeSource(source)}>Open source excerpt</button>}</li>)}</ul></details>}
        </div>
    );
};

export default UserMessage;
