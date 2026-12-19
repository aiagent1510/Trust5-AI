"use strict";
const FORMAT = "trust5-knowledge-library";
const SCHEMA_VERSION = 1;
const MAX_ARCHIVE_BYTES = 100 * 1024 * 1024;
const MAX_DOCUMENTS = 500;
const MAX_CHUNKS = 25000;
const MAX_CHUNK_CHARS = 1000000;
const MAX_EMBEDDING_DIMENSIONS = 8192;
function invalid(message) { throw new Error("Knowledge Library import rejected: " + message); }
function boundedString(value, max, label, allowEmpty = true) {
    if (typeof value !== "string" || value.length > max || (!allowEmpty && !value.trim())) invalid("invalid " + label + ".");
    return value;
}
function createKnowledgeArchive(documents, chunks, exportedAt = new Date().toISOString()) {
    const archive = { format: FORMAT, schemaVersion: SCHEMA_VERSION, exportedAt, documents, chunks };
    validateKnowledgeArchive(archive);
    return archive;
}
function validateKnowledgeArchive(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) invalid("expected a JSON object.");
    if (value.format !== FORMAT || value.schemaVersion !== SCHEMA_VERSION) invalid("unsupported format or schema version.");
    if (!Array.isArray(value.documents) || value.documents.length > MAX_DOCUMENTS) invalid("document list is malformed or exceeds the limit.");
    if (!Array.isArray(value.chunks) || value.chunks.length > MAX_CHUNKS) invalid("chunk list is malformed or exceeds the limit.");
    const docs = new Map();
    for (const doc of value.documents) {
        if (!doc || typeof doc !== "object" || Array.isArray(doc)) invalid("a document record is malformed.");
        const id = boundedString(doc.id, 200, "document ID", false);
        if (docs.has(id)) invalid("duplicate document ID.");
        const normalized = {
            id, name: boundedString(doc.name, 512, "document name", false),
            type: boundedString(String(doc.type || ""), 128, "document type"),
            size: Number.isSafeInteger(doc.size) && doc.size >= 0 ? doc.size : 0,
            characterCount: Number.isSafeInteger(doc.characterCount) && doc.characterCount >= 0 ? doc.characterCount : 0,
            chunkCount: Number.isSafeInteger(doc.chunkCount) && doc.chunkCount >= 0 ? doc.chunkCount : 0,
            embeddingModel: doc.embeddingModel == null ? null : boundedString(doc.embeddingModel, 256, "embedding model"),
            addedAt: boundedString(String(doc.addedAt || ""), 64, "added date"),
        };
        docs.set(id, normalized);
    }
    const chunkIds = new Set();
    const chunkKeys = new Set();
    const counts = new Map();
    let totalChars = 0;
    const chunks = value.chunks.map((chunk) => {
        if (!chunk || typeof chunk !== "object" || Array.isArray(chunk)) invalid("a chunk record is malformed.");
        const id = boundedString(chunk.id, 256, "chunk ID", false);
        const documentId = boundedString(chunk.documentId, 200, "chunk document ID", false);
        const doc = docs.get(documentId);
        if (!doc) invalid("a chunk references a missing document.");
        if (chunkIds.has(id)) invalid("duplicate chunk ID.");
        chunkIds.add(id);
        if (!Number.isSafeInteger(chunk.index) || chunk.index < 0 || chunk.index >= doc.chunkCount) invalid("a chunk index is invalid.");
        const chunkKey = documentId + ":" + chunk.index;
        if (chunkKeys.has(chunkKey)) invalid("duplicate chunk index for a document.");
        chunkKeys.add(chunkKey);
        counts.set(documentId, (counts.get(documentId) || 0) + 1);
        const content = boundedString(chunk.content, MAX_CHUNK_CHARS, "chunk text", false);
        totalChars += content.length;
        if (totalChars > MAX_ARCHIVE_BYTES) invalid("combined chunk text exceeds the archive limit.");
        const terms = Array.isArray(chunk.terms) ? chunk.terms.slice(0, 1000).map((term) => boundedString(term, 100, "search term", false)) : [];
        let embedding = null;
        if (chunk.embedding != null) {
            if (!Array.isArray(chunk.embedding) || !chunk.embedding.length || chunk.embedding.length > MAX_EMBEDDING_DIMENSIONS || chunk.embedding.some((n) => !Number.isFinite(n))) invalid("an embedding vector is invalid.");
            embedding = chunk.embedding;
        }
        return {
            id, documentId, documentName: boundedString(chunk.documentName || doc.name, 512, "chunk document name", false),
            index: chunk.index,
            startChar: Number.isSafeInteger(chunk.startChar) && chunk.startChar >= 0 ? chunk.startChar : 0,
            endChar: Number.isSafeInteger(chunk.endChar) && chunk.endChar >= 0 ? chunk.endChar : content.length,
            content, terms, embedding,
            embeddingModel: chunk.embeddingModel == null ? null : boundedString(chunk.embeddingModel, 256, "chunk embedding model"),
        };
    });
    for (const [id, doc] of docs) if ((counts.get(id) || 0) !== doc.chunkCount) invalid("chunk count does not match document metadata.");
    return { format: FORMAT, schemaVersion: SCHEMA_VERSION, exportedAt: boundedString(String(value.exportedAt || ""), 64, "export date"), documents: [...docs.values()], chunks };
}
module.exports = { FORMAT, SCHEMA_VERSION, MAX_ARCHIVE_BYTES, MAX_DOCUMENTS, MAX_CHUNKS, createKnowledgeArchive, validateKnowledgeArchive };
