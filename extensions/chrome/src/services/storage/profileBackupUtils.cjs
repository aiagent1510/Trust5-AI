const LOCAL_ONLY_PREFERENCES = new Set(["companionBaseUrl", "companionApiMode", "profileSyncEnabled", "profileSyncUpdatedAt"]);

function createProfileBackup(preferences, apiKeys) {
    if (!preferences || typeof preferences !== "object" || Array.isArray(preferences) || !apiKeys || typeof apiKeys !== "object" || Array.isArray(apiKeys)) {
        throw new Error("Profile backup requires preference and API-key records.");
    }
    const portablePreferences = { ...preferences };
    for (const key of LOCAL_ONLY_PREFERENCES) delete portablePreferences[key];
    const portableApiKeys = { ...apiKeys };
    delete portableApiKeys.companion_token;
    return { schemaVersion: 1, preferences: portablePreferences, apiKeys: portableApiKeys };
}

function prepareProfileRestore(backup, currentPreferences, currentApiKeys) {
    if (!backup || backup.schemaVersion !== 1 || !backup.preferences || typeof backup.preferences !== "object" || Array.isArray(backup.preferences) || !backup.apiKeys || typeof backup.apiKeys !== "object" || Array.isArray(backup.apiKeys)) {
        throw new Error("Vault is empty or has an unsupported backup schema.");
    }
    const changes = [];
    for (const [category, incoming, existing] of [["Preferences", backup.preferences, currentPreferences], ["ApiKeys", backup.apiKeys, currentApiKeys]]) {
        for (const [key, value] of Object.entries(incoming)) {
            if (category === "ApiKeys" && key === "companion_token") continue;
            if (category === "Preferences" && LOCAL_ONLY_PREFERENCES.has(key)) continue;
            if (!Object.prototype.hasOwnProperty.call(existing || {}, key)) throw new Error("Backup contains an unsupported setting: " + key);
            changes.push({ category, key, value, previousValue: existing[key] });
        }
    }
    return changes;
}

async function applyProfileRestore(changes, setValue) {
    const attempted = [];
    try {
        for (const change of changes) {
            attempted.push(change);
            await setValue(change.category, change.key, change.value);
        }
        return { restored: changes.length };
    } catch (error) {
        let rollbackFailed = false;
        for (const change of attempted.reverse()) {
            try { await setValue(change.category, change.key, change.previousValue); }
            catch (_) { rollbackFailed = true; }
        }
        const message = error?.message || "Storage write failed.";
        throw new Error("Profile restore failed: " + message + (rollbackFailed ? " Some local settings could not be restored automatically; review them before continuing." : " Local changes were reverted."));
    }
}

module.exports = { LOCAL_ONLY_PREFERENCES, createProfileBackup, prepareProfileRestore, applyProfileRestore };
