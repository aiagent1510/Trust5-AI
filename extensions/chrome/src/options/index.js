import React from "react";
import { createRoot } from "react-dom/client";
import Options from "./Options";
import KnowledgeSourceViewer from "./KnowledgeSourceViewer";

// Keep the existing settings experience intact; deep-link source evidence to a focused local viewer.
const params = new URLSearchParams(window.location.search);
const sourceDocumentId = params.get("sourceDocument");
const sourceChunkIndex = Number(params.get("sourceChunk"));
const root = createRoot(document.getElementById("root"));
root.render(sourceDocumentId && Number.isInteger(sourceChunkIndex) && sourceChunkIndex >= 0
    ? <KnowledgeSourceViewer documentId={sourceDocumentId} chunkIndex={sourceChunkIndex} />
    : <Options />);
