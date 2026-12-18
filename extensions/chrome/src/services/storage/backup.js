/**
 * Trust5 backup / restore / migration for persistent data.
 *
 * Exports chrome.storage.local and chrome.storage.sync to a versioned JSON
 * payload. Import validates the payload, runs any migrations, and writes it
 * back. All writes are reported and reversible by re-exporting a fresh backup
 * before importing. API keys are included because the export is an explicit,
 * user-initiated action; recommend storing backups securely.
 */

const APP_ID = "trust5-ai";
const CURRENT_VERSION = 2;

const MIGRATIONS = {
    // version -> function that transforms data from that version to the next
    1: (data) => {
        // v1 -> v2: ensure the usage and swarm metadata containers exist as objects.
        data.local = data.local || {};
        data.sync = data.sync || {};
        return data;
    },
};

function deepClone(value) {
    return JSON.parse(JSON.stringify(value));
}

function migrate(data) {
    let version = Number(data && data.version) || 1;
    if (version > CURRENT_VERSION) {
        throw new Error("Backup version " + version + " is newer than supported version " + CURRENT_VERSION + ".");
    }
    let working = deepClone(data);
    let guard = 0;
    while (version < CURRENT_VERSION && guard < 50) {
        const migrateFn = MIGRATIONS[version];
        if (typeof migrateFn !== "function") {
            // No migration path; fail closed rather than corrupt data.
            throw new Error("Cannot migrate backup version " + version + " to " + CURRENT_VERSION + ".");
        }
        working = migrateFn(working);
        version += 1;
        working.version = version;
        guard += 1;
    }
    if (version < CURRENT_VERSION) throw new Error("Backup migration did not complete.");
    return { ...working, version: CURRENT_VERSION };
}

async function allLocal() {
    if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) return {};
    return (await chrome.storage.local.get(null)) || {};
}

async function allSync() {
    if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.sync) return {};
    return (await chrome.storage.sync.get(null)) || {};
}

async function setLocal(obj) {
    if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) return;
    if (obj && Object.keys(obj).length) await chrome.storage.local.set(obj);
}

async function setSync(obj) {
    if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.sync) return;
    if (obj && Object.keys(obj).length) await chrome.storage.sync.set(obj);
}

const backup = {
    APP_ID,
    CURRENT_VERSION,

    async exportBackup() {
        const local = await allLocal();
        const sync = await allSync();
        return {
            app: APP_ID,
            version: CURRENT_VERSION,
            exportedAt: new Date().toISOString(),
            data: { local, sync },
        };
    },

    /**
     * Validate and import a backup payload. Returns a summary. Does not throw on
     * empty/invalid; returns {ok, error, written}.
     */
    async importBackup(payload, { mode = "merge" } = {}) {
        try {
            if (!payload || typeof payload !== "object") throw new Error("Backup payload is not an object.");
            if (payload.app !== APP_ID) throw new Error("This backup is not a Trust5 backup (app id mismatch).");
            const migrated = migrate(payload);
            const data = migrated.data || {};
            const local = data.local && typeof data.local === "object" ? data.local : {};
            const sync = data.sync && typeof data.sync === "object" ? data.sync : {};

            if (mode === "replace") {
                // Clear then write. Caller should have a fresh backup before replace.
                if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) await chrome.storage.local.clear();
                if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.sync) await chrome.storage.sync.clear();
                await setLocal(local);
                await setSync(sync);
            } else {
                // merge: only write keys present in the backup
                await setLocal(local);
                await setSync(sync);
            }
            return {
                ok: true,
                version: migrated.version,
                written: { local: Object.keys(local).length, sync: Object.keys(sync).length },
            };
        } catch (error) {
            return { ok: false, error: error && error.message ? error.message : String(error) };
        }
    },

    async migrateBackup(payload) {
        try {
            const migrated = migrate(payload);
            return { ok: true, version: migrated.version, data: migrated.data };
        } catch (error) {
            return { ok: false, error: error && error.message ? error.message : String(error) };
        }
    },
};

export default backup;
export { CURRENT_VERSION, APP_ID, migrate, deepClone };