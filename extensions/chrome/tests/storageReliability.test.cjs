const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const babel = require("@babel/core");

function loadStorage({ failSet = false, failRemove = false } = {}) {
    const values = {};
    const chrome = { runtime: { lastError: null }, storage: { local: {
        get(keys, cb) { cb(Object.fromEntries(keys.filter((key) => values[key] !== undefined).map((key) => [key, values[key]]))); },
        set(items, cb) { if (failSet) chrome.runtime.lastError = { message: "quota exceeded" }; else Object.assign(values, items); cb(); chrome.runtime.lastError = null; },
        remove(key, cb) { if (failRemove) chrome.runtime.lastError = { message: "remove denied" }; else delete values[key]; cb(); chrome.runtime.lastError = null; },
        clear(cb) { cb(); },
    } } };
    global.chrome = chrome;
    const src = fs.readFileSync(path.join(__dirname, "../src/services/storage/base.js"), "utf8");
    const code = babel.transformSync(src, { presets: [[require.resolve("@babel/preset-env"), { targets: { node: "current" }, modules: "commonjs" }]] }).code;
    const mod = new Module(path.join(__dirname, "storageBase.generated.cjs"), module);
    mod.filename = path.join(__dirname, "storageBase.generated.cjs"); mod.paths = module.paths;
    mod.require = (id) => id === "../security/encryption" ? { encryptionService: { encrypt: async (_k, v) => v, decrypt: async (_k, v) => v } } : id === "./enums" ? { StorageEnum: { Local: "local" } } : id === "./chromeStorageUtils.cjs" ? require("../src/services/storage/chromeStorageUtils.cjs") : require(id);
    mod._compile(code, mod.filename);
    return { createStorage: mod.exports.createStorage, values };
}

test("storage reads defaults for absent keys and correctly saves/removes API key values", async () => {
    const { createStorage, values } = loadStorage();
    const storage = createStorage("api", {}, { storageEnum: "local", encryption: true });
    assert.deepEqual(await storage.get(), {});
    await storage.set({ provider: "key-value" });
    assert.deepEqual(values.api, { provider: "key-value" });
    assert.deepEqual(await storage.get(), { provider: "key-value" });
    await storage.remove();
    assert.equal(values.api, undefined);
});

test("storage rejects failed writes and removals rather than reporting success", async () => {
    const failedWrite = loadStorage({ failSet: true }).createStorage("prefs", {}, { storageEnum: "local" });
    await assert.rejects(failedWrite.set({ a: 1 }), /quota exceeded/);
    const failedRemove = loadStorage({ failRemove: true }).createStorage("api", {}, { storageEnum: "local" });
    await assert.rejects(failedRemove.remove(), /remove denied/);
});

test("all settings read by provider availability and model routing exist in the storage schema", () => {
    const source = fs.readFileSync(path.join(__dirname, "../src/services/storage/schema.js"), "utf8");
    const code = babel.transformSync(source, { presets: [[require.resolve("@babel/preset-env"), { targets: { node: "current" }, modules: "commonjs" }]] }).code;
    const mod = new Module(path.join(__dirname, "storageSchema.generated.cjs"), module);
    mod.filename = path.join(__dirname, "storageSchema.generated.cjs"); mod.paths = module.paths;
    mod.require = (id) => id === "./enums" ? { StorageCategoryEnum: { ApiKeys: "api-keys", Preferences: "preferences", UserData: "user-data" } } : require(id);
    mod._compile(code, mod.filename);
    for (const key of ["provider", "model", "ollamaBaseUrl", "openaiBaseUrl", "openaiModel", "compatibleEndpoints", "zaiBaseUrl", "zaiModel", "anthropicModel", "geminiModel", "temperature", "maxTokens", "systemPrompt", "memoryEnabled", "knowledgeRetrievalEnabled", "embeddingModel", "activeModelProfileId", "chatRetentionDays"]) {
        assert.equal(mod.exports.isValidStorageKey("preferences", key), true, `provider setting ${key} must be registered`);
    }
    assert.match(source, /knowledgeRetrievalEnabled:\s*\{[^}]*defaultValue:\s*true/);
    assert.equal(mod.exports.isValidStorageKey("api-keys", "modelProfiles"), true);
    assert.equal(mod.exports.isSensitiveKey("api-keys", "modelProfiles"), true);
    assert.equal(mod.exports.isValidStorageKey("api-keys", "ovhcloud"), true);
    assert.equal(mod.exports.isSensitiveKey("api-keys", "ovhcloud"), true);
    assert.equal(mod.exports.isValidStorageKey("user-data", "userAgents"), true);
});
