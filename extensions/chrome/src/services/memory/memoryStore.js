import { scoreMemoryMatch } from "./memoryUtils.cjs";

const DB_NAME = "trust5-memory";
const STORE = "memories";
const MAX_MEMORY_LENGTH = 4000;

async function openDatabase() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, 1);
        request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "id" });
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("Could not open memory storage."));
    });
}

function transactionDone(transaction) {
    return new Promise((resolve, reject) => {
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error || new Error("Memory storage failed."));
        transaction.onabort = () => reject(transaction.error || new Error("Memory storage was interrupted."));
    });
}

export async function addMemory(content, label = "") {
    const cleanContent = String(content || "").trim().slice(0, MAX_MEMORY_LENGTH);
    if (!cleanContent) throw new Error("Enter a memory note before saving.");
    const db = await openDatabase();
    try {
        const record = { id: crypto.randomUUID(), label: String(label || "").trim().slice(0, 120) || "Saved note", content: cleanContent, createdAt: new Date().toISOString() };
        const tx = db.transaction(STORE, "readwrite"); tx.objectStore(STORE).add(record); await transactionDone(tx); return record;
    } finally { db.close(); }
}

export async function listMemories() {
    const db = await openDatabase();
    try {
        const tx = db.transaction(STORE, "readonly");
        const req = tx.objectStore(STORE).getAll();
        const records = await new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result || []); req.onerror = () => reject(req.error); });
        return records.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    } finally { db.close(); }
}

export async function updateMemory(memoryId, content, label = "") {
    const cleanContent = String(content || "").trim().slice(0, MAX_MEMORY_LENGTH);
    if (!memoryId || !cleanContent) throw new Error("A saved note and non-empty content are required.");
    const db = await openDatabase();
    try {
        const tx = db.transaction(STORE, "readwrite"), store = tx.objectStore(STORE), done = transactionDone(tx);
        const existing = await new Promise((resolve, reject) => { const req = store.get(memoryId); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        if (!existing) throw new Error("This memory note no longer exists.");
        const updated = { ...existing, label: String(label || "").trim().slice(0, 120) || "Saved note", content: cleanContent, updatedAt: new Date().toISOString() };
        store.put(updated); await done; return updated;
    } finally { db.close(); }
}

export async function deleteMemory(memoryId) {
    const db = await openDatabase();
    try { const tx = db.transaction(STORE, "readwrite"); tx.objectStore(STORE).delete(memoryId); await transactionDone(tx); }
    finally { db.close(); }
}

export async function deleteAllMemories() {
    const db = await openDatabase();
    try { const tx = db.transaction(STORE, "readwrite"); tx.objectStore(STORE).clear(); await transactionDone(tx); }
    finally { db.close(); }
}

export async function importMemories(payload) {
    const items = Array.isArray(payload) ? payload : Array.isArray(payload?.memories) ? payload.memories : [];
    const normalized = items.slice(0, 500).map((item) => ({ label: String(item?.label || "Saved note").trim().slice(0, 120) || "Saved note", content: String(item?.content || "").trim().slice(0, MAX_MEMORY_LENGTH) })).filter((item) => item.content);
    if (!normalized.length) return { added: 0, skipped: items.length };
    const db = await openDatabase();
    try {
        const tx = db.transaction(STORE, "readwrite"), store = tx.objectStore(STORE), done = transactionDone(tx);
        const req = store.getAll();
        const existing = await new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result || []); req.onerror = () => reject(req.error); });
        const seen = new Set(existing.map((item) => String(item.content || "").trim().toLowerCase()));
        let added = 0, skipped = 0;
        for (const item of normalized) {
            const key = item.content.toLowerCase();
            if (seen.has(key)) { skipped++; continue; }
            seen.add(key); store.add({ id: crypto.randomUUID(), ...item, createdAt: new Date().toISOString() }); added++;
        }
        await done; return { added, skipped: skipped + items.length - normalized.length };
    } finally { db.close(); }
}

export async function searchMemories(query, options = {}) {
    const limit = Math.min(8, Math.max(1, Number(options.limit) || 5));
    return (await listMemories()).map((record) => ({ ...record, score: scoreMemoryMatch(query, record.label + " " + record.content) })).filter((record) => record.score > 0).sort((a, b) => b.score - a.score || String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, limit);
}
