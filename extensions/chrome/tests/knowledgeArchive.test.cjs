const test = require("node:test");
const assert = require("node:assert/strict");
const { createKnowledgeArchive, validateKnowledgeArchive, MAX_ARCHIVE_BYTES } = require("../src/services/files/knowledgeArchive.cjs");

const documents = [{ id: "doc-a", name: "handbook.md", type: "text/markdown", size: 23, characterCount: 23, chunkCount: 1, embeddingModel: "nomic-embed-text", addedAt: "2026-01-01T00:00:00.000Z" }];
const chunks = [{ id: "doc-a:0", documentId: "doc-a", documentName: "handbook.md", index: 0, startChar: 0, endChar: 23, content: "Trust5 knowledge excerpt", terms: ["trust5", "knowledge"], embedding: [0.1, -0.2], embeddingModel: "nomic-embed-text" }];

test("knowledge archive preserves local document, retrieval chunk, and compatible embedding metadata", () => {
    const archive = createKnowledgeArchive(documents, chunks, "2026-01-02T00:00:00.000Z");
    assert.equal(archive.format, "trust5-knowledge-library");
    assert.equal(archive.schemaVersion, 1);
    assert.deepEqual(validateKnowledgeArchive(archive), archive);
});

test("knowledge archive rejects unsupported schema, orphan chunks, duplicates and malformed vectors", () => {
    const archive = createKnowledgeArchive(documents, chunks);
    assert.throws(() => validateKnowledgeArchive({ ...archive, schemaVersion: 99 }), /unsupported format or schema/);
    assert.throws(() => validateKnowledgeArchive({ ...archive, chunks: [{ ...chunks[0], documentId: "missing" }] }), /missing document/);
    assert.throws(() => validateKnowledgeArchive({ ...archive, chunks: [chunks[0], chunks[0]] }), /duplicate chunk ID/);
    assert.throws(() => validateKnowledgeArchive({ ...archive, chunks: [{ ...chunks[0], embedding: [0, Infinity] }] }), /embedding vector is invalid/);
    assert.throws(() => validateKnowledgeArchive({ ...archive, chunks: [{ ...chunks[0], index: 2 }] }), /chunk index is invalid/);
});

test("knowledge archive rejects chunk-count mismatches and enforces collection limits", () => {
    const archive = createKnowledgeArchive(documents, chunks);
    assert.throws(() => validateKnowledgeArchive({ ...archive, chunks: [] }), /chunk count does not match/);
    assert.throws(() => validateKnowledgeArchive({ ...archive, documents: Array(501).fill(documents[0]) }), /exceeds the limit/);
    assert.equal(MAX_ARCHIVE_BYTES, 100 * 1024 * 1024);
});
