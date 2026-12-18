const test = require("node:test");
const assert = require("node:assert/strict");
const { DATABASES, listDatabases, planMigration, ensureSchema } = require("../src/services/storage/databaseMigration.cjs");

function fakeDb() {
    const stores = new Map();
    return {
        objectStoreNames: { contains: (name) => stores.has(name) },
        createObjectStore(name, options) {
            const indexes = new Map();
            const store = {
                indexNames: { contains: (indexName) => indexes.has(indexName) },
                createIndex(indexName, keyPath, options) {
                    indexes.set(indexName, { keyPath, ...options });
                    return { name: indexName };
                },
            };
            stores.set(name, { store, options });
            return store;
        },
        store(name) {
            if (!stores.has(name)) throw new Error("missing store " + name);
            return stores.get(name).store;
        },
        stores,
    };
}

test("registry lists the three known databases with their stores and indexes", () => {
    const list = listDatabases();
    assert.deepEqual(list.map((d) => d.name).sort(), ["Trust5MemoryDB", "Trust5ProjectDB", "trust5-knowledge"].sort());
    const knowledge = list.find((d) => d.name === "trust5-knowledge");
    assert.equal(knowledge.version, 3);
    assert.equal(knowledge.stores, 2);
    assert.equal(knowledge.indexes, 2);
    const projects = list.find((d) => d.name === "Trust5ProjectDB");
    assert.equal(projects.version, 1);
    assert.equal(projects.stores, 2);
    assert.equal(projects.indexes, 2);
});

test("planMigration handles same version, unknown databases and downgrades", () => {
    const same = planMigration("Trust5MemoryDB", 1, 1);
    assert.equal(same.ok, true);
    assert.deepEqual(same.steps, []);
    assert.equal(planMigration("nope", 1, 2).ok, false);
    const down = planMigration("Trust5MemoryDB", 2, 1);
    assert.equal(down.ok, false);
    assert.match(down.error, /down/i);
});

test("planMigration describes an upgrade to the target schema", () => {
    const plan = planMigration("trust5-knowledge", 2, 3);
    assert.equal(plan.ok, true);
    assert.equal(plan.toVersion, 3);
    assert.equal(plan.steps.length, 1);
    assert.equal(plan.steps[0].action, "ensure-schema");
});

test("ensureSchema creates missing stores and indexes, then is idempotent", () => {
    const db = fakeDb();
    const first = ensureSchema("trust5-knowledge", {
        hasStore: (name) => db.objectStoreNames.contains(name),
        createStore: (name, options) => db.createObjectStore(name, options),
        store: (name) => db.store(name),
    });
    assert.deepEqual(first.createdStores.sort(), ["CHUNKS", "DOCUMENTS"]);
    assert.ok(first.createdIndexes.includes("CHUNKS.documentId"));
    assert.ok(first.createdIndexes.includes("CHUNKS.terms"));

    const second = ensureSchema("trust5-knowledge", {
        hasStore: (name) => db.objectStoreNames.contains(name),
        createStore: (name, options) => db.createObjectStore(name, options),
        store: (name) => db.store(name),
    });
    assert.deepEqual(second.createdStores, []);
    assert.deepEqual(second.createdIndexes, []);

    // Missing stores and their indexes are created together.
    const partial = fakeDb();
    partial.createObjectStore("DOCUMENTS", { keyPath: "id" });
    const partialResult = ensureSchema("trust5-knowledge", {
        hasStore: (name) => partial.objectStoreNames.contains(name),
        createStore: (name, options) => partial.createObjectStore(name, options),
        store: (name) => partial.store(name),
    });
    assert.deepEqual(partialResult.createdStores, ["CHUNKS"]);
    assert.ok(partialResult.createdIndexes.includes("CHUNKS.documentId"));
    assert.ok(partialResult.createdIndexes.includes("CHUNKS.terms"));
});

test("ensureSchema adds a missing index to an existing store", () => {
    const db = fakeDb();
    // Create CHUNKS without its indexes, then ensure.
    db.createObjectStore("CHUNKS", { keyPath: "id" });
    db.createObjectStore("DOCUMENTS", { keyPath: "id" });
    const result = ensureSchema("trust5-knowledge", {
        hasStore: (name) => db.objectStoreNames.contains(name),
        createStore: (name, options) => db.createObjectStore(name, options),
        store: (name) => db.store(name),
    });
    assert.deepEqual(result.createdStores, []);
    assert.ok(result.createdIndexes.includes("CHUNKS.documentId"));
    assert.ok(result.createdIndexes.includes("CHUNKS.terms"));
    assert.ok(DATABASES["trust5-knowledge"].stores.CHUNKS.indexes.terms.multiEntry === true);
});