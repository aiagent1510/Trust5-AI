import { extractDocumentFile } from "./documentIngestion";
import { getProviderSettings } from "../ai/providerRouter";
import { createOllamaEmbeddings, cosineSimilarity } from "../ai/ollamaEmbeddings";

const DB_NAME = "trust5-knowledge";
const DB_VERSION = 3;
const EMBEDDING_BATCH_SIZE = 16;
const MAX_SEMANTIC_SCAN_CHUNKS = 5000;
const DOCUMENTS = "documents";
const CHUNKS = "chunks";
const CHUNK_SIZE = 1400;
const CHUNK_OVERLAP = 220;

function openDatabase() {
    return new Promise((resolve, reject) => {
        if (!("indexedDB" in window)) {
            reject(new Error("This browser does not support local document storage."));
            return;
        }
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains(DOCUMENTS)) {
                db.createObjectStore(DOCUMENTS, { keyPath: "id" });
            }
            if (!db.objectStoreNames.contains(CHUNKS)) {
                const chunks = db.createObjectStore(CHUNKS, { keyPath: "id" });
                chunks.createIndex("documentId", "documentId", { unique: false });
                chunks.createIndex("terms", "terms", { unique: false, multiEntry: true });
            } else {
                const chunks = request.transaction.objectStore(CHUNKS);
                if (!chunks.indexNames.contains("terms")) {
                    chunks.createIndex("terms", "terms", { unique: false, multiEntry: true });
                }
            }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("Could not open the Trust5 knowledge library."));
        request.onblocked = () => reject(new Error("Close other Trust5 windows to upgrade the local knowledge library."));
    });
}

function tokenize(value) {
    return String(value || "")
        .toLocaleLowerCase()
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .match(/[a-z0-9]{2,}/g) || [];
}

function makeChunks(text) {
    const normalized = String(text || "").replace(/\r/g, "").replace(/[ \t]+/g, " ").trim();
    const chunks = [];
    let start = 0;
    while (start < normalized.length) {
        let end = Math.min(start + CHUNK_SIZE, normalized.length);
        if (end < normalized.length) {
            const boundary = normalized.lastIndexOf(" ", end);
            if (boundary > start + CHUNK_SIZE * 0.65) end = boundary;
        }
        const content = normalized.slice(start, end).trim();
        if (content) chunks.push({ content, start, end });
        if (end >= normalized.length) break;
        start = Math.max(start + 1, end - CHUNK_OVERLAP);
    }
    return chunks;
}

async function createDocumentEmbeddings(pieces, settings, onProgress) {
    const vectors = [];
    const texts = pieces.map((piece) => piece.content);
    for (let offset = 0; offset < texts.length; offset += EMBEDDING_BATCH_SIZE) {
        const batch = texts.slice(offset, offset + EMBEDDING_BATCH_SIZE);
        const embeddings = await createOllamaEmbeddings(batch, {
            baseUrl: settings.ollamaBaseUrl,
            model: settings.embeddingModel,
        });
        vectors.push(...embeddings);
        const completed = Math.min(offset + batch.length, texts.length);
        onProgress({
            stage: "Semantic indexing",
            percent: 35 + Math.round((completed / texts.length) * 50),
        });
    }
    return vectors.length === pieces.length ? vectors : null;
}

function transactionDone(transaction) {
    return new Promise((resolve, reject) => {
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error || new Error("Knowledge library transaction failed."));
        transaction.onabort = () => reject(transaction.error || new Error("Knowledge library transaction was cancelled."));
    });
}

export async function addDocumentToKnowledge(file, onProgress = () => {}) {
    const db = await openDatabase();
    try {
        onProgress({ stage: "Reading", percent: 5 });
        const text = await extractDocumentFile(file);
        if (!text || !text.trim()) throw new Error("No readable text was found in this file.");
        const pieces = makeChunks(text);
        if (!pieces.length) throw new Error("The document did not contain any searchable text.");
        const id = (typeof crypto !== "undefined" && crypto.randomUUID)
            ? crypto.randomUUID()
            : "doc-" + Date.now() + "-" + Math.random().toString(36).slice(2);
        // Initialise semantic-indexing metadata before constructing the document.
        // Keeping this declaration first avoids a temporal-dead-zone error that
        // previously prevented every document from being added to the library.
        let embeddings = null;
        let embeddingModel = null;
        try {
            const settings = await getProviderSettings();
            if (settings.embeddingModel && settings.ollamaBaseUrl) {
                embeddings = await createDocumentEmbeddings(pieces, settings, onProgress);
                if (embeddings) embeddingModel = settings.embeddingModel;
            }
        } catch (error) {
            console.warn("[Trust5] Local semantic indexing unavailable; using keyword search:", error);
            onProgress({ stage: "Keyword indexing", percent: 85 });
        }
        const document = {
            id,
            name: file.name,
            type: file.type || file.name.split(".").pop().toLowerCase(),
            size: file.size,
            characterCount: text.length,
            chunkCount: pieces.length,
            embeddingModel,
            addedAt: new Date().toISOString(),
        };
        onProgress({ stage: "Saving to library", percent: 90 });
        const tx = db.transaction([DOCUMENTS, CHUNKS], "readwrite");
        tx.objectStore(DOCUMENTS).add(document);
        const store = tx.objectStore(CHUNKS);
        pieces.forEach((piece, index) => {
            store.add({
                id: id + ":" + index,
                documentId: id,
                documentName: file.name,
                index,
                content: piece.content,
                terms: tokenize(piece.content),
                embedding: embeddings ? embeddings[index] : null,
                embeddingModel,
            });
        });
        await transactionDone(tx);
        onProgress({ stage: "Indexed", percent: 100 });
        return document;
    } catch (error) {
        if (error && (error.name === "QuotaExceededError" || error.name === "NS_ERROR_DOM_QUOTA_REACHED")) {
            throw new Error("The browser's local storage quota was reached. Remove older knowledge documents or add smaller files.");
        }
        throw error;
    } finally {
        db.close();
    }
}

export async function listKnowledgeDocuments() {
    const db = await openDatabase();
    try {
        const tx = db.transaction(DOCUMENTS, "readonly");
        const request = tx.objectStore(DOCUMENTS).getAll();
        const documents = await new Promise((resolve, reject) => {
            request.onsuccess = () => resolve(request.result || []);
            request.onerror = () => reject(request.error);
        });
        return documents.sort((a, b) => String(b.addedAt).localeCompare(String(a.addedAt)));
    } finally {
        db.close();
    }
}

export async function deleteKnowledgeDocument(documentId) {
    const db = await openDatabase();
    try {
        const tx = db.transaction([DOCUMENTS, CHUNKS], "readwrite");
        tx.objectStore(DOCUMENTS).delete(documentId);
        const index = tx.objectStore(CHUNKS).index("documentId");
        const request = index.openKeyCursor(IDBKeyRange.only(documentId));
        request.onsuccess = () => {
            const cursor = request.result;
            if (cursor) {
                tx.objectStore(CHUNKS).delete(cursor.primaryKey);
                cursor.continue();
            }
        };
        await transactionDone(tx);
    } finally {
        db.close();
    }
}

export async function searchKnowledgeBase(query, options = {}) {
    const terms = [...new Set(tokenize(query))];
    if (!terms.length) return [];
    const limit = Math.min(8, Math.max(1, Number(options.limit) || 5));
    let queryVector = null;
    let queryEmbeddingModel = null;
    try {
        const settings = await getProviderSettings();
        if (settings.embeddingModel && settings.ollamaBaseUrl) {
            const vectors = await createOllamaEmbeddings([query], {
                baseUrl: settings.ollamaBaseUrl,
                model: settings.embeddingModel,
            });
            queryVector = vectors[0] || null;
            if (queryVector) queryEmbeddingModel = settings.embeddingModel;
        }
    } catch (error) {
        console.warn("[Trust5] Semantic query unavailable; using keyword search:", error);
    }
    const db = await openDatabase();
    try {
        const tx = db.transaction([DOCUMENTS, CHUNKS], "readonly");
        const chunkIndex = tx.objectStore(CHUNKS).index("terms");
        const selectedTerms = terms.slice(0, 10);
        const requests = selectedTerms.map((term) => {
            const range = IDBKeyRange.only(term);
            const matches = chunkIndex.getAll(range, 250);
            const frequency = chunkIndex.count(range);
            return {
                matches: new Promise((resolve, reject) => {
                    matches.onsuccess = () => resolve(matches.result || []);
                    matches.onerror = () => reject(matches.error);
                }),
                frequency: new Promise((resolve, reject) => {
                    frequency.onsuccess = () => resolve(frequency.result || 0);
                    frequency.onerror = () => reject(frequency.error);
                }),
            };
        });
        const documentRequest = tx.objectStore(DOCUMENTS).getAll();
        const totalChunksRequest = tx.objectStore(CHUNKS).count();
        const semanticChunksRequest = queryVector ? tx.objectStore(CHUNKS).getAll(null, MAX_SEMANTIC_SCAN_CHUNKS) : null;
        const [termResults, documents, totalChunks, semanticChunks] = await Promise.all([
            Promise.all(requests.map(async (request) => ({
                matches: await request.matches,
                frequency: await request.frequency,
            }))),
            new Promise((resolve, reject) => {
                documentRequest.onsuccess = () => resolve(documentRequest.result || []);
                documentRequest.onerror = () => reject(documentRequest.error);
            }),
            new Promise((resolve, reject) => {
                totalChunksRequest.onsuccess = () => resolve(totalChunksRequest.result || 0);
                totalChunksRequest.onerror = () => reject(totalChunksRequest.error);
            }),
            semanticChunksRequest ? new Promise((resolve, reject) => {
                semanticChunksRequest.onsuccess = () => resolve(semanticChunksRequest.result || []);
                semanticChunksRequest.onerror = () => reject(semanticChunksRequest.error);
            }) : Promise.resolve([]),
        ]);
        const candidates = termResults.flatMap((item) => item.matches);
        const semanticCandidates = queryVector ? semanticChunks
            .filter((chunk) => Array.isArray(chunk.embedding) && chunk.embeddingModel === queryEmbeddingModel)
            .map((chunk) => ({ chunk, similarity: cosineSimilarity(queryVector, chunk.embedding) }))
            .filter((item) => item.similarity !== null)
            .sort((a, b) => b.similarity - a.similarity)
            .slice(0, 100)
            .map((item) => item.chunk) : [];
        const uniqueChunks = new Map([...candidates, ...semanticCandidates].map((chunk) => [chunk.id, chunk]));
        const chunks = [...uniqueChunks.values()];
        if (!chunks.length) return [];
        const globalDocumentFrequency = new Map(selectedTerms.map((term, index) => [term, termResults[index].frequency]));
        const documentMap = new Map(documents.map((doc) => [doc.id, doc]));
        const total = Math.max(1, totalChunks);
        const scored = chunks.map((chunk) => {
            const chunkTerms = chunk.terms || tokenize(chunk.content);
            const frequencies = new Map();
            chunkTerms.forEach((term) => frequencies.set(term, (frequencies.get(term) || 0) + 1));
            let score = 0;
            selectedTerms.forEach((term) => {
                const tf = frequencies.get(term) || 0;
                if (!tf) return;
                const df = globalDocumentFrequency.get(term) || 0;
                const idf = Math.log(1 + (total - df + 0.5) / (df + 0.5));
                score += idf * (tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * chunkTerms.length / 220));
            });
            const exactPhrase = String(chunk.content).toLocaleLowerCase().includes(String(query).toLocaleLowerCase().trim());
            if (exactPhrase && query.trim().length > 5) score += 2;
            const similarity = queryVector && Array.isArray(chunk.embedding)
                ? cosineSimilarity(queryVector, chunk.embedding)
                : null;
            return { ...chunk, score, similarity, document: documentMap.get(chunk.documentId) };
        }).filter((chunk) => (chunk.score > 0.08 || (chunk.similarity !== null && chunk.similarity > 0.2)) && chunk.document);
        const maxLexicalScore = Math.max(0, ...scored.map((chunk) => chunk.score));
        scored.forEach((chunk) => {
            if (chunk.similarity !== null) {
                const semanticScore = Math.max(0, Math.min(1, chunk.similarity));
                const lexicalScore = maxLexicalScore > 0 ? chunk.score / maxLexicalScore : 0;
                chunk.rankScore = semanticScore * 0.7 + lexicalScore * 0.3;
            } else {
                chunk.rankScore = queryVector && maxLexicalScore > 0
                    ? (chunk.score / maxLexicalScore) * 0.3
                    : chunk.score;
            }
        });
        scored.sort((a, b) => b.rankScore - a.rankScore);
        return scored.slice(0, limit).map((chunk) => ({
            documentId: chunk.documentId,
            documentName: chunk.documentName,
            chunkIndex: chunk.index,
            score: Number(chunk.rankScore.toFixed(3)),
            matchType: chunk.similarity !== null ? "hybrid" : "keyword",
            content: chunk.content,
        }));
    } finally {
        db.close();
    }
}

export function buildKnowledgeContext(results) {
    if (!Array.isArray(results) || !results.length) return "";
    const sources = results.map((item, index) =>
        "[Source " + (index + 1) + ": " + item.documentName + ", section " + (item.chunkIndex + 1) + "]\n" + item.content
    );
    return [
        "The following excerpts were retrieved from the user's private Trust5 Knowledge Library.",
        "Use them as reference material when relevant. Cite source filenames and section numbers in your answer.",
        "Do not claim that a source says something unless the excerpt supports it. If the excerpts do not answer the question, say so and answer from general knowledge separately.",
        sources.join("\n\n"),
    ].join("\n\n");
}


export async function exportKnowledgeBase() {
    const db = await openDatabase();
    try {
        const tx = db.transaction([DOCUMENTS, CHUNKS], "readonly");
        const [documents, chunks] = await Promise.all([
            new Promise((resolve, reject) => {
                const request = tx.objectStore(DOCUMENTS).getAll();
                request.onsuccess = () => resolve(request.result || []);
                request.onerror = () => reject(request.error || new Error("Could not export Knowledge Library documents."));
            }),
            new Promise((resolve, reject) => {
                const request = tx.objectStore(CHUNKS).getAll();
                request.onsuccess = () => resolve(request.result || []);
                request.onerror = () => reject(request.error || new Error("Could not export Knowledge Library chunks."));
            }),
        ]);
        return { documents, chunks };
    } finally {
        db.close();
    }
}

export async function importKnowledgeBase(payload) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Invalid Knowledge Library backup.");
    const documents = Array.isArray(payload.documents) ? payload.documents : [];
    const chunks = Array.isArray(payload.chunks) ? payload.chunks : [];
    if (documents.length > 5000 || chunks.length > 100000) throw new Error("Knowledge Library backup exceeds the supported document or chunk count.");
    const documentIds = new Set();
    const safeDocuments = documents.filter((item) => {
        if (!item || typeof item.id !== "string" || !item.id || typeof item.name !== "string") return false;
        if (documentIds.has(item.id)) return false;
        documentIds.add(item.id);
        return true;
    });
    const safeChunks = chunks.filter((item) =>
        item && typeof item.id === "string" && item.id &&
        typeof item.documentId === "string" && documentIds.has(item.documentId) &&
        typeof item.content === "string" && item.content.length <= CHUNK_SIZE + 200
    );
    const db = await openDatabase();
    try {
        const tx = db.transaction([DOCUMENTS, CHUNKS], "readwrite");
        const documentStore = tx.objectStore(DOCUMENTS);
        const chunkStore = tx.objectStore(CHUNKS);
        safeDocuments.forEach((item) => documentStore.put(item));
        safeChunks.forEach((item) => chunkStore.put(item));
        await transactionDone(tx);
        return { documents: safeDocuments.length, chunks: safeChunks.length };
    } finally {
        db.close();
    }
}
