"use strict";

/**
 * Browser-safe Trust5 update client for the extension Options page.
 *
 * An unpacked Chrome extension cannot replace its own running code from
 * inside the browser, so this module:
 *   - reads the GitHub release feed for the selected channel,
 *   - compares the latest version with the running build,
 *   - publishes/downloads the release ZIP and verifies its SHA256 when a
 *     published checksum is available (and lets the caller supply one),
 *   - persists update state in chrome.storage.local under "update".
 *
 * The actual install/backup/rollback/health-check lives in
 * src/services/update/updateInstaller.cjs (Node) and is driven by the dev
 * engine/CLI or the Windows Companion, where a real filesystem and an
 * installer are available. Nothing downloads or installs automatically.
 */

const releaseFeed = require("./releaseFeed.cjs");

const REPO = "aiagent1510/Trust5-AI";
const RAW_REPO = "https://raw.githubusercontent.com/" + REPO;
const STORAGE_KEY = "update";
const DEFAULT_CHANNEL = "stable";
const CURRENT_VERSION = "0.1.0";

const DEFAULT_SETTINGS = {
    channel: DEFAULT_CHANNEL,
    lastChecked: null,
    updateAvailable: false,
    targetVersion: null,
    state: "idle",
    error: null,
};

function chromeStorageLocal() {
    return typeof chrome !== "undefined" && chrome.storage && chrome.storage.local ? chrome.storage.local : null;
}

async function readSettings() {
    const store = chromeStorageLocal();
    if (!store) return { ...DEFAULT_SETTINGS };
    try {
        const stored = await store.get(STORAGE_KEY);
        const data = stored && stored[STORAGE_KEY];
        if (!data || typeof data !== "object") return { ...DEFAULT_SETTINGS };
        return {
            channel: data.channel || DEFAULT_CHANNEL,
            lastChecked: data.lastChecked || null,
            updateAvailable: Boolean(data.updateAvailable),
            targetVersion: data.targetVersion || null,
            state: data.state || "idle",
            error: data.error || null,
            lastUpdated: data.lastUpdated || null,
        };
    } catch (_) {
        return { ...DEFAULT_SETTINGS };
    }
}

async function writeSettings(patch) {
    const current = await readSettings();
    const next = { ...current, ...patch };
    const store = chromeStorageLocal();
    if (store) {
        try { await store.set({ [STORAGE_KEY]: next }); } catch (_) { /* storage unavailable */ }
    }
    return next;
}

function setChannel(channel) {
    return writeSettings({ channel: channel === "beta" ? "beta" : "stable", state: "idle", error: null });
}

function hexToBytes(hex) {
    const clean = String(hex || "").trim().replace(/^0x/i, "").replace(/[^0-9a-fA-F]/g, "");
    if (clean.length % 2) throw new Error("Invalid SHA256 length.");
    const bytes = new Uint8Array(clean.length / 2);
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    return bytes;
}

async function sha256Buffer(buffer) {
    const digest = await crypto.subtle.digest("SHA-256", buffer);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Try to fetch a published checksum file for a release tag.
 * Supports SHA256SUMS / SHA256SUMS.txt at the repo root or under releases/,
 * with lines of the form "<hex>  <filename>" or "<hex> *<filename>".
 */
async function fetchPublishedSha256(release, fileName = "trust5-ai-assistant-enhanced.zip") {
    const tag = release && (release.tag || release.version);
    if (!tag) return null;
    const candidates = [
        `${RAW_REPO}/${tag}/releases/SHA256SUMS.txt`,
        `${RAW_REPO}/${tag}/releases/SHA256SUMS`,
        `${RAW_REPO}/${tag}/SHA256SUMS.txt`,
        `${RAW_REPO}/${tag}/SHA256SUMS`,
    ];
    for (const url of candidates) {
        try {
            const res = await fetch(url, { cache: "no-store" });
            if (!res.ok) continue;
            const text = await res.text();
            const wanted = new RegExp("(^|\\s)" + fileName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*$", "m");
            const match = text.split(/\r?\n/).find((line) => {
                const trimmed = line.trim();
                if (!trimmed || trimmed.startsWith("#")) return false;
                const parts = trimmed.split(/\s+/);
                return parts.length >= 2 && parts.slice(1).join(" ").replace(/^\*/, "") === fileName;
            });
            if (match) {
                const hex = match.trim().split(/\s+/)[0];
                if (/^[0-9a-fA-F]{64}$/.test(hex)) return hex.toLowerCase();
            }
        } catch (_) {
            // Try the next candidate location.
        }
    }
    return void 0; // no published checksum found
}

/**
 * Check the release feed and persist the result.
 * Returns { updateAvailable, currentVersion, latestVersion, channel, downloadUrl, sha256, error }.
 * sha256 is null when no checksum is published; use downloadVerified with a
 * caller-supplied expected hash to fail closed.
 */
async function checkForUpdates() {
    const settings = await readSettings();
    const channel = settings.channel || DEFAULT_CHANNEL;
    try {
        const release = await releaseFeed.latestRelease({ channel });
        if (!release) {
            const saved = await writeSettings({ lastChecked: new Date().toISOString(), updateAvailable: false, targetVersion: null, state: "idle", error: "No releases found on this channel." });
            return { updateAvailable: false, currentVersion: CURRENT_VERSION, latestVersion: null, channel, error: null, settings: saved };
        }
        const newer = releaseFeed.isNewerThan(release.version, CURRENT_VERSION);
        const sha256 = await fetchPublishedSha256(release);
        const payload = {
            lastChecked: new Date().toISOString(),
            updateAvailable: newer,
            targetVersion: newer ? release.version : null,
            state: newer ? "update-available" : "idle",
            error: null,
        };
        const saved = await writeSettings(payload);
        return {
            updateAvailable: newer,
            currentVersion: CURRENT_VERSION,
            latestVersion: newer ? release.version : null,
            channel,
            downloadUrl: release.downloadUrl || null,
            sha256: sha256 === void 0 ? null : sha256,
            release,
            settings: saved,
        };
    } catch (error) {
        const message = error && error.message ? error.message : String(error);
        const saved = await writeSettings({ lastChecked: new Date().toISOString(), state: "error", error: message });
        return { updateAvailable: false, currentVersion: CURRENT_VERSION, latestVersion: null, channel, error: message, settings: saved };
    }
}

/**
 * Download a release ZIP and verify its SHA256 when an expected hash is
 * supplied. The browser receives a temporary object URL and triggers a
 * download; the file is never executed by the extension.
 */
async function downloadVerified({ url, expectedSha256 = null } = {}) {
    if (!url) return { ok: false, error: "No download URL available.", sha256: null, verified: false };
    try {
        const res = await fetch(url, { cache: "no-store" });
        if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
        const buffer = await res.arrayBuffer();
        const sha256 = await sha256Buffer(buffer);
        if (expectedSha256) {
            const expected = hexToBytes(expectedSha256);
            const actual = hexToBytes(sha256);
            if (expected.length !== actual.length || expected.some((byte, index) => byte !== actual[index])) {
                return { ok: false, error: "SHA256 mismatch — the downloaded file does not match the published checksum.", sha256, verified: false, bytes: buffer.byteLength };
            }
        }
        const blob = new Blob([buffer], { type: "application/zip" });
        if (typeof document === "undefined" || typeof URL === "undefined") {
            // Headless/library use: the download is verified and returned, but
            // there is no DOM to trigger a browser download.
            return { ok: true, sha256, verified: Boolean(expectedSha256), bytes: buffer.byteLength, downloaded: false, error: null };
        }
        const objectUrl = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = objectUrl;
        anchor.download = "trust5-ai-assistant-enhanced.zip";
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
        return { ok: true, sha256, verified: Boolean(expectedSha256), bytes: buffer.byteLength, error: null };
    } catch (error) {
        return { ok: false, error: error && error.message ? error.message : String(error), sha256: null, verified: false };
    }
}

const updateClient = {
    REPO,
    CURRENT_VERSION,
    DEFAULT_CHANNEL,
    STORAGE_KEY,
    readSettings,
    writeSettings,
    setChannel,
    checkForUpdates,
    fetchPublishedSha256,
    downloadVerified,
    sha256Buffer,
};

module.exports = updateClient;
module.exports.default = updateClient;