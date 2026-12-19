"use strict";

/**
 * Wait until the paired Companion reports that the expected release is running.
 * Network errors are expected while the updater replaces and restarts the service.
 */
async function waitForCompanionUpdate(options = {}) {
    const { check, targetVersion } = options;
    const attempts = Number.isInteger(options.attempts) ? options.attempts : 30;
    const intervalMs = Number.isFinite(options.intervalMs) ? options.intervalMs : 2000;
    const sleep = typeof options.sleep === "function"
        ? options.sleep
        : (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    if (typeof check !== "function") throw new TypeError("A Companion status check function is required.");
    if (typeof targetVersion !== "string" || !/^v?\d+\.\d+\.\d+$/.test(targetVersion)) {
        throw new TypeError("A valid target Companion version is required.");
    }
    if (attempts < 1 || attempts > 120) throw new RangeError("Verification attempts must be between 1 and 120.");
    if (intervalMs < 0 || intervalMs > 10000) throw new RangeError("Verification interval must be between 0 and 10000 ms.");

    let lastError = "";
    for (let attempt = 0; attempt < attempts; attempt += 1) {
        if (attempt > 0 && intervalMs > 0) await sleep(intervalMs);
        try {
            const status = await check();
            const currentVersion = String(status?.currentVersion || "");
            if (currentVersion === targetVersion) {
                return {
                    verified: true,
                    currentVersion,
                    latestVersion: String(status?.latestVersion || ""),
                    updateAvailable: status?.updateAvailable === true,
                    attempts: attempt + 1,
                };
            }
        } catch (error) {
            lastError = error?.message ? String(error.message) : "Companion status check failed.";
        }
    }

    return { verified: false, targetVersion, attempts, lastError };
}

module.exports = { waitForCompanionUpdate };
