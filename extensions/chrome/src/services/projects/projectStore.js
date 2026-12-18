import { StorageCategoryEnum } from "../storage/enums";
import storageManager from "../storage/storageManager";
import {
    createProjectRecord,
    createProjectFileRecord,
    normalizeProjectList,
    normalizeProjectFileList,
    createProjectMemoryRecord,
    normalizeProjectMemoryList,
    updateProjectRecord,
} from "./projectUtils.cjs";

const DB_NAME = "Trust5ProjectDB";
const DB_VERSION = 2;
const PROJECT_STORE = "projects";
const FILE_STORE = "projectFiles";
const MEMORY_STORE = "projectMemory";

function openDatabase() {
    return new Promise((resolve, reject) => {
        if (typeof indexedDB === "undefined") {
            reject(new Error("Local browser storage is not available."));
            return;
        }
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains(PROJECT_STORE)) {
                const projects = db.createObjectStore(PROJECT_STORE, { keyPath: "id" });
                projects.createIndex("updatedAt", "updatedAt");
            }
            if (!db.objectStoreNames.contains(FILE_STORE)) {
                const files = db.createObjectStore(FILE_STORE, { keyPath: "id" });
                files.createIndex("projectId", "projectId");
            }
            if (!db.objectStoreNames.contains(MEMORY_STORE)) {
                const memory = db.createObjectStore(MEMORY_STORE, { keyPath: "id" });
                memory.createIndex("projectId", "projectId");
            }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("Could not open Trust5 Projects."));
        request.onblocked = () => reject(new Error("Trust5 Projects is busy in another extension window. Close duplicate Trust5 panels and try again."));
    });
}

function transactionDone(transaction) {
    return new Promise((resolve, reject) => {
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error || new Error("Project storage failed."));
        transaction.onabort = () => reject(transaction.error || new Error("Project storage was interrupted."));
    });
}

function requestToPromise(request) {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

export async function createProject(name, instructions = "") {
    const record = createProjectRecord(name, { instructions });
    const db = await openDatabase();
    try {
        const tx = db.transaction(PROJECT_STORE, "readwrite");
        tx.objectStore(PROJECT_STORE).add(record);
        await transactionDone(tx);
        return record;
    } finally {
        db.close();
    }
}

export async function listProjects() {
    const db = await openDatabase();
    try {
        const tx = db.transaction(PROJECT_STORE, "readonly");
        const records = await requestToPromise(tx.objectStore(PROJECT_STORE).getAll());
        return normalizeProjectList(records).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    } finally {
        db.close();
    }
}

export async function updateProject(projectId, changes) {
    const db = await openDatabase();
    try {
        const tx = db.transaction(PROJECT_STORE, "readwrite");
        const store = tx.objectStore(PROJECT_STORE);
        const existing = await requestToPromise(store.get(projectId));
        if (!existing) throw new Error("That project no longer exists.");
        const next = updateProjectRecord(existing, changes);
        store.put(next);
        await transactionDone(tx);
        return next;
    } finally {
        db.close();
    }
}

export async function deleteProject(projectId) {
    const db = await openDatabase();
    try {
        const tx = db.transaction([PROJECT_STORE, FILE_STORE], "readwrite");
        tx.objectStore(PROJECT_STORE).delete(projectId);
        const fileStore = tx.objectStore(FILE_STORE);
        const files = await requestToPromise(fileStore.index("projectId").getAll(projectId));
        for (const file of files) fileStore.delete(file.id);
        await transactionDone(tx);
    } finally {
        db.close();
    }
}

export async function addProjectFile(projectId, name, text) {
    const record = createProjectFileRecord(projectId, name, text);
    const db = await openDatabase();
    try {
        const tx = db.transaction([PROJECT_STORE, FILE_STORE], "readwrite");
        const project = await requestToPromise(tx.objectStore(PROJECT_STORE).get(projectId));
        if (!project) throw new Error("Create or select the project before adding files to it.");
        tx.objectStore(FILE_STORE).add(record);
        tx.objectStore(PROJECT_STORE).put({ ...project, updatedAt: new Date().toISOString() });
        await transactionDone(tx);
        return record;
    } finally {
        db.close();
    }
}

export async function listProjectFiles(projectId) {
    const db = await openDatabase();
    try {
        const tx = db.transaction(FILE_STORE, "readonly");
        const files = await requestToPromise(tx.objectStore(FILE_STORE).index("projectId").getAll(projectId));
        return normalizeProjectFileList(files).sort((a, b) => String(a.name).localeCompare(String(b.name)));
    } finally {
        db.close();
    }
}

export async function listAllProjectFiles() {
    const db = await openDatabase();
    try {
        const tx = db.transaction(FILE_STORE, "readonly");
        const files = await requestToPromise(tx.objectStore(FILE_STORE).getAll());
        return normalizeProjectFileList(files);
    } finally {
        db.close();
    }
}

export async function deleteProjectFile(fileId) {
    const db = await openDatabase();
    try {
        const tx = db.transaction(FILE_STORE, "readwrite");
        tx.objectStore(FILE_STORE).delete(fileId);
        await transactionDone(tx);
    } finally {
        db.close();
    }
}


export async function addProjectMemory(projectId, label, content) {
    const record = createProjectMemoryRecord(projectId, label, content);
    const db = await openDatabase();
    try {
        const tx = db.transaction([PROJECT_STORE, MEMORY_STORE], "readwrite");
        const project = await requestToPromise(tx.objectStore(PROJECT_STORE).get(projectId));
        if (!project) throw new Error("Create or select the project before saving shared memory.");
        const memoryStore = tx.objectStore(MEMORY_STORE);
        const existing = await requestToPromise(memoryStore.index("projectId").getAll(projectId));
        if (existing.length >= 100) throw new Error("This project has reached the 100-note memory limit.");
        memoryStore.add(record);
        tx.objectStore(PROJECT_STORE).put({ ...project, updatedAt: new Date().toISOString() });
        await transactionDone(tx);
        return record;
    } finally { db.close(); }
}
export async function listProjectMemory(projectId) {
    const db = await openDatabase();
    try {
        const tx = db.transaction(MEMORY_STORE, "readonly");
        const records = await requestToPromise(tx.objectStore(MEMORY_STORE).index("projectId").getAll(projectId));
        return normalizeProjectMemoryList(records).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    } finally { db.close(); }
}
export async function deleteProjectMemory(memoryId) {
    const db = await openDatabase();
    try {
        const tx = db.transaction(MEMORY_STORE, "readwrite");
        tx.objectStore(MEMORY_STORE).delete(memoryId);
        await transactionDone(tx);
    } finally { db.close(); }
}

export async function getActiveProjectId() {
    const value = await storageManager.getValue(StorageCategoryEnum.Preferences, "activeProjectId");
    return value ? String(value) : "";
}

export async function setActiveProjectId(projectId) {
    const target = projectId ? String(projectId) : "";
    await storageManager.setValue(StorageCategoryEnum.Preferences, "activeProjectId", target);
    return target;
}


export async function exportProjectData() {
    const db = await openDatabase();
    try {
        const tx = db.transaction([PROJECT_STORE, FILE_STORE, MEMORY_STORE], "readonly");
        const [projects, files, memories] = await Promise.all([
            requestToPromise(tx.objectStore(PROJECT_STORE).getAll()),
            requestToPromise(tx.objectStore(FILE_STORE).getAll()),
            requestToPromise(tx.objectStore(MEMORY_STORE).getAll()),
        ]);
        return {
            projects: normalizeProjectList(projects),
            files: normalizeProjectFileList(files),
            memories: normalizeProjectMemoryList(memories),
        };
    } finally {
        db.close();
    }
}

export async function importProjectData(payload) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Invalid project backup.");
    const projects = normalizeProjectList(payload.projects);
    const projectIds = new Set(projects.map((project) => String(project.id)));
    const files = normalizeProjectFileList(payload.files).filter((file) => projectIds.has(String(file.projectId)));
    const memories = normalizeProjectMemoryList(payload.memories).filter((item) => projectIds.has(String(item.projectId)));
    const db = await openDatabase();
    try {
        const tx = db.transaction([PROJECT_STORE, FILE_STORE, MEMORY_STORE], "readwrite");
        const projectStore = tx.objectStore(PROJECT_STORE);
        const fileStore = tx.objectStore(FILE_STORE);
        const memoryStore = tx.objectStore(MEMORY_STORE);
        projects.forEach((record) => projectStore.put(record));
        files.forEach((record) => fileStore.put(record));
        memories.forEach((record) => memoryStore.put(record));
        await transactionDone(tx);
        return { projects: projects.length, files: files.length, memories: memories.length };
    } finally {
        db.close();
    }
}
