import { createStorage } from "./base";
import { StorageEnum, StorageCategoryEnum } from "./enums";
import {
    STORAGE_SCHEMA,
    isValidStorageKey,
    getDefaultValueForKey,
    isSensitiveKey,
    getKeysForCategory,
} from "./schema";
import {
    isVaultEligibleKey,
    getVaultSecret,
    putVaultSecret,
    deleteVaultSecret,
} from "../security/secretVaultClient";

/**
 * Central manager for storage operations
 * Handles organization, encryption, and validation
 */
class StorageManager {
    constructor() {
        this.categoryStores = {};
        this.initialized = false;
        console.log("[StorageManager] Created new instance");
    }

    /**
     * Initialize storage for all categories
     * @returns {Promise<void>}
     */
    async initialize() {
        if (this.initialized) {
            return;
        }

        for (const category of Object.values(StorageCategoryEnum)) {
            const shouldAlwaysEncrypt =
                category === StorageCategoryEnum.ApiKeys;

            this.categoryStores[category] = createStorage(
                category,
                {}, // Empty object as default
                {
                    storageEnum: StorageEnum.Local,
                    liveUpdate: true,
                    encryption: shouldAlwaysEncrypt,
                }
            );
        }

        this.initialized = true;
    }

    async _rawCategory(category) {
        return (await this.categoryStores[category].get()) || {};
    }

    async _vaultContext() {
        const preferences = await this._rawCategory(StorageCategoryEnum.Preferences);
        if (!preferences.secretVaultEnabled) return null;
        const keys = await this._rawCategory(StorageCategoryEnum.ApiKeys);
        const token = String(keys.companion_token || keys.companion || "").trim();
        if (token.length < 32) throw new Error("Pair the Windows Companion before using Windows DPAPI secret storage.");
        return { baseUrl: preferences.companionBaseUrl || "http://127.0.0.1:43127", token };
    }

    /**
     * Get a value from storage
     * @param {string} category - Storage category
     * @param {string} key - Storage key
     * @returns {Promise<any>} - Stored value or default
     */
    async getValue(category, key) {
        if (!this.initialized) {
            await this.initialize();
        }

        if (!isValidStorageKey(category, key)) {
            console.error(
                `[StorageManager] Invalid storage key: ${category}.${key}`
            );
            throw new Error(`Invalid storage key: ${category}.${key}`);
        }

        const categoryData = (await this.categoryStores[category].get()) || {};

        if (category === StorageCategoryEnum.ApiKeys && isVaultEligibleKey(key)) {
            if (categoryData[key] !== undefined && categoryData[key] !== "") return categoryData[key];
            const context = await this._vaultContext();
            if (context) {
                const secret = await getVaultSecret(context.baseUrl, context.token, key);
                if (secret !== null && secret !== "") return secret;
            }
            return getDefaultValueForKey(category, key);
        }

        return categoryData[key] !== undefined
            ? categoryData[key]
            : getDefaultValueForKey(category, key);
    }

    /**
     * Set a value in storage
     * @param {string} category - Storage category
     * @param {string} key - Storage key
     * @param {any} value - Value to store
     * @returns {Promise<void>}
     */
    async setValue(category, key, value) {
        if (!this.initialized) {
            await this.initialize();
        }

        if (!isValidStorageKey(category, key)) {
            console.error(
                `[StorageManager] Invalid storage key: ${category}.${key}`
            );
            throw new Error(`Invalid storage key: ${category}.${key}`);
        }

        const categoryData = (await this.categoryStores[category].get()) || {};

        if (category === StorageCategoryEnum.ApiKeys && isVaultEligibleKey(key) && typeof value === "string") {
            const context = await this._vaultContext();
            if (context) {
                if (value.trim()) await putVaultSecret(context.baseUrl, context.token, key, value.trim());
                else await deleteVaultSecret(context.baseUrl, context.token, key);
                if (categoryData[key] !== undefined) {
                    const { [key]: removed, ...rest } = categoryData;
                    await this.categoryStores[category].set(rest);
                }
                return;
            }
        }

        const updatedData = {
            ...categoryData,
            [key]: value,
        };

        await this.categoryStores[category].set(updatedData);
    }

    /**
     * Get all values for a category
     * @param {string} category - Storage category
     * @returns {Promise<Object>} - All values in the category
     */
    async getCategoryValues(category) {
        if (!this.initialized) {
            await this.initialize();
        }

        if (!STORAGE_SCHEMA[category]) {
            console.error(
                `[StorageManager] Invalid storage category: ${category}`
            );
            throw new Error(`Invalid storage category: ${category}`);
        }

        const storedData = (await this.categoryStores[category].get()) || {};
        const result = {};
        const keys = getKeysForCategory(category);

        for (const key of keys) {
            result[key] =
                storedData[key] !== undefined
                    ? storedData[key]
                    : getDefaultValueForKey(category, key);
        }

        return result;
    }

    /**
     * Remove a specific value
     * @param {string} category - Storage category
     * @param {string} key - Storage key
     * @returns {Promise<void>}
     */
    async removeValue(category, key) {
        if (!this.initialized) {
            await this.initialize();
        }

        if (!isValidStorageKey(category, key)) {
            console.error(
                `[StorageManager] Invalid storage key: ${category}.${key}`
            );
            throw new Error(`Invalid storage key: ${category}.${key}`);
        }

        const categoryData = (await this.categoryStores[category].get()) || {};

        if (category === StorageCategoryEnum.ApiKeys && isVaultEligibleKey(key)) {
            const context = await this._vaultContext();
            if (context) await deleteVaultSecret(context.baseUrl, context.token, key);
        }

        if (categoryData[key] === undefined) {
            return;
        }

        const { [key]: removed, ...updatedData } = categoryData;

        await this.categoryStores[category].set(updatedData);
    }

    /**
     * Clear all values in a category
     * @param {string} category - Storage category
     * @returns {Promise<void>}
     */
    async clearCategory(category) {
        if (!this.initialized) {
            await this.initialize();
        }

        if (!STORAGE_SCHEMA[category]) {
            console.error(
                `[StorageManager] Invalid storage category: ${category}`
            );
            throw new Error(`Invalid storage category: ${category}`);
        }

        await this.categoryStores[category].set({});
    }
}

// Create a singleton instance
const storageManager = new StorageManager();

export default storageManager;
