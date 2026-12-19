import memoryUtils from "./memoryUtils.cjs";

const { scoreMemoryMatch, normalizeMemoryImport } = memoryUtils
const DB_NAME = "Trust5MemoryDB";
const DB_VERSION = 1;
const STORE = "memories";
const MAX_MEMORY_LENGTH = 6000;

function openDatabase() {
    return new Promise((resolve, reject) => {
        if (typeof indexedDB === "undefined") {
            reject(new Error("Local browser storage is not available."));
            return;
        }
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains(STORE)) {
                const store = db.createObjectStore(STORE, { keyPath: "id" });
                store.createIndex("createdAt", "createdAt");
            }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("Could not open Trust5 Memory."));
        request.onblocked = () => reject(new Error("Trust5 Memory is busy in another extension window. Close duplicate Trust5 panels and try again."));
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
        const record = {
            id: (typeof crypto !== "undefined" && crypto.randomUUID)
                ? crypto.randomUUID()
                : "memory-" + Date.now() + "-" + Math.random().toString(36).slice(2),
            label: String(label || "").trim().slice(0, 120) || "Saved note",
            content: cleanContent,
            createdAt: new Date().toISOString(),
        };
        const tx = db.transaction(STORE, "readwrite");
        tx.objectStore(STORE).add(record);
        await transactionDone(tx);
        return record;
    } finally {
        db.close();
    }
}

export async function listMemories() {
    const db = await openDatabase();
    try {
        const tx = db.transaction(STORE, "readonly");
        const request = tx.objectStore(STORE).getAll();
        const records = await new Promise((resolve, reject) => {
            request.onsuccess = () => resolve(request.result || []);
            request.onerror = () => reject(request.error);
        });
        return records.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    } finally {
        db.close();
    }
}

export async function updateMemory(memoryId, content, label = "") {
    const cleanContent = String(content || "").trim().slice(0, MAX_MEMORY_LENGTH);
    if (!memoryId || !cleanContent) throw new Error("A saved note and non-empty content are required.");
    const db = await openDatabase();
    try {
        const tx = db.transaction(STORE, "readwrite");
        const done = transactionDone(tx);
        const store = tx.objectStore(STORE);
        const existing = await new Promise((resolve, reject) => {
            const request = store.get(memoryId);
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error || new Error("Could not read the saved note."));
        });
        if (!existing) throw new Error("This memory note no longer exists.");
        const updated = { ...existing, label: String(label || "").trim().slice(0, 120) || "Saved note", content: cleanContent, updatedAt: new Date().toISOString() };
        store.put(updated);
        await done;
        return updated;
    } finally { db.close(); }
}

export async function deleteMemory(memoryId) {
    const db = await openDatabase();
    try {
        const tx = db.transaction(STORE, "readwrite");
        tx.objectStore(STORE).delete(memoryId);
        await transactionDone(tx);
    } finally {
        db.close();
    }
}

export async function searchMemories(query, options = {}) {
    const limit = Math.min(8, Math.max(1, Number(options.limit) || 5));
    const records = await listMemories();
    return records
        .map((record) => ({ ...record, score: scoreMemoryMatch(query, record.label + " " + record.content) }))
        .filter((record) => record.score > 0)
        .sort((a, b) => b.score - a.score || String(b.createdAt).localeCompare(String(a.createdAt)))
        .slice(0, limit);
}


export async function updateMemory(memoryId, content, label = "") {
    const cleanContent = String(content || "").trim().slice(0, MAX_MEMORY_LENGTH);
    if (!memoryId || !cleanContent) throw new Error("A memory note needs an ID and content.");
    const db = await openDatabase();
    try {
        const tx = db.transaction(STORE, "readwrite");
        const objectStore = tx.objectStore(STORE);
        const done = transactionDone(tx);
        const existing = await new Promise((resolve, reject) => {
            const request = objectStore.get(memoryId);
            request.onsuccess = () => resolve(request.result || null);
            request.onerror = () => reject(request.error || new Error("Could not read the memory note."));
        });
        if (!existing) throw new Error("Memory note not found.");
        const updated = { ...existing, label: String(label || "").trim().slice(0, 120) || "Saved note", content: cleanContent, updatedAt: new Date().toISOString() };
        objectStore.put(updated);
        await done;
        return updated;
    } finally { db.close(); }
}

export async function deleteAllMemories() {
    const db = await openDatabase();
    try {
        const tx = db.transaction(STORE, "readwrite");
        tx.objectStore(STORE).clear();
        await transactionDone(tx);
    } finally { db.close(); }
}

export async function importMemories(payload) {
    const imported = normalizeMemoryImport(payload);
    if (!imported.length) return { added: 0, skipped: 0 };
    const db = await openDatabase();
    try {
        const tx = db.transaction(STORE, "readwrite");
        const objectStore = tx.objectStore(STORE);
        const done = transactionDone(tx);
        const existing = await new Promise((resolve, reject) => {
            const request = objectStore.getAll();
            request.onsuccess = () => resolve(request.result || []);
            request.onerror = () => reject(request.error || new Error("Could not read existing memories."));
        });
        const seen = new Set(existing.map((item) => String(item.content || "").trim().toLowerCase()));
        let added = 0;
        let skipped = 0;
        for (const item of imported) {
            const key = item.content.toLowerCase();
            if (seen.has(key)) { skipped++; continue; }
            seen.add(key);
            const id = (typeof crypto !== "undefined" && crypto.randomUUID) ? crypto.randomUUID() : "memory-" + Date.now() + "-" + Math.random().toString(36).slice(2);
            objectStore.add({ id, label: item.label, content: item.content, createdAt: new Date().toISOString() });
            added++;
        }
        await done;
        return { added, skipped };
    } finally { db.close(); }
}
