import React, { useEffect, useState } from "react";
import { getKnowledgeSourceContext } from "../services/files/knowledgeBase";
import "./KnowledgeSourceViewer.css";

export default function KnowledgeSourceViewer({ documentId, chunkIndex }) {
    const [source, setSource] = useState(null);
    const [error, setError] = useState("");
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        let active = true;
        getKnowledgeSourceContext(documentId, chunkIndex).then((result) => {
            if (active) setSource(result);
        }).catch((cause) => {
            if (active) setError(cause?.message || "Could not open this knowledge source.");
        }).finally(() => { if (active) setLoading(false); });
        return () => { active = false; };
    }, [documentId, chunkIndex]);

    const returnToSettings = () => {
        const path = chrome.runtime.getManifest().options_ui?.page || "options.html";
        window.location.assign(chrome.runtime.getURL(path));
    };

    return <main className="trust5-source-viewer">
        <header className="trust5-source-header">
            <div><span>Trust5 Knowledge Library</span><h1>{source?.document.name || "Source excerpt"}</h1></div>
            <button type="button" onClick={returnToSettings}>Back to settings</button>
        </header>
        {loading ? <p role="status">Opening the saved source…</p> : error ? <p className="trust5-source-error" role="alert">{error}</p> : source && <>
            <p className="trust5-source-note">This is locally extracted text from the source file, with the selected chunk and adjacent context. Original formatting, page layout, formulas, and images may not be preserved; spreadsheet formulas are not recalculated.</p>
            <p className="trust5-source-meta">{source.document.type || "Document"} · excerpt {source.selectedChunkIndex + 1} of {source.totalChunks} · {source.document.characterCount.toLocaleString()} extracted characters</p>
            <div className="trust5-source-excerpts">
                {source.chunks.map((chunk) => <article key={chunk.index} className={chunk.selected ? "trust5-source-excerpt selected" : "trust5-source-excerpt"} aria-current={chunk.selected ? "location" : undefined}>
                    <h2>{chunk.selected ? "Selected evidence" : "Nearby context"} · chunk {chunk.index + 1}{chunk.startChar !== null && chunk.endChar !== null ? ` · characters ${chunk.startChar}–${chunk.endChar}` : ""}</h2>
                    <pre>{chunk.content}</pre>
                </article>)}
            </div>
        </>}
    </main>;
}
