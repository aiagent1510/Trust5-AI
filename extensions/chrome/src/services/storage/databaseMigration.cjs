"use strict";

/**
 * Central registry and idempotent schema enforcement for Trust5's IndexedDB
 * stores. The three existing databases are described here so schema changes are
 * explicit and testable, and missing stores/indexes can be ensured during an
 * upgrade. This module is pure (no IndexedDB globals) except for the optional
 * version-probe helper used by the options page.
 */

const DATABASES = {
    "trust5-knowledge": {
        version: 3,
        stores: {
            DOCUMENTS: { keyPath: "id", indexes: {} },
            CHUNKS: {
                keyPath: "id",
                indexes: {
                    documentId: { keyPath: "documentId", unique: false, multiEntry: false },
                    terms: { keyPath: "terms", unique: false, multiEntry: true },
                },
            },
        },
    },
    Trust5MemoryDB: {
        version: 1,
        stores: {
            STORE: {
                keyPath: "id",
                indexes: {
                    createdAt: { keyPath: "createdAt", unique: false, multiEntry: false },
                },
            },
        },
    },
    Trust5ProjectDB: {
        version: 1,
        stores: {
            PROJECT_STORE: {
                keyPath: "id",
                indexes: {
                    updatedAt: { keyPath: "updatedAt", unique: false, multiEntry: false },
                },
            },
            FILE_STORE: {
                keyPath: "id",
                indexes: {
                    projectId: { keyPath: "projectId", unique: false, multiEntry: false },
                },
            },
        },
    },
};

function listDatabases() {
    return Object.keys(DATABASES).map((name) => {
        const def = DATABASES[name];
        const stores = Object.keys(def.stores);
        const indexes = stores.reduce((total, storeName) => total + Object.keys(def.stores[storeName].indexes).length, 0);
        return { name, version: def.version, stores: stores.length, indexes };
    });
}

function countSchema(def) {
    const stores = Object.keys(def.stores);
    const indexes = stores.reduce((total, storeName) => total + Object.keys(def.stores[storeName].indexes).length, 0);
    return { stores, indexes };
}

/**
 * Plan a database upgrade. Returns a plan object; never mutates anything.
 * Downgrades and unknown databases fail closed.
 */
function planMigration(name, fromVersion, toVersion) {
    const def = DATABASES[name];
    if (!def) return { ok: false, error: "Unknown database: " + name };
    const target = Number.isFinite(Number(toVersion)) ? Number(toVersion) : def.version;
    const from = Number.isFinite(Number(fromVersion)) ? Number(fromVersion) : 0;
    if (from > target) {
        return { ok: false, error: "Cannot migrate " + name + " from v" + from + " down to v" + target + "." };
    }
    if (from === target) return { ok: true, name, fromVersion: from, toVersion: target, steps: [] };
    const { stores, indexes } = countSchema(def);
    return {
        ok: true,
        name,
        fromVersion: from,
        toVersion: target,
        steps: [
            {
                action: "ensure-schema",
                toVersion: target,
                description: "Ensure " + stores.length + " store(s) and " + indexes + " index/indices exist for the target schema.",
            },
        ],
    };
}

function createIndexes(storeName, store, storeDef, summary) {
    for (const [indexName, indexDef] of Object.entries(storeDef.indexes || {})) {
        const has = store.indexNames && store.indexNames.contains ? store.indexNames.contains(indexName) : false;
        if (has) continue;
        store.createIndex(indexName, indexDef.keyPath, {
            unique: Boolean(indexDef.unique),
            multiEntry: Boolean(indexDef.multiEntry),
        });
        summary.createdIndexes.push(storeName + "." + indexName);
    }
}

/**
 * Idempotently ensure a database matches the registry. `context` must expose
 * hasStore(name), createStore(name, options) and store(name) (the latter two
 * used inside an upgrade transaction). Returns what was created.
 */
function ensureSchema(name, context) {
    const def = DATABASES[name];
    if (!def) throw new Error("Unknown database: " + name);
    const summary = { createdStores: [], createdIndexes: [] };
    for (const [storeName, storeDef] of Object.entries(def.stores)) {
        if (!context.hasStore(storeName)) {
            const store = context.createStore(storeName, { keyPath: storeDef.keyPath });
            createIndexes(storeName, store, storeDef, summary);
            summary.createdStores.push(storeName);
        } else {
            const store = context.store(storeName);
            createIndexes(storeName, store, storeDef, summary);
        }
    }
    return summary;
}

/**
 * Probe a database's current version without upgrading it. Browser-only.
 * Resolves with the version, or rejects with a readable error.
 */
function getDatabaseVersion(name) {
    return new Promise((resolve, reject) => {
        if (typeof indexedDB === "undefined") {
            reject(new Error("IndexedDB is not available in this context."));
            return;
        }
        let request;
        try {
            request = indexedDB.open(name);
        } catch (error) {
            reject(error);
            return;
        }
        request.onsuccess = () => {
            const db = request.result;
            const version = db.version;
            try { db.close(); } catch (_) { /* ignore */ }
            resolve(version);
        };
        request.onerror = () => reject(request.error || new Error("Could not open " + name + "."));
        request.onblocked = () => reject(new Error(name + " is busy in another tab; close duplicate Trust5 windows."));
    });
}

module.exports = {
    DATABASES,
    listDatabases,
    planMigration,
    ensureSchema,
    getDatabaseVersion,
};