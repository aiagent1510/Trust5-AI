"use strict";

/**
 * Trust5 Update Manager (CommonJS).
 *
 * Orchestrates the update lifecycle:
 *   - Channel selection (stable/beta), persisted in chrome.storage.
 *   - Checking the GitHub release feed for a newer version.
 *   - Downloading + SHA256 verification + backup + install + health check.
 *   - Rollback to the previous version.
 *   - Update state persisted so the UI can show "Update available", "Updating…",
 *     "Updated — reload extension", and "Rollback available".
 *
 * Nothing downloads or installs automatically. Every action is user-initiated
 * from the Options page.
 */

const updateInstaller = require("./updateInstaller.cjs").updateInstaller;
const releaseFeed = require("./releaseFeed.cjs");

const STORAGE_CATEGORY = "preferences";
const STORAGE_KEY = "update";
const DEFAULT_CHANNEL = "stable";
const CURRENT_VERSION = "0.1.0";

async function readSettingsSafe() {
    if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) {
        return { channel: DEFAULT_CHANNEL, lastChecked: null, updateAvailable: false, targetVersion: null, state: "idle" };
    }
    const stored = await chrome.storage.local.get(STORAGE_KEY);
    const data = stored && stored[STORAGE_KEY];
    if (!data) return { channel: DEFAULT_CHANNEL, lastChecked: null, updateAvailable: false, targetVersion: null, state: "idle" };
    return {
        channel: data.channel || DEFAULT_CHANNEL,
        lastChecked: data.lastChecked || null,
        updateAvailable: Boolean(data.updateAvailable),
        targetVersion: data.targetVersion || null,
        state: data.state || "idle",
        error: data.error || null,
    };
}

async function writeSettingsSafe(patch) {
    if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) return;
    const current = await readSettingsSafe();
    const next = { ...current, ...patch };
    await chrome.storage.local.set({ [STORAGE_KEY]: next });
    return next;
}

const updateManager = {
    STORAGE_CATEGORY,
    STORAGE_KEY,
    CURRENT_VERSION,
    DEFAULT_CHANNEL,

    async readSettings() {
        return readSettingsSafe();
    },

    async writeSettings(patch) {
        return writeSettingsSafe(patch);
    },

    async setChannel(channel) {
        return writeSettingsSafe({ channel, state: "idle" });
    },

    /**
     * Check the release feed for a newer version on the current channel.
     */
    async checkForUpdates() {
        try {
            const settings = await readSettingsSafe();
            const channel = settings.channel || DEFAULT_CHANNEL;
            const release = await releaseFeed.latestRelease({ channel });
            if (!release) {
                await writeSettingsSafe({ lastChecked: new Date().toISOString(), updateAvailable: false, targetVersion: null, state: "idle", error: "No releases found on this channel." });
                return { updateAvailable: false, currentVersion: CURRENT_VERSION, latestVersion: null, channel, error: null };
            }
            const newer = releaseFeed.isNewerThan(release.version, CURRENT_VERSION);
            await writeSettingsSafe({
                lastChecked: new Date().toISOString(),
                updateAvailable: newer,
                targetVersion: newer ? release.version : null,
                state: newer ? "update-available" : "idle",
                error: null,
            });
            return {
                updateAvailable: newer,
                currentVersion: CURRENT_VERSION,
                latestVersion: newer ? release.version : null,
                channel,
                error: null,
                release,
            };
        } catch (error) {
            const msg = error && error.message ? error.message : String(error);
            await writeSettingsSafe({ lastChecked: new Date().toISOString(), state: "error", error: msg });
            return { updateAvailable: false, currentVersion: CURRENT_VERSION, latestVersion: null, channel: DEFAULT_CHANNEL, error: msg };
        }
    },

    /**
     * Apply an update. Downloads, verifies, backs up, installs, health-checks.
     */
    async applyUpdate(targetVersion, downloadUrl, expectedSha256 = null) {
        await writeSettingsSafe({ state: "updating", error: null });
        const result = await updateInstaller.applyUpdate(downloadUrl, expectedSha256);
        if (result.ok) {
            await writeSettingsSafe({
                state: "updated",
                updateAvailable: false,
                targetVersion: null,
                lastUpdated: new Date().toISOString(),
            });
        } else {
            await writeSettingsSafe({ state: "error", error: result.error });
        }
        return result;
    },

    /**
     * Roll back to the previously installed version.
     */
    async rollback() {
        await writeSettingsSafe({ state: "rolling-back", error: null });
        const result = await updateInstaller.rollback();
        if (result.ok) {
            await writeSettingsSafe({ state: "idle", updateAvailable: false, targetVersion: null });
        } else {
            await writeSettingsSafe({ state: "error", error: result.error });
        }
        return result;
    },

    healthCheck() {
        return updateInstaller.healthCheck();
    },

    async clearPending() {
        return writeSettingsSafe({ state: "idle", updateAvailable: false, targetVersion: null, error: null });
    },
};

module.exports = { updateManager, STORAGE_KEY, DEFAULT_CHANNEL, CURRENT_VERSION };
module.exports.default = updateManager;
