import { encryptionService } from "../security/encryption";
import { StorageEnum } from "./enums";
import { callChromeStorage } from "./chromeStorageUtils.cjs";

/**
 * Creates a storage interface with specified options.
 * Storage failures reject instead of masquerading as missing or saved data.
 */
export function createStorage(key, defaultValue = null, options = {}) {
    const {
        storageEnum = StorageEnum.Local,
        encryption = false,
    } = options;

    const storageArea = chrome.storage[storageEnum];
    const call = (method, ...args) => callChromeStorage(
        storageArea,
        method,
        args,
        () => chrome.runtime.lastError
    );

    return {
        async get() {
            const result = await call("get", [key]);
            if (result[key] === undefined) return defaultValue;
            if (!encryption) return result[key];
            return encryptionService.decrypt(key, result[key]);
        },

        async set(data) {
            const valueToStore = encryption
                ? await encryptionService.encrypt(key, data)
                : data;
            await call("set", { [key]: valueToStore });
        },

        async remove() {
            await call("remove", key);
        },

        async clear() {
            await call("clear");
        },
    };
}
