"use strict";

/**
 * Trust5 update installer (CommonJS) with a factory for testability.
 *
 * Handles the full update lifecycle:
 *   1. Download the release ZIP to a temporary file.
 *   2. Verify its SHA256 against the published checksum (fail closed on mismatch).
 *   3. Back up the current dist/ folder to .trust5/updates/backups/<version>/.
 *   4. Extract the new ZIP over dist/.
 *   5. Record the previous version for rollback.
 *   6. Health-check the installed build; roll back automatically on failure.
 *
 * All steps are user-initiated. Nothing downloads or installs automatically.
 *
 * createInstaller({ distDir, updateDir }) returns an installer scoped to a
 * dist/ folder and an update/ folder. The default singleton uses the real
 * extension paths.
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("node:child_process");

function ensureDir(dir) {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function sha256File(filePath) {
    return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function copyDir(src, dest) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
        const s = path.join(src, entry);
        const d = path.join(dest, entry);
        if (fs.statSync(s).isDirectory()) copyDir(s, d);
        else fs.copyFileSync(s, d);
    }
}

function createInstaller({ distDir, updateDir }) {
    const BACKUP_DIR = path.join(updateDir, "backups");
    const STATE_FILE = path.join(updateDir, "update-state.json");

    function readState() {
        try {
            return JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
        } catch (_) {
            return { previousVersion: null, pendingRollback: false, lastUpdate: null, lastError: null };
        }
    }

    function writeState(state) {
        ensureDir(updateDir);
        fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + "\n");
    }

    function currentManifestVersion() {
        try {
            const manifest = JSON.parse(fs.readFileSync(path.join(distDir, "manifest.json"), "utf8"));
            return manifest.version || "0.0.0";
        } catch (_) {
            return "0.0.0";
        }
    }

    const installer = {
        distDir,
        updateDir,
        BACKUP_DIR,
        STATE_FILE,
        readState,
        writeState,

        async downloadRelease(downloadUrl, expectedSha256 = null) {
            try {
                ensureDir(updateDir);
                const filePath = path.join(updateDir, `trust5-update-${Date.now()}.zip`);
                // Accept http(s) URLs or local file paths (useful for offline/manual installs and tests).
                let buffer;
                if (/^https?:\/\//i.test(downloadUrl)) {
                    const res = await fetch(downloadUrl);
                    if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
                    buffer = Buffer.from(await res.arrayBuffer());
                } else {
                    // Local path or file:// URL.
                    const localPath = /^file:\/\//i.test(downloadUrl)
                        ? decodeURIComponent(new URL(downloadUrl).pathname)
                        : downloadUrl;
                    if (!fs.existsSync(localPath)) throw new Error(`Local update file not found: ${localPath}`);
                    buffer = fs.readFileSync(localPath);
                }
                fs.writeFileSync(filePath, buffer);
                const actualSha256 = sha256File(filePath);
                if (expectedSha256 && actualSha256 !== expectedSha256) {
                    fs.unlinkSync(filePath);
                    return { ok: false, error: "SHA256 mismatch — downloaded file does not match the published checksum.", filePath: null, sha256: actualSha256 };
                }
                return { ok: true, filePath, sha256: actualSha256, error: null };
            } catch (error) {
                return { ok: false, error: error && error.message ? error.message : String(error), filePath: null, sha256: null };
            }
        },

        async backupCurrent(version) {
            try {
                ensureDir(BACKUP_DIR);
                const backupPath = path.join(BACKUP_DIR, `dist-v${version}-${Date.now()}`);
                fs.mkdirSync(backupPath, { recursive: true });
                if (fs.existsSync(distDir)) {
                    for (const entry of fs.readdirSync(distDir)) {
                        const src = path.join(distDir, entry);
                        const dest = path.join(backupPath, entry);
                        if (fs.statSync(src).isDirectory()) copyDir(src, dest);
                        else fs.copyFileSync(src, dest);
                    }
                }
                const state = readState();
                state.previousVersion = version;
                state.backupPath = backupPath;
                state.pendingRollback = false;
                writeState(state);
                return { ok: true, backupPath, error: null };
            } catch (error) {
                return { ok: false, error: error && error.message ? error.message : String(error), backupPath: null };
            }
        },

        async installZip(zipPath) {
            try {
                if (!fs.existsSync(zipPath)) throw new Error("Update ZIP not found on disk.");
                const extractDir = path.join(updateDir, `extract-${Date.now()}`);
                fs.mkdirSync(extractDir, { recursive: true });
                let extracted = false;
                try {
                    execFileSync("unzip", ["-o", zipPath, "-d", extractDir], { stdio: "pipe" });
                    extracted = true;
                } catch (_) {
                    extracted = false;
                }
                if (!extracted) throw new Error("Unable to extract update ZIP (unzip not available).");

                const extractedManifest = path.join(extractDir, "manifest.json");
                if (!fs.existsSync(extractedManifest)) throw new Error("Extracted ZIP missing manifest.json.");
                const newManifest = JSON.parse(fs.readFileSync(extractedManifest, "utf8"));
                const newVersion = newManifest.version || "0.0.0";

                if (fs.existsSync(distDir)) fs.rmSync(distDir, { recursive: true, force: true });
                fs.mkdirSync(distDir, { recursive: true });
                for (const entry of fs.readdirSync(extractDir)) {
                    const src = path.join(extractDir, entry);
                    const dest = path.join(distDir, entry);
                    if (fs.statSync(src).isDirectory()) copyDir(src, dest);
                    else fs.copyFileSync(src, dest);
                }
                fs.rmSync(extractDir, { recursive: true, force: true });

                const state = readState();
                state.lastUpdate = { version: newVersion, at: new Date().toISOString() };
                state.pendingRollback = true;
                writeState(state);
                return { ok: true, version: newVersion, error: null };
            } catch (error) {
                return { ok: false, error: error && error.message ? error.message : String(error), version: null };
            }
        },

        async rollback() {
            try {
                const state = readState();
                if (!state.previousVersion || !state.backupPath || !fs.existsSync(state.backupPath)) {
                    return { ok: false, error: "No backup available to roll back to.", version: null };
                }
                if (fs.existsSync(distDir)) fs.rmSync(distDir, { recursive: true, force: true });
                fs.mkdirSync(distDir, { recursive: true });
                for (const entry of fs.readdirSync(state.backupPath)) {
                    const src = path.join(state.backupPath, entry);
                    const dest = path.join(distDir, entry);
                    if (fs.statSync(src).isDirectory()) copyDir(src, dest);
                    else fs.copyFileSync(src, dest);
                }
                state.pendingRollback = false;
                writeState(state);
                return { ok: true, version: state.previousVersion, error: null };
            } catch (error) {
                return { ok: false, error: error && error.message ? error.message : String(error), version: null };
            }
        },

        healthCheck() {
            const missing = [];
            if (!fs.existsSync(path.join(distDir, "manifest.json"))) missing.push("manifest.json");
            if (!fs.existsSync(path.join(distDir, "background.bundle.js"))) missing.push("background.bundle.js");
            return { ok: missing.length === 0, version: currentManifestVersion(), missing };
        },

        async applyUpdate(downloadUrl, expectedSha256 = null) {
            const steps = [];
            const record = (step, ok, detail, error) => steps.push({ step, ok, detail, error: error || null });

            const download = await installer.downloadRelease(downloadUrl, expectedSha256);
            record("download", download.ok, download.filePath ? "downloaded" : null, download.error);
            if (!download.ok) return { ok: false, version: null, steps, error: download.error };

            const current = currentManifestVersion();
            const backup = await installer.backupCurrent(current);
            record("backup", backup.ok, backup.backupPath ? "backed up" : null, backup.error);
            if (!backup.ok) {
                try { fs.unlinkSync(download.filePath); } catch (_) { /* ignore */ }
                return { ok: false, version: null, steps, error: backup.error };
            }

            const install = await installer.installZip(download.filePath);
            record("install", install.ok, install.version ? "installed" : null, install.error);
            try { fs.unlinkSync(download.filePath); } catch (_) { /* ignore */ }
            if (!install.ok) {
                const rb = await installer.rollback();
                record("rollback", rb.ok, rb.version ? "rolled back" : null, rb.error);
                return { ok: false, version: null, steps, error: install.error };
            }

            const health = installer.healthCheck();
            record("health", health.ok, health.version ? "healthy" : null, health.missing.length ? `missing: ${health.missing.join(", ")}` : null);
            if (!health.ok) {
                const rb = await installer.rollback();
                record("rollback", rb.ok, rb.version ? "rolled back" : null, rb.error);
                return { ok: false, version: null, steps, error: `Post-install health check failed: ${health.missing.join(", ")}` };
            }

            return { ok: true, version: install.version, steps, error: null };
        },
    };

    return installer;
}

const DEFAULT_DIST_DIR = path.join(__dirname, "..", "..", "dist");
const DEFAULT_UPDATE_DIR = path.join(__dirname, "..", "..", "..", ".trust5", "updates");

const updateInstaller = createInstaller({ distDir: DEFAULT_DIST_DIR, updateDir: DEFAULT_UPDATE_DIR });

module.exports = {
    createInstaller,
    updateInstaller,
    readState: updateInstaller.readState,
    writeState: updateInstaller.writeState,
    currentManifestVersion: updateInstaller.currentManifestVersion,
    ensureDir,
    sha256File,
};
module.exports.default = updateInstaller;
